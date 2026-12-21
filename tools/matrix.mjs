/**
 * 能力矩阵 —— 把验收报告折叠成「每项对外能力都有哪些 case 验证」
 *
 * 为什么需要它：
 * 靶场一次跑几百条 case，失败时人看到的是 case id；但真正要回答的问题是
 * 「websocket-hook 的哪项能力现在是可信的、哪项还没被验证」。
 *
 * 做法：
 * - 能力清单是手工维护的契约（对应 `$ws` 的方法与文档承诺）
 * - 每条 case 按 `spec` / 维度归入一项或多项能力
 * - 只统计「已被至少一条 case 覆盖」的能力，未覆盖的显式列出
 *
 * 用法：
 *   node tools/matrix.mjs            读 reports/verify-report.json 生成矩阵
 *   node tools/matrix.mjs --report reports/verify-report.json
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

/**
 * 能力清单 —— 与 `websocket-hook` 的公开承诺一一对应
 *
 * `match` 判断一条 case 是否验证了这项能力；`为什么` 说明它防的是哪类漏抓。
 * 新增能力时只加一条，不改统计逻辑。
 */
const CAPABILITIES = [
    {name: "连接可见性", method: "getConnections", match: () => true, why: "所有 case 都要求快照里出现这条连接"},
    {name: "连接元数据", method: "getConnections → protocol / binaryType", match: spec => spec.protocol && spec.protocol !== "none", why: "子协议协商结果、binaryType 跟踪"},
    {name: "发送录制（实例方法）", method: "getMessages({direction:'send'})", match: spec => spec.send === "instance", why: "socket.send 主路径"},
    {name: "发送录制（原型绕过）", method: "getMessages({direction:'send'})", match: spec => spec.send === "prototype", why: "WebSocket.prototype.send.call(...) 兜底"},
    {name: "发送录制（异步时机）", method: "getMessages({direction:'send'})", match: spec => setTimeoutKeys().includes(spec.send), why: "宏任务 / 微任务 / rAF 里的 send 不能丢"},
    {name: "非法时机不伪造流量", method: "getMessages({direction:'send'})", match: spec => spec.send === "beforeOpen" || spec.send === "afterClose", why: "CONNECTING / CLOSED 阶段 send 不录制"},
    {name: "接收录制（onmessage）", method: "getMessages({direction:'receive'})", match: spec => spec.receive === "onmessage", why: "属性路径"},
    {name: "接收录制（addEventListener）", method: "getMessages({direction:'receive'})", match: spec => spec.receive === "addEventListener", why: "包装器路径"},
    {name: "接收去重（两条路径并存）", method: "getMessages", match: spec => spec.receive === "both", why: "同一事件只录一条"},
    {name: "handleEvent 对象监听器", method: "getMessages", match: spec => spec.receive === "handleEvent", why: "EventListenerObject 支持"},
    {name: "once 语义", method: "getMessages / 页面 handler 计数", match: spec => spec.receive === "once", why: "原生 once 不被破坏"},
    {name: "无 handler 也录制", method: "getMessages", match: spec => spec.receive === "none", why: "观察者先于页面 handler"},
    {name: "二进制内容（ArrayBuffer）", method: "getMessages → base64", match: spec => spec.binaryType === "arraybuffer", why: "同步拿到字节"},
    {name: "Blob 异步回填", method: "getMessages → base64", match: spec => spec.payload === "blob" || spec.payload === "blobEmpty", why: "默认 binaryType=blob 时异步补齐内容"},
    {name: "分片消息重组", method: "getMessages", match: spec => spec.parts && spec.parts !== "na", why: "多帧重组为 1 条"},
    {name: "连发不丢消息", method: "getMessages", match: spec => Number(spec.volume) > 1, why: "同步连发 / 服务端连发"},
    {name: "长轮次录制", method: "getMessages", match: spec => Number(spec.volume) >= 16, why: "几十条连发时序号与内容不错位"},
    {name: "关闭码与 reason", method: "getConnections → closeCode / closeReason", match: spec => ["closeAfterReply", "echoCloseImmediate", "closeOnOpen", "pingThenClose", "silentClose3000"].includes(spec.server), why: "非标准关闭码"},
    {name: "异常断开（1006）", method: "getConnections → closeCode", match: spec => ["abortAfterReply", "echoAbortImmediate", "abortOnOpen", "silentAbort300"].includes(spec.server), why: "TCP 强断，无 close 帧"},
    {name: "握手拒绝", method: "getConnections", match: spec => String(spec.server).startsWith("rejectHandshake"), why: "4xx/5xx 拒绝，只有 error+close"},
    {name: "ping 不影响录制", method: "getMessages", match: spec => spec.server === "ping" || spec.server === "pingBurst3" || spec.server === "pingThenClose", why: "控制帧不产生 message"},
    {name: "双连接隔离", method: "getConnections / getMessages", match: spec => spec.shape === "two" || spec.shape === "twoMixed", why: "消息不串连接、一条关闭不影响另一条"},
    {name: "重连", method: "getConnections", match: spec => spec.shape === "reconnect", why: "旧连接关闭、新连接可见"},
    {name: "页面扰动不破坏录制", method: "getMessages / getConnections", match: spec => spec.pageTrick && spec.pageTrick !== "none", why: "摘监听器、抛异常、原型污染、Symbol 事件名"},
    {name: "页面主动关闭", method: "getConnections → closeCode", match: spec => spec.shape === "pageClose" || spec.pageTrick === "closeInHandler", why: "页面与 hook 记录的 close 一致"},
    {name: "WebSocketStream", method: "getConnections / send / receive", match: spec => spec.receive === "stream", why: "实验性流式 API 的独立 hook"},
    {name: "非标准连接来源", method: "getConnections", match: spec => spec.receive === "matrix", why: "Worker / iframe / Proxy / 注入前已存在"},
    {name: "Agent 发包", method: "send(ref, data)", match: spec => spec.send === "agent", why: "由 Agent 主动往页面连接写入"},
    {name: "插件改写", method: "registerScript / onSend / onMessage", match: spec => spec.send === "agent", why: "改写被录制、原文保留、原始 send 只调一次"},
    {name: "导出", method: "exportData", match: spec => spec.receive === "agent", why: "五种格式都能产出非空字节，pcap 带魔数"},
    {name: "加密分析", method: "getCryptoReport / decryptMessage", match: spec => spec.receive === "agent", why: "能发现页面原语、分类密文、借页面 decrypt 解出明文"},
    // 下面三项来自 hard-format-codecs：二进制帧怎么被解释，没有页面维度可生成，
    // 但决定 Agent 能否读懂协议。用 feature 标记而不是按 case id 硬匹配，
    // 这样后续再补同类硬案例时只需带同一个 feature。
    // 按「这条 case 断言了哪些检查」归类，而不是按 spec 标记：
    // 能力矩阵要回答的是「这项能力真的被验证过」，硬案例的 spec 是流程描述，
    // 不携带能力信息；而检查条目的措辞直接对应能力。
    {
        name: "二进制编码器",
        method: "getMessages({format}) → format / text",
        matchCheck: check => check.includes("编码器认领") || check.includes("protobuf"),
        verify: checks => checks.some(check => check.includes("msgpack") && check.includes("编码器认领"))
            && checks.some(check => check.includes("protobuf"))
            && checks.some(check => check.includes("json 编码器")),
        why: "msgpack / protobuf / xml 被认领并还原结构，而不是退化成 hex",
    },
    {
        name: "压缩报文展开",
        method: "expandMessage(id)",
        matchCheck: check => check.includes("expand"),
        verify: checks => checks.some(check => check.includes("compressed"))
            && checks.some(check => check.includes("原地替换")),
        why: "gzip/zlib 原地替换明文，不新增消息、幂等",
    },
    {
        name: "协议结构推断",
        method: "getProtocolOverview / getCryptoReport().protocol",
        matchCheck: check => check.includes("协议推断"),
        verify: checks => checks.some(check => check.includes("结构类别"))
            && checks.some(check => check.includes("样本 id"))
            && checks.some(check => check.includes("一致")),
        why: "按结构签名聚类、识别疑似心跳、给出可用样本 id",
    },
];

function setTimeoutKeys() {
    return ["setTimeout", "microtask", "queueMicrotask", "requestAnimationFrame"];
}

function argValue(flag, fallback = null) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

/**
 * 汇总所有验收报告
 *
 * 能力矩阵回答的是「哪些能力现在可信」，不是「最近一次某个小档位里有什么」。
 * 只读一个文件会把结论缩到那一次的规模（例如 --only 回归 2 条）。
 * 所以这里读取 reports/ 下全部报告，按 case 去重合并：
 * 同一 case 以「最近一次」为准（修好了就该算好，坏了也该算坏）。
 */
function collectCases() {
    const dir = path.join(ROOT, "reports");
    if (!fs.existsSync(dir)) {
        return [];
    }
    const merged = new Map();
    const files = fs.readdirSync(dir)
        .filter(name => /^verify-report-[a-z-]+(?:-shard-[0-9]+of[0-9]+)?\.json$/.test(name))
        .map(name => ({name, at: fs.statSync(path.join(dir, name)).mtimeMs}))
        .sort((a, b) => b.at - a.at);
    // 从最新到最旧；同一个 id 只保留第一次见到的（即最新的）
    for (const file of files) {
        let report;
        try {
            report = JSON.parse(fs.readFileSync(path.join(dir, file.name), "utf8"));
        } catch (error) {
            continue;
        }
        for (const item of report.cases ?? []) {
            if (!merged.has(item.id)) {
                merged.set(item.id, item);
            }
        }
    }
    return [...merged.values()];
}

function main() {
    const explicit = argValue("--report");
    let cases;
    let sourceText;
    if (explicit) {
        const reportPath = path.resolve(ROOT, explicit);
        if (!fs.existsSync(reportPath)) {
            console.error(`找不到验收报告：${reportPath}\n请先运行 node tools/verify.mjs`);
            process.exit(2);
        }
        const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
        cases = report.cases ?? [];
        sourceText = `\`${path.relative(ROOT, reportPath)}\`（单份报告）`;
    } else {
        cases = collectCases();
        if (cases.length === 0) {
            console.error("reports/ 下没有可用的验收报告，请先运行 node tools/verify.mjs");
            process.exit(2);
        }
        sourceText = "reports/ 下全部验收报告（按 case 去重合并，以最近一次为准）";
    }
    const specOf = item => item.spec || {};

    // 能力覆盖有两种判据：
    // - `match(spec)`：生成器 case 的维度直接对应能力（send 路径、binaryType…）
    // - `matchCheck(text)`：硬案例的 spec 是流程描述，能力体现在它断言的检查措辞上
    const checksOf = item => (item.checks ?? []).map(check => String(check.description ?? ""));
    const checksOk = item => (item.checks ?? []).map(check => check.ok === true);
    const coveredBy = (capability, item) => {
        if (capability.matchCheck) {
            const texts = checksOf(item);
            const passedAll = checksOk(item).every(Boolean);
            // 有 verify 时：不仅相关检查出现了，还要求它们**以及整条 case**都通过；
            // 只出现检查但结果是失败，不能算覆盖。
            return capability.verify ? (passedAll && capability.verify(texts)) : (passedAll && texts.some(text => capability.matchCheck(text)));
        }
        return capability.match(specOf(item));
    };

    const rows = CAPABILITIES.map(capability => {
        const covered = cases.filter(item => coveredBy(capability, item));
        const failed = covered.filter(item => !item.ok);
        return {
            name: capability.name,
            method: capability.method,
            why: capability.why,
            covered: covered.length,
            passed: covered.length - failed.length,
            failed: failed.length,
            failedCases: failed.slice(0, 20).map(item => item.id),
        };
    });

    const coveredCount = rows.filter(row => row.covered > 0).length;
    const trusted = rows.filter(row => row.covered > 0 && row.failed === 0).length;
    const lines = [
        "# 能力矩阵",
        "",
        `- 验收报告：${sourceText}`,
        `- case 总数：${cases.length}`,
        `- 能力项：${rows.length}，已被覆盖：${coveredCount}，全部通过：${trusted}`,
        "",
        "| 能力 | 对外方法 | case 数 | 通过 | 失败 | 说明 |",
        "| --- | --- | --- | --- | --- | --- |",
    ];
    for (const row of rows) {
        const coverage = row.covered === 0 ? "未覆盖" : `${row.covered}`;
        lines.push(`| ${row.name} | \`${row.method}\` | ${coverage} | ${row.covered === 0 ? "-" : row.passed} | ${row.covered === 0 ? "-" : row.failed} | ${row.why} |`);
    }

    const uncovered = rows.filter(row => row.covered === 0);
    if (uncovered.length > 0) {
        lines.push("", "## 本次报告未覆盖的能力", "");
        for (const row of uncovered) {
            lines.push(`- **${row.name}**（\`${row.method}\`）：${row.why}`);
        }
    }

    const failing = rows.filter(row => row.failed > 0);
    if (failing.length > 0) {
        lines.push("", "## 失败能力明细", "");
        for (const row of failing) {
            lines.push(`- **${row.name}**：${row.failed} 条失败`);
            for (const id of row.failedCases) {
                lines.push(`  - \`${id}\``);
            }
        }
    }

    const output = lines.join("\n") + "\n";
    fs.mkdirSync(path.join(ROOT, "reports"), {recursive: true});
    fs.writeFileSync(path.join(ROOT, "reports", "capability-matrix.md"), output);
    console.log(output);
    console.log("已写入 reports/capability-matrix.md");
}

main();
