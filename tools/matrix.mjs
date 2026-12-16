/**
 * 能力矩阵 —— 把验收报告折叠成「每项对外能力都有哪些 case 验证」
 *
 * 为什么需要它：
 * 靶场一次跑几百条 case，失败时人看到的是 case id；但真正要回答的问题是
 * 「websocket-hook 的哪项能力现在是可信的、哪项还没被验证」。
 *
 * 做法：
 * - 能力清单是手工维护的契约（对应 `$ws` 的方法与文档承诺）
 * - 每条 case 通过 `dimensions` 与 `spec` 归入一项或多项能力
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
 * `match` 是判定函数：给定一条 case 的 `spec` / `dimensions` / `hard`，
 * 返回它是否验证了这项能力。新增能力时只加一条，不改统计逻辑。
 */
const CAPABILITIES = [
    {
        name: "连接可见性",
        method: "getConnections",
        match: () => true,
        why: "所有 case 都要求快照里出现这条连接",
    },
    {
        name: "连接元数据",
        method: "getConnections → protocol / binaryType / extensions",
        match: spec => spec.protocol && spec.protocol !== "none",
        why: "子协议协商结果、binaryType 跟踪",
    },
    {
        name: "发送录制（实例方法）",
        method: "getMessages({direction:'send'})",
        match: spec => spec.send === "instance",
        why: "socket.send 主路径",
    },
    {
        name: "发送录制（原型绕过）",
        method: "getMessages({direction:'send'})",
        match: spec => spec.send === "prototype",
        why: "WebSocket.prototype.send.call(...) 兜底",
    },
    {
        name: "非法时机不伪造流量",
        method: "getMessages({direction:'send'})",
        match: spec => spec.send === "beforeOpen" || spec.send === "afterClose",
        why: "CONNECTING / CLOSED 阶段 send 不录制",
    },
    {
        name: "接收录制（onmessage）",
        method: "getMessages({direction:'receive'})",
        match: spec => spec.receive === "onmessage",
        why: "属性路径",
    },
    {
        name: "接收录制（addEventListener）",
        method: "getMessages({direction:'receive'})",
        match: spec => spec.receive === "addEventListener",
        why: "包装器路径",
    },
    {
        name: "接收去重（两条路径并存）",
        method: "getMessages",
        match: spec => spec.receive === "both",
        why: "同一事件只录一条",
    },
    {
        name: "handleEvent 对象监听器",
        method: "getMessages",
        match: spec => spec.receive === "handleEvent",
        why: "EventListenerObject 支持",
    },
    {
        name: "once 语义",
        method: "getMessages / 页面 handler 计数",
        match: spec => spec.receive === "once",
        why: "原生 once 不被破坏",
    },
    {
        name: "无 handler 也录制",
        method: "getMessages",
        match: spec => spec.receive === "none",
        why: "观察者先于页面 handler",
    },
    {
        name: "二进制内容（ArrayBuffer）",
        method: "getMessages → base64",
        match: spec => spec.binaryType === "arraybuffer" && spec.payload !== "text",
        why: "同步拿到字节",
    },
    {
        name: "Blob 异步回填",
        method: "getMessages → base64",
        match: spec => spec.payload === "blob",
        why: "默认 binaryType=blob 时异步补齐内容",
    },
    {
        name: "分片消息重组",
        method: "getMessages",
        match: spec => spec.server === "echoFragment",
        why: "3 帧重组为 1 条",
    },
    {
        name: "连发不丢消息",
        method: "getMessages",
        match: spec => spec.server === "burst" || spec.volume > 1,
        why: "同步连发 / 服务端连发",
    },
    {
        name: "关闭码与 reason",
        method: "getConnections → closeCode / closeReason",
        match: spec => spec.server === "closeAfterReply",
        why: "非标准关闭码 4001",
    },
    {
        name: "异常断开（1006）",
        method: "getConnections → closeCode",
        match: spec => spec.server === "abortAfterReply",
        why: "TCP 强断，无 close 帧",
    },
    {
        name: "握手拒绝",
        method: "getConnections",
        match: spec => spec.server === "rejectHandshake",
        why: "403 拒绝，只有 error+close",
    },
    {
        name: "ping 不影响录制",
        method: "getMessages",
        match: spec => spec.server === "ping",
        why: "控制帧不产生 message",
    },
    {
        name: "双连接隔离",
        method: "getConnections / getMessages",
        match: spec => spec.shape === "two",
        why: "消息不串连接",
    },
    {
        name: "重连",
        method: "getConnections",
        match: spec => spec.shape === "reconnect",
        why: "旧连接关闭、新连接可见",
    },
    {
        name: "WebSocketStream",
        method: "getConnections / send / receive",
        match: spec => spec.receive === "stream",
        why: "实验性流式 API 的独立 hook",
    },
    {
        name: "非标准连接来源",
        method: "getConnections",
        match: spec => spec.receive === "matrix",
        why: "Worker / iframe / Proxy / 注入前已存在",
    },
    {
        name: "Agent 发包",
        method: "send(ref, data)",
        match: spec => spec.send === "agent",
        why: "由 Agent 主动往页面连接写入",
    },
    {
        name: "插件改写",
        method: "registerScript / onSend / onMessage",
        match: spec => spec.send === "agent",
        why: "改写被录制、原文保留、原始 send 只调一次",
    },
    {
        name: "导出",
        method: "exportData",
        match: spec => spec.receive === "agent",
        why: "五种格式都能产出非空字节，pcap 带魔数",
    },
    {
        name: "加密分析",
        method: "getCryptoReport / decryptMessage",
        match: spec => spec.receive === "agent",
        why: "能发现页面原语、分类密文、借页面 decrypt 解出明文",
    },
];

function argValue(flag, fallback = null) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function main() {
    const reportPath = path.resolve(ROOT, argValue("--report", "reports/verify-report.json"));
    if (!fs.existsSync(reportPath)) {
        console.error(`找不到验收报告：${reportPath}\n请先运行 node tools/verify.mjs`);
        process.exit(2);
    }
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    const cases = report.cases ?? [];
    const specOf = item => item.spec || {};

    const rows = CAPABILITIES.map(capability => {
        const covered = cases.filter(item => capability.match(specOf(item)));
        const failed = covered.filter(item => !item.ok);
        return {
            name: capability.name,
            method: capability.method,
            why: capability.why,
            covered: covered.length,
            passed: covered.length - failed.length,
            failed: failed.length,
            failedCases: failed.map(item => item.id),
        };
    });

    const coveredCount = rows.filter(row => row.covered > 0).length;
    const trusted = rows.filter(row => row.covered > 0 && row.failed === 0).length;
    const lines = [
        "# 能力矩阵",
        "",
        `- 验收报告：\`${path.relative(ROOT, reportPath)}\``,
        `- 报告档位：${report.tier ?? "-"}，case 总数：${report.total ?? cases.length}`,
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
        lines.push("", "## 尚未被靶场覆盖的能力", "");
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
