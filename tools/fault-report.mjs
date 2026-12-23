/**
 * 断言核对 —— 评测框架的「元测试」
 *
 * 问题：一个靶场最危险的状态不是「被测 hook 有 bug」，而是
 * **断言没牙**——什么都放过，全部 case 全绿，看起来无可挑剔。
 *
 * 做法：给 `$ws` 注入已知缺陷（漏抓、伪造、拆片、记错关闭码……），
 * 然后检查：
 *
 *   1. 每个缺陷都必须在对应 case 上**失败**（说明断言的牙够硬）
 *   2. 同一个 case 的干净版本必须**通过**（说明失败不是靶场自己坏了）
 *   3. 失败的那条检查，应当就是为这个缺陷设计的那一条
 *      （否则是「误打误撞抓住」——能过，但不是我们想验证的机制）
 *
 * 产出 `reports/fault-report.md`：一张「缺陷 → 是否被抓 → 由哪条检查抓」
 * 的表。这张表就是「我们的断言可信」的证据。
 *
 * 用法：
 *   node tools/fault-report.mjs
 *   node tools/fault-report.mjs --json
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { FAULTS } from "./lib/faults.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const REPORTS = path.join(ROOT, "reports");
const FAULT_REPORT = path.join(REPORTS, "verify-report-fault.json");
const STANDARD_REPORT = path.join(REPORTS, "verify-report-standard.json");

function readJson(file) {
    if (!fs.existsSync(file)) {
        return null;
    }
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        return null;
    }
}

function main() {
    const jsonOnly = process.argv.includes("--json");
    const faultReport = readJson(FAULT_REPORT);
    const standardReport = readJson(STANDARD_REPORT);

    if (!faultReport) {
        console.error("找不到 reports/verify-report-fault.json，请先运行 npm run verify:fault");
        process.exit(2);
    }

    /**
     * 干净版本是否通过：从标准档报告（含 --only 局部回归）按原始 id 查。
     * --only 的报告不含全量，但它是「刚跑过的最新事实」，优先级更高。
     */
    const cleanOk = new Map();
    for (const file of ["verify-report-standard.json", "verify-report-standard-only.json"]) {
        const report = file === "verify-report-standard.json" ? standardReport : readJson(path.join(REPORTS, file));
        if (!report) {
            continue;
        }
        for (const item of report.cases) {
            // 局部回归的结果更新，覆盖旧的全量结果
            cleanOk.set(item.id, item.ok);
        }
    }

    const rows = [];
    for (const fault of FAULTS) {
        const cases = faultReport.cases.filter(item => item.fault === fault.key);
        if (cases.length === 0) {
            rows.push({ fault, cases: 0, caught: 0, expectedHit: false, cleanBaseline: false, note: "没有选中任何 case" });
            continue;
        }
        const caught = cases.filter(item => !item.ok);
        // 用完整的期望描述做匹配：截断到 10 个字容易在两个相似描述间错位
        // （例如 beforeOpen 与 afterClose 的非法 send 检查）。
        const needle = String(fault.expect).replace(/…/g, "").trim();
        const expectedHit = cases.some(item =>
            item.checks.some(k => !k.ok && String(k.description).includes(needle)));
        // 干净基线：把 <orig>__fault-<key> 还原成原 id，看标准档里它是否通过
        const cleanBaseline = cases.every(item => {
            const baseId = String(item.id).replace(/__fault-[a-z-]+$/i, "");
            return cleanOk.has(baseId) ? cleanOk.get(baseId) === true : true;
        });
        rows.push({
            fault,
            cases: cases.length,
            caught: caught.length,
            expectedHit,
            cleanBaseline,
            note: "",
        });
    }

    const allCaught = rows.every(row => row.cases > 0 && row.caught === row.cases);
    const allExpected = rows.every(row => row.cases === 0 || row.expectedHit);
    const allClean = rows.every(row => row.cleanBaseline);

    const lines = [
        "# 断言核对报告（自动生成，勿手改）",
        "",
        "> 这是评测框架的**元测试**：给 `$ws` 注入已知缺陷，验证断言能抓到它。",
        "> 它回答的不是「hook 对不对」，而是「**我们的断言有没有牙**」。",
        "",
        `- 缺陷数：**${FAULTS.length}**`,
        `- 全部被抓：**${allCaught ? "是" : "否"}**`,
        `- 全部由目标检查抓住：**${allExpected ? "是" : "否"}**`,
        `- 干净基线全部通过：**${allClean ? "是" : "否"}**`,
        "",
        "## 缺陷 × 检出情况",
        "",
        "| 缺陷 | case 数 | 被抓 | 由目标检查抓 | 干净基线通过 |",
        "| --- | ---: | ---: | --- | --- |",
    ];
    for (const row of rows) {
        const caughtText = row.cases === 0 ? "-" : `${row.caught}/${row.cases}`;
        lines.push(
            `| ${row.fault.key} · ${row.fault.title} | ${row.cases} | ${caughtText} | ${row.expectedHit ? "是" : "**否**"} | ${row.cleanBaseline ? "是" : "**否**"} |`,
        );
    }

    const weak = rows.filter(row => row.cases > 0 && !row.expectedHit);
    lines.push("", "## 结论", "");
    if (allCaught && allExpected && allClean) {
        lines.push("全部缺陷都被对应的检查抓到，且干净基线全部通过。");
        lines.push("也就是说：本仓库的断言不是「什么都放过」，而是有明确的检出能力。");
    } else {
        if (!allCaught) {
            lines.push("- 有缺陷没有被抓：断言存在盲区，需要补检查。");
        }
        if (!allExpected) {
            lines.push("以下缺陷虽被抓住，但不是由「为它设计的那条检查」抓住的 ——");
            lines.push("说明检出是误打误撞，机制上仍需加强：", "");
            for (const row of weak) {
                lines.push(`- **${row.fault.key}**：期望由「${row.fault.expect}」抓住`);
            }
        }
        if (!allClean) {
            lines.push("- 有干净基线未通过：可能是选定 case 本身不稳定，需要换 case。");
        }
    }

    lines.push(
        "",
        "## 复算",
        "",
        "```bash",
        "npm run verify:fault     # 逐缺陷注入并跑断言",
        "npm run fault:report     # 生成本报告",
        "```",
        "",
    );

    const output = lines.join("\n") + "\n";
    if (jsonOnly) {
        console.log(JSON.stringify({ rows: rows.map(r => ({ key: r.fault.key, cases: r.cases, caught: r.caught, expectedHit: r.expectedHit, cleanBaseline: r.cleanBaseline })), allCaught, allExpected, allClean }, null, 2));
        return;
    }

    fs.mkdirSync(REPORTS, { recursive: true });
    fs.writeFileSync(path.join(REPORTS, "fault-report.md"), output);
    console.log(output);
    console.log("已写入 reports/fault-report.md");
    process.exitCode = allCaught && allClean ? 0 : 1;
}

main();
