/**
 * 覆盖率统计 —— 把「跑过的 case」折算成「空间与维度的覆盖」
 *
 * 为什么需要它：
 * `verify.mjs` 的回答是「这批 case 过了没有」；但靶场的承诺是
 * 「覆盖至少 N 条 case」。这两个问题之间的桥是覆盖率：
 * - 已执行了多少条互不相同的空间坐标（去重后）
 * - 每个维度取值被执行过几次（没有执行的显式列出）
 * - 每个「维度取值 × 服务端行为」的格子是否被碰过
 *
 * 做法：读取 `reports/` 下所有 `verify-report-*.json`（任意档位、任意分片），
 * 把它们的 case 按「全局索引」去重合并。
 * - mega 档的 id 直接是索引
 * - standard 档的 id 不是索引，用 `encode(spec)` 反查
 *
 * 这个脚本是**累加器**：分片跑完一批就把报告留在 reports/ 下，
 * 覆盖率会随分片数单调上升，不会因为重新跑一次 standard 而倒退。
 *
 * 用法：
 *   node tools/coverage.mjs
 *   node tools/coverage.mjs --json
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { AXIS_VALUES, SPACE_SIZE, formatCount, spaceStats, encode } from "./lib/space.mjs";
import { indexOfMegaId, megaIdOf } from "../server/case-space.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const REPORTS = path.join(ROOT, "reports");

/** 读所有报告，返回去重后的执行记录 */
function loadExecutions() {
    if (!fs.existsSync(REPORTS)) {
        return [];
    }
    // 报告文件名形如 verify-report-<tier>[-shard-i-of-N][-<页码>].json；
    // 宽松匹配所有 verify-report-*.json，避免新档位被静默漏掉
    const files = fs.readdirSync(REPORTS)
        .filter(name => name.startsWith("verify-report-") && name.endsWith(".json"));
    const byKey = new Map();
    for (const file of files) {
        let report;
        try {
            report = JSON.parse(fs.readFileSync(path.join(REPORTS, file), "utf8"));
        } catch (error) {
            continue;
        }
        // checkpoint 报告只包含「跑到一半」的部分：它不是结论来源，
        // 只在没有完整报告时补位。这里按「完整报告优先、checkpoint 次之」合并。
        const isCheckpoint = report.checkpoint === true;
        for (const item of report.cases ?? []) {
            const fromId = indexOfMegaId(item.id);
            const index = fromId !== null ? fromId : (item.spec ? encode(item.spec) : null);
            if (index === null) {
                // 硬案例（Worker / iframe / Agent 动作 / 编码器）的 spec 不在空间坐标里，
                // 但它们确实被执行过：用 "hard:<id>" 记一条，不混入坐标去重集合
                if (String(item.id).startsWith("hard-")) {
                    byKey.set(String(item.id), {...item, index: null, file});
                }
                continue;
            }
            const previous = byKey.get(index);
            // 合并优先级：
            // 1) 非 checkpoint 的完整报告 > checkpoint 报告（后者只是中途快照）
            // 2) 同一来源下，保留「最近一次失败」：覆盖率可以累加，
            //    但能力结论必须以最后一次为准（修了又坏和坏了又修是两件事）
            if (!previous) {
                byKey.set(index, {...item, index, file, checkpoint: isCheckpoint});
                continue;
            }
            if (previous.checkpoint && !isCheckpoint) {
                byKey.set(index, {...item, index, file, checkpoint: isCheckpoint});
                continue;
            }
            if (!previous.checkpoint && isCheckpoint) {
                continue;
            }
            if (previous.ok === false && item.ok === true) {
                byKey.set(index, {...item, index, file, checkpoint: isCheckpoint});
            } else if (previous.ok === true && item.ok === false) {
                byKey.set(index, {...item, index, file, checkpoint: isCheckpoint});
            }
        }
    }
    return [...byKey.values()];
}

function main() {
    const jsonOnly = process.argv.includes("--json");
    const executions = loadExecutions();
    const stats = spaceStats();

    // 维度覆盖：每个轴取值被多少条执行过的 case 覆盖
    const axisCoverage = {};
    for (const [axis, values] of Object.entries(AXIS_VALUES)) {
        axisCoverage[axis] = {};
        for (const value of values) {
            axisCoverage[axis][value] = 0;
        }
    }
    // 交叉覆盖：服务端行为 × 连接形态
    const cross = {};
    const cross2 = {};
    for (const item of executions) {
        const spec = item.spec || {};
        for (const axis of Object.keys(AXIS_VALUES)) {
            if (spec[axis] !== undefined && axisCoverage[axis][String(spec[axis])] !== undefined) {
                axisCoverage[axis][String(spec[axis])] += 1;
            }
        }
        if (AXIS_VALUES.server.includes(spec.server) && AXIS_VALUES.shape.includes(spec.shape)) {
            const key = `${spec.server} × ${spec.shape}`;
            cross[key] = (cross[key] || 0) + 1;
        }
        // 第二个交叉面：接收路径 × 发送路径。这两条轴决定 hook 的两套拦截代码，
        // 「接收能抓、发送也能抓」不等于「两者交叠时都能抓」。
        // 只统计真实取值表中的组合：硬案例的 receive/send 是 "agent"/"matrix"，
        // 它们不属于空间的这两条轴，混进来会让覆盖率出现 >100% 的数字
        if (AXIS_VALUES.receive.includes(spec.receive) && AXIS_VALUES.send.includes(spec.send)) {
            const key2 = `${spec.receive} × ${spec.send}`;
            cross2[key2] = (cross2[key2] || 0) + 1;
        }
    }

    const executed = executions.length;
    const passed = executions.filter(item => item.ok).length;
    const failed = executed - passed;
    // 百分比只对「落在空间坐标里的 case」有意义；硬案例不属于空间
    const inSpace = executions.filter(item => item.index !== null && item.index !== undefined).length;
    const percent = (inSpace / SPACE_SIZE) * 100;

    const uncovered = [];
    for (const [axis, values] of Object.entries(axisCoverage)) {
        for (const [value, count] of Object.entries(values)) {
            if (count === 0) {
                uncovered.push(`${axis}=${value}`);
            }
        }
    }

    const crossTotal = AXIS_VALUES.server.length * AXIS_VALUES.shape.length;
    const crossCovered = Object.keys(cross).length;
    const cross2Total = AXIS_VALUES.receive.length * AXIS_VALUES.send.length;
    const cross2Covered = Object.keys(cross2).length;

    const lines = [
        "# 覆盖率报告（自动生成，勿手改）",
        "",
        `- mega 空间：**${stats.spaceText}** 条`,
        `- 已执行（去重，跨所有报告/分片）：**${formatCount(executed)}** 条（空间坐标 ${formatCount(inSpace)} 条，${percent.toFixed(4)}%；硬案例 ${formatCount(executed - inSpace)} 条）`,
        `- 通过：${formatCount(passed)}，失败：${formatCount(failed)}`,
        `- 交叉格 ① 服务端行为 × 连接形态：${crossCovered}/${crossTotal}`,
        `- 交叉格 ② 接收路径 × 发送路径：${cross2Covered}/${cross2Total}`,
        "",
        "## 维度覆盖",
        "",
        "| 维度 | 取值 | 执行次数 |",
        "| --- | --- | --- |",
    ];
    for (const [axis, values] of Object.entries(axisCoverage)) {
        for (const [value, count] of Object.entries(values)) {
            lines.push(`| ${axis} | ${value} | ${count === 0 ? "**0**" : formatCount(count)} |`);
        }
    }
    lines.push("", "## 未覆盖的维度取值", "");
    if (uncovered.length === 0) {
        lines.push("所有维度取值都已被至少一条执行过的 case 覆盖。");
    } else {
        for (const item of uncovered) {
            lines.push(`- ${item}`);
        }
    }

    // 失败 case 的索引可以直接贴进 `--only` 重放
    if (failed > 0) {
        lines.push("", "## 失败 case（可直接重放）", "", "```bash", "node tools/verify.mjs --only " +
            executions.filter(item => !item.ok).slice(0, 20).map(item => megaIdOf(item.index)).join(","), "```");
    }

    const output = lines.join("\n") + "\n";
    if (jsonOnly) {
        console.log(JSON.stringify({executed, passed, failed, percent, uncovered, crossCovered, crossTotal}, null, 2));
        return;
    }
    fs.mkdirSync(REPORTS, {recursive: true});
    fs.writeFileSync(path.join(REPORTS, "coverage-report.md"), output);
    console.log(output);
    console.log("已写入 reports/coverage-report.md");
}

main();
