/**
 * 空间报告 —— 把「case 空间有多大、覆盖了什么」变成一份可读的产物
 *
 * 为什么需要它：
 * 靶场项目的核心承诺是「覆盖至少 N 条 case」。但这个数字如果不加解释，
 * 读者无法判断它到底是「真实可跑的用例数」还是「叉积算出来的理论上界」。
 * 这个脚本把每个维度的基数、合法性约束、以及为什么空间这么大，
 * 一条条摊开写进 `reports/space-report.md`。
 *
 * 它还会给出「跑完整个空间需要多长时间」的估算，让「1 亿条」这件事
 * 有工程含义，而不是一个截图里好看的数字。
 *
 * 用法：
 *   node tools/space-report.mjs
 *   node tools/space-report.mjs --json    只输出机器可读的统计
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import {
    AXIS_VALUES,
    COMBOS,
    SPACE_SIZE,
    formatCount,
    spaceStats,
} from "./lib/space.mjs";
import { buildCase, megaIdOf } from "../server/case-space.mjs";
import { listRecipes } from "./lib/recipe.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const REPORTS = path.join(ROOT, "reports");

/**
 * 实测吞吐：从最近一次标准档报告里读
 *
 * 只认 standard 档：smoke 太小（十几条，冷启动占比过高），
 * `--only` 回归的报告只有几条，都不能代表真实吞吐。
 * 另外要确认报告规模足够大，否则估算会被单条长轮次 case 带偏。
 */
function measuredThroughput() {
    const reportPath = path.join(REPORTS, "verify-report-standard.json");
    if (!fs.existsSync(reportPath)) {
        return null;
    }
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (!report.total || !report.durationMs) {
        return null;
    }
    // 少于 50 条的「报告」通常是一次 --only 回归，不能当吞吐基线
    if (report.total < 50) {
        return null;
    }
    return {
        tier: report.tier,
        total: report.total,
        durationMs: report.durationMs,
        perCaseMs: report.durationMs / report.total,
    };
}

function renderCost(throughput) {
    if (!throughput) {
        return [
            "尚无实测吞吐数据。先跑一次 `npm run verify:standard`，本段会自动补上。",
        ];
    }
    const perCaseMs = throughput.perCaseMs;
    const hoursPerMillion = perCaseMs * 1_000_000 / 3_600_000;
    const totalHours = perCaseMs * SPACE_SIZE / 3_600_000;
    const withWorkers = totalHours / 8;
    return [
        `- 实测：${throughput.tier} 档 ${throughput.total} 条，${(throughput.durationMs / 1000).toFixed(1)}s，`
        + `平均 **${perCaseMs.toFixed(0)} ms/条**（含浏览器并发）`,
        `- 每 100 万条：约 **${hoursPerMillion.toFixed(1)} 小时**（单进程等效）`,
        `- 整个空间：约 **${formatCount(Math.round(totalHours))} 小时**（单进程等效）`,
        `- 8 路并发（8 台机器或 8 个浏览器进程）：约 **${formatCount(Math.round(withWorkers))} 小时**`,
        "",
        "> 这不是「跑不完就放弃」的理由，而是「分片跑」的工程量：",
        "> `--shard i/N` 保证片与片严格不重叠，任何一段时间跑出来的报告都可以累加。",
    ];
}

function main() {
    const jsonOnly = process.argv.includes("--json");
    const stats = spaceStats();
    const throughput = measuredThroughput();

    // 词法：每一层的规模与约束
    const lines = [
        "# case 空间报告（自动生成，勿手改）",
        "",
        `- 空间总额：**${stats.spaceText}** 条`,
        `- 组合坐标：**${formatCount(stats.combos)}**`,
        `- 自由坐标：**${formatCount(stats.free)}**`,
        `- 生成时间：${new Date().toISOString()}`,
        "",
        "## 空间是怎么算出来的",
        "",
        "一条 case = 组合坐标 × 自由坐标：",
        "",
        "```",
        "组合坐标 = 连接形态 × 发送路径 × 服务端行为 × 协议 × 页面扰动 × 分片数",
        "          （枚举时剔除必然无法判定的组合，见下文「合法性」）",
        "",
        "自由坐标 = 接收路径 × (载荷 × binaryType) × (轮次 × 节奏 × 每轮载荷)",
        "          （轮次为 1 时「节奏」与「每轮载荷」不影响行为，合并为 1 个坐标）",
        "```",
        "",
        "| 维度 | 取值数 | 取值 |",
        "| --- | --- | --- |",
    ];
    for (const item of stats.axes) {
        lines.push(`| ${item.key} | ${item.size} | ${item.values.join(" / ")} |`);
    }
    lines.push(
        "",
        "## 合法性：为什么不是简单的叉积",
        "",
        "不是所有维度组合都能形成可判定的 case。剔除的都是**必然无法判定**的组合，",
        "保留的都是「刁钻但能判」的组合（后者恰恰是 hook 最容易出错的）：",
        "",
        "| 约束 | 原因 |",
        "| --- | --- |",
        "| `beforeOpen` 只与 `immediate` 形态组合 | CONNECTING 阶段的 send 只在构造后立即调用时才发生 |",
        "| `afterClose` 需要服务端会回包 | 否则页面永远进不到「关闭后尝试发送」的状态 |",
        "| 握手拒绝 → 协议只能 `none`、形态只能单连接 | 拒绝时不会协商子协议，也不会开出第二条连接 |",
        "| `immediate` 形态的服务端不能有 `onMessage` 剧本 | 被拒绝的 send 收不到任何字节 |",
        "| `reconnect` / `pageClose` / `twoMixed` 需要服务端会回包 | 否则没有「收到回包后动作」的时机 |",
        "| 分片数只出现在分片类服务端行为上 | 非分片行为的「分片数」没有任何语义 |",
        "| `bufferRead` / `binaryTypeFlip` 需要服务端主动发二进制 | 否则没有二进制可读 |",
        "",
        "## 每条 case 都可重放",
        "",
        `mega 档的 case id 就是空间索引：\`${megaIdOf(0)}\` … \`${megaIdOf(SPACE_SIZE - 1)}\`。`,
        "打开 `http://127.0.0.1:10086/case/<id>` 就能手动重放任意一条；",
        "`--only <id>` 可以在验证器里单独回归它。",
        "",
        "空间里的每条 case 都可以用三个维度独立描述（报告里带完整 spec）：",
        "",
    );

    // 给出几条不同位置的样例，让「空间」不是抽象数字
    const sampleIndices = [0, 1, Math.floor(stats.free), Math.floor(SPACE_SIZE / 2), SPACE_SIZE - 1];
    lines.push("| case id | 标题 | 维度 |", "| --- | --- | --- |");
    for (const index of sampleIndices) {
        const caseDef = buildCase(index);
        if (!caseDef) {
            continue;
        }
        lines.push(`| ${caseDef.id} | ${caseDef.title} | \`${caseDef.summary}\` |`);
    }

    lines.push(
        "",
        "## 取样配方：没时间跑完空间时先跑哪批",
        "",
        `可选配方：${listRecipes().map(name => "`" + name + "`").join(" / ")}。`,
        "配方是**确定性**的：同一个配方永远得到同一批索引，失败可以无限次重放；",
        "并且按维度分配名额，而不是随机抽样 —— 随机抽样在几百亿的空间里几乎抽不到",
        "「服务端强断 + 双连接 + 页面扰动同时出现」这种高风险组合。",
        "",
        "## 成本估算",
        "",
        ...renderCost(throughput),
        "",
    );

    // 覆盖率自检：每一个维度取值都必须至少能出现在一条合法 case 里
    // 组合轴用 COMBO 的键名（trick 在 combo 里叫 trick），不是维度名 pageTrick
    const COMBO_AXIS = {shape: "shape", send: "send", server: "server", protocol: "protocol", pageTrick: "trick", parts: "parts"};
    const missing = [];
    for (const [axis, values] of Object.entries(AXIS_VALUES)) {
        const comboKey = COMBO_AXIS[axis];
        if (!comboKey) {
            // 自由轴：解码器会给它每个取值，天然全覆盖
            continue;
        }
        for (const value of values) {
            if (!COMBOS.some(combo => combo[comboKey] === value)) {
                missing.push(`${axis}=${value}`);
            }
        }
    }
    lines.push("## 覆盖自检", "");
    if (missing.length === 0) {
        lines.push("组合轴上的每个取值都至少出现在一条合法 case 里。");
    } else {
        lines.push("以下取值没有出现在任何合法组合里（需要补 combo 或删掉该取值）：", "");
        for (const item of missing) {
            lines.push(`- ${item}`);
        }
    }

    const output = lines.join("\n") + "\n";

    if (jsonOnly) {
        console.log(JSON.stringify({stats, throughput, missing}, null, 2));
        return;
    }
    fs.mkdirSync(REPORTS, {recursive: true});
    fs.writeFileSync(path.join(REPORTS, "space-report.md"), output);
    console.log(output);
    console.log("已写入 reports/space-report.md");
}

main();
