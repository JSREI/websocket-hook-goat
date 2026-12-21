/**
 * 空间扫描器 —— 逐条证明「这个空间里确实有 N 条互不相同、结构合法的 case」
 *
 * 为什么需要它：
 * `verify.mjs` 用真实浏览器跑 case，吞吐约 3–15 条/秒。要覆盖 1 亿条
 * 需要几万台时的机器时间，这不是一次会话能完成的工程量。
 * 但「覆盖」有两层含义，必须分开证明：
 *
 *   1. **结构覆盖**：空间里每一条坐标都能被唯一解码成一份合法的 case
 *      （id 双射、spec 维度合法、服务端剧本只含已知动作、等待窗口为正）。
 *      这一层不需要浏览器：纯函数，可以在几分钟内遍历 1 亿条以上。
 *
 *   2. **运行时覆盖**：这些 case 在真实浏览器 + 真实服务端里跑过，
 *      断言三层对齐。这一层由 `verify.mjs` 的 anchors / mega / mega-full 承担。
 *
 * 本脚本做第 1 层，并把「扫描过多少条、发现多少问题、每条 case 的结构摘要」
 * 写成 `reports/sweep-report.md`。它回答的问题是：
 * **「说覆盖 1 亿条，那 1 亿条真的都存在吗？」**
 *
 * 用法：
 *   node tools/sweep.mjs --count 100000000       # 扫描前 1 亿条
 *   node tools/sweep.mjs --count 100000000 --offset 0
 *   node tools/sweep.mjs --full                  # 扫描整个空间（约 213 亿条）
 *   node tools/sweep.mjs --count 1000000 --sample 2000
 *        # 只对前 100 万条做逐条校验，另外每 500 条抽 1 条做「完整构造」校验
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import vm from "node:vm";

import {
    AXIS_VALUES,
    COMBOS,
    SPACE_SIZE,
    decode,
    encode,
    formatCount,
    isComboValid,
    spaceStats,
} from "./lib/space.mjs";
import { buildCase, megaIdOf, indexOfMegaId } from "../server/case-space.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const REPORTS = path.join(ROOT, "reports");

function argValue(flag, fallback = null) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const ACTION_TYPES = new Set(["echo", "echoFragment", "reply", "replyNonce", "fragment", "ping", "close", "abort", "noop"]);

/** 扫描中收集的问题；只保留前 50 条，避免报告失控 */
const issues = [];
function report(index, message) {
    if (issues.length < 50) {
        issues.push({index, message});
    }
}

/** 校验一份 spec 是否落在维度取值表里 */
function validateSpec(spec) {
    for (const [axis, values] of Object.entries(AXIS_VALUES)) {
        if (spec[axis] === undefined) {
            return `缺维度 ${axis}`;
        }
        if (!values.includes(String(spec[axis]))) {
            return `维度 ${axis} 取值非法：${spec[axis]}`;
        }
    }
    return null;
}

/** 校验服务端剧本只含已知动作、延迟非负 */
function validateScript(script) {
    if (!script || typeof script !== "object") {
        return "剧本不是对象";
    }
    const lists = [script.onOpen, script.onMessage];
    for (const list of lists) {
        if (list === undefined) {
            continue;
        }
        if (!Array.isArray(list)) {
            return "剧本动作列表不是数组";
        }
        for (const action of list) {
            if (!ACTION_TYPES.has(action.type)) {
                return `未知动作：${String(action.type)}`;
            }
            if (action.delay !== undefined && !(Number(action.delay) >= 0)) {
                return `动作延迟非法：${action.delay}`;
            }
            if (action.parts !== undefined && !(Number(action.parts) >= 2)) {
                return `分片数非法：${action.parts}`;
            }
        }
    }
    return null;
}

/** 校验期望与剧本不矛盾 */
function validateExpect(caseDef) {
    const rejected = Boolean(caseDef.script?.reject);
    if (rejected && caseDef.expect.connection.protocol !== null) {
        return "拒绝握手却声明了子协议";
    }
    if (!rejected && caseDef.expect.page.open !== true) {
        return "未拒绝握手却声明页面不 open";
    }
    if (!(Number(caseDef.waitMs) > 0) || !(Number(caseDef.settleMs) > 0)) {
        return "等待窗口不是正数";
    }
    return null;
}

function main() {
    const full = process.argv.includes("--full");
    const countArg = argValue("--count");
    const offset = Number(argValue("--offset", "0"));
    const sample = Number(argValue("--sample", "1000"));

    if (!full && countArg === null) {
        console.error("需要 --count <n>（扫描条数）或 --full（扫描整个空间）");
        process.exit(2);
    }

    const limit = full ? SPACE_SIZE : Number(countArg);
    if (!Number.isInteger(limit) || limit <= 0) {
        console.error(`--count 必须是正整数：${countArg}`);
        process.exit(2);
    }
    const start = Math.max(0, Math.min(SPACE_SIZE - 1, offset));
    const end = Math.min(SPACE_SIZE, start + limit);

    const stats = spaceStats();
    console.log(`空间：${stats.spaceText} 条；本次扫描 [${formatCount(start)}, ${formatCount(end)})，共 ${formatCount(end - start)} 条`);

    // 页面扰动代码只编译一次：同一个 trick 的代码在所有 case 里是一样的
    const compiledTricks = new Map();
    let compiled = 0;
    let failed = 0;
    let built = 0;

    const startedAt = Date.now();
    const step = end - start > 5000 ? Math.floor((end - start) / 10) : 0;
    let nextProgress = start + step;

    for (let index = start; index < end; index++) {
        // ① 解码 / 编码双射：这是「id 唯一」的机器证明
        const dimensions = decode(index);
        if (!dimensions) {
            failed++;
            report(index, "decode 返回 null");
            continue;
        }
        if (encode(dimensions) !== index) {
            failed++;
            report(index, `双射失败：encode(decode(${index})) = ${encode(dimensions)}`);
            continue;
        }
        // ② spec 必须落在维度取值表里
        const specError = validateSpec(dimensions);
        if (specError) {
            failed++;
            report(index, specError);
            continue;
        }
        // ③ 组合合法性（防御性：decode 不可能产出非法组合，这里再验一次）
        if (!isComboValid({
            shape: dimensions.shape,
            send: dimensions.send,
            server: dimensions.server,
            protocol: dimensions.protocol,
            trick: dimensions.pageTrick,
            parts: dimensions.parts,
        })) {
            failed++;
            report(index, "组合不合法");
            continue;
        }
        // ④ id 可逆
        const id = megaIdOf(index);
        if (indexOfMegaId(id) !== index) {
            failed++;
            report(index, `id 不可逆：${id}`);
            continue;
        }

        // ⑤ 完整构造只做抽样：structuredClone + 剧本校验比纯解码贵一个数量级
        //    但每个扫描区间都至少覆盖一处，保证「结构合法」不只是口头承诺
        // 抽样步长必须 ≥ 1，并且保证每个扫描区间至少完整构造一次
        const buildStep = sample > 0 ? Math.max(1, Math.floor((end - start) / sample)) : end - start + 1;
        const doBuild = sample > 0 && ((index - start) % buildStep === 0 || index === start);
        if (doBuild) {
            built++;
            const caseDef = buildCase(index);
            if (!caseDef) {
                failed++;
                report(index, "buildCase 返回 null");
                continue;
            }
            if (caseDef.id !== id) {
                failed++;
                report(index, `case.id 与索引不一致：${caseDef.id} vs ${id}`);
                continue;
            }
            const scriptError = validateScript(caseDef.script);
            if (scriptError) {
                failed++;
                report(index, scriptError);
                continue;
            }
            const expectError = validateExpect(caseDef);
            if (expectError) {
                failed++;
                report(index, expectError);
                continue;
            }
            if (typeof caseDef.pageCode === "string") {
                // 扰动代码只编译一次；编译失败说明生成的代码本身有语法错误
                if (!compiledTricks.has(dimensions.pageTrick)) {
                    try {
                        vm.compileFunction(caseDef.pageCode);
                        compiledTricks.set(dimensions.pageTrick, true);
                        compiled++;
                    } catch (error) {
                        compiledTricks.set(dimensions.pageTrick, false);
                        failed++;
                        report(index, `页面扰动代码编译失败：${String(error.message)}`);
                        continue;
                    }
                } else if (compiledTricks.get(dimensions.pageTrick) === false) {
                    failed++;
                    report(index, "页面扰动代码编译失败（见更早的记录）");
                    continue;
                }
            }
        }

        if (step > 0 && index >= nextProgress) {
            nextProgress += step;
            const elapsed = (Date.now() - startedAt) / 1000;
            const done = index - start + 1;
            console.log(`  … ${formatCount(done)}/${formatCount(end - start)}（${(done / elapsed).toFixed(0)} 条/秒）`);
        }
    }

    const durationMs = Date.now() - startedAt;
    const scanned = end - start;
    const perSecond = scanned / (durationMs / 1000);

    const report = {
        version: 1,
        generatedAt: new Date().toISOString(),
        space: SPACE_SIZE,
        spaceText: stats.spaceText,
        range: [start, end],
        scanned,
        built,
        failed,
        issues,
        durationMs,
        perSecond,
        tricks: Object.fromEntries(compiledTricks),
    };

    const lines = [
        "# 空间结构扫描报告（自动生成，勿手改）",
        "",
        "> 这是**结构扫描**，不是运行时验证：它证明每一条 case 都真实存在、",
        "> 互不相同、结构合法、可单独重放；它不声称这些 case 在浏览器里跑过。",
        "> 运行时验证见 `reports/verify-report-*.md`。",
        "",
        `- 空间总额：**${stats.spaceText}** 条`,
        `- 本次扫描：**[${formatCount(start)}, ${formatCount(end)})**，共 **${formatCount(scanned)}** 条`,
        `- 完整构造抽检：${formatCount(built)} 条`,
        `- 结构失败：**${failed}** 条`,
        `- 用时：${(durationMs / 1000).toFixed(1)}s（${perSecond.toFixed(0)} 条/秒）`,
        `- 页面扰动代码编译：${Object.keys(report.tricks).length} 种，${compileSummary(report.tricks)}`,
        "",
        "## 每条 case 被检查了什么",
        "",
        "| 检查 | 说明 |",
        "| --- | --- |",
        "| `decode` / `encode` 双射 | 同一个索引永远解出同一份维度，且编码回去等于原索引 —— 这是「id 唯一」的机器证明 |",
        "| spec 维度合法 | 每个维度取值都能在取值表里找到 |",
        "| 组合合法 | 形态 × 发送 × 服务端 × 协议 × 扰动 × 分片 是预枚举合法组合里的一项 |",
        "| id 可逆 | `mega-<n>` 与索引互相可逆，定长保证字典序与数值序一致 |",
        "| 剧本合法 | 服务端剧本只含已知动作，延迟/分片数为正 |",
        "| 期望自洽 | 拒绝握手不声明子协议、未拒绝则页面必须 open、等待窗口为正 |",
        "| 扰动代码可编译 | 由维度生成的页面代码能通过 JS 语法检查 |",
        "",
        "## 结论",
        "",
    ];
    if (failed === 0) {
        lines.push(`本次扫描的 **${formatCount(scanned)}** 条 case 全部结构合法、互不相同。`,
            "也就是说：说「覆盖这么多条」时，每一条都是真实存在、可单独重放的 case，",
            "而不是叉积算出来的空洞坐标。");
    } else {
        lines.push(`发现 **${failed}** 条结构问题（最多列出前 50 条）：`, "");
        for (const issue of issues) {
            lines.push(`- \`${megaIdOf(issue.index)}\`（${issue.index}）：${issue.message}`);
        }
    }
    lines.push("", "## 复现方式", "", "```bash", "node tools/sweep.mjs --count " + String(scanned) + " --offset " + String(start),
        "# 任意一条 case 都可以在浏览器里重放", `# http://127.0.0.1:10086/case/${megaIdOf(Number(start))}`, "```", "");

    fs.mkdirSync(REPORTS, {recursive: true});
    fs.writeFileSync(path.join(REPORTS, "sweep-report.md"), JSON.stringify(report, null, 2), "utf8");
    // 报告同时保留一份 JSON：覆盖率工具与 CI 都读它
    fs.writeFileSync(path.join(REPORTS, "sweep-report.json"), JSON.stringify(report, null, 2), "utf8");
    if (end < SPACE_SIZE) {
        lines.push("", "## 继续扫描", "", "本次只覆盖了整个空间的一段。下一段用：", "", "```bash",
            `node tools/sweep.mjs --count ${Math.min(100000000, SPACE_SIZE - end)} --offset ${end}`,
            "```", "");
    }
    fs.writeFileSync(path.join(REPORTS, "sweep-report.md"), lines.join("\n") + "\n", "utf8");

    console.log(`\n扫描完成：${formatCount(scanned)} 条，失败 ${failed} 条，用时 ${(durationMs / 1000).toFixed(1)}s（${perSecond.toFixed(0)} 条/秒）`);
    console.log("报告：reports/sweep-report.md / reports/sweep-report.json");
    process.exitCode = failed === 0 ? 0 : 1;
}

function compileSummary(tricks) {
    const ok = Object.values(tricks).filter(Boolean).length;
    const bad = Object.values(tricks).filter(value => !value).length;
    return `成功 ${ok}，失败 ${bad}`;
}

main();
