/**
 * 硬案例：WebSocketStream（实验性流式 API）
 *
 * 为什么不能用生成器表达：
 * 生成器的所有 case 都建立在 `WebSocket` 的「事件 + send()」模型上。
 * WebSocketStream 完全没有这些，数据在 `opened` 的两条流上，
 * 关闭结果在 `closed` 上。它走的是 capture 层另一套 hook（stream-hook），
 * 断言的形态也不同（读 chunk 而不是 event.data）。
 *
 * 页面侧：runner 执行完后，这里自己构造 WebSocketStream 并读写一块数据。
 *
 * 属于：cases/hard（硬案例）
 */

const streamCode = `
(async function () {
    try {
        // 页面用流式 API 收发：hook 必须在 opened 之前就拦到实例
        const stream = new WebSocketStream(GOAT.url("stream"));
        const beforeOpenInSnapshot = location.href.indexOf("/case/") >= 0;
        GOAT.trackStream(stream);
        const opened = await stream.opened;
        const writer = opened.writable.getWriter();
        await writer.write("stream-goat-probe");
        writer.releaseLock();
        const reader = opened.readable.getReader();
        const chunk = await reader.read();
        reader.releaseLock();
        GOAT.mark("streamPageSaw", String(chunk.value));
        // 关闭并观察 closed 的结果
        stream.close({code: 4002, reason: "goat-stream-close"});
        const closed = await stream.closed;
        GOAT.mark("streamClosed", closed);
    } catch (error) {
        GOAT.attempt("stream", false, String(error && error.stack || error));
    } finally {
        GOAT.mark("streamDone", true);
    }
})();
`;

/** 页面侧登记流式连接：探针只读，不干预 */
const trackStreamCode = `
GOAT.trackStream = function (stream) {
    const info = {url: "", opened: null, closed: null, chunks: []};
    try { info.url = String(stream.url || ""); } catch (e) { /* ignore */ }
    GOAT.state.streams = GOAT.state.streams || [];
    GOAT.state.streams.push(info);
    return info;
};
`;

export default {
    id: "hard-websocket-stream",
    title: "WebSocketStream 流式收发与关闭",
    summary: "实验性 API：opened / closed 是原型 getter，数据在 readable / writable 上",
    why: "WebSocketStream 没有 send/onmessage，走的是另一套 stream hook 与录制适配",
    hard: true,
    smoke: false,
    tier: "standard",
    waitMs: 4000,
    settleMs: 600,
    spec: {
        receive: "stream",
        send: "stream",
        payload: "text",
        binaryType: "blob",
        server: "echo",
        shape: "single",
        protocol: "none",
        volume: 1,
    },
    script: {onMessage: [{type: "echo"}]},
    pageCode: trackStreamCode + "\n" + streamCode,
    check({agent, probe, serverEvents, caseDef}) {
        const checks = [];
        const pageOpen = agent.connections.filter(item => String(item.url).includes("tag=stream"));
        checks.push(desc(
            "WebSocketStream 构造后即进入快照（connecting）",
            pageOpen.length >= 1,
            `connections=${agent.connections.map(item => item.url).join(",")}`,
        ));
        const streams = (probe && probe.streams) || [];
        checks.push(desc(
            "页面探针登记了流式连接",
            streams.length >= 1,
            JSON.stringify(streams),
        ));
        const pageSaw = probe && probe.marks && probe.marks.streamPageSaw;
        checks.push(desc(
            "页面读到的 chunk 与写入一致（原生行为未被 hook 破坏）",
            pageSaw === "stream-goat-probe",
            `页面读到：${JSON.stringify(pageSaw)}`,
        ));
        const sends = agent.messages.filter(item => item.direction === "send" && String(item.connectionId) === String(pageOpen[0] && pageOpen[0].connectionId));
        const receives = agent.messages.filter(item => item.direction === "receive" && String(item.connectionId) === String(pageOpen[0] && pageOpen[0].connectionId));
        checks.push(desc(
            "流式写入被录成 send",
            sends.length >= 1,
            `send=${sends.length}`,
        ));
        checks.push(desc(
            "流式回包被录成 receive",
            receives.length >= 1,
            `receive=${receives.length}；服务端事件=${serverEvents.map(event => event.kind).join("/")}`,
        ));
        const snapshot = pageOpen[0];
        const closedInfo = probe && probe.marks && probe.marks.streamClosed;
        // 服务端在收到数据后可能先回包再关闭：如果服务端关闭先到，
        // 页面拿到的 closed 就是服务端的码。这里只要求 closed 解析出
        // 一个有效对象（说明 hook 没有破坏 closed 的原生 Promise）。
        checks.push(desc(
            "closed 解析出有效的关闭信息",
            Boolean(closedInfo && (typeof closedInfo.closeCode === "number" || typeof closedInfo.code === "number" || closedInfo.reason)),
            JSON.stringify(closedInfo),
        ));
        checks.push(desc(
            "流式连接关闭后快照 readyState=3",
            Boolean(snapshot && snapshot.readyState === 3),
            snapshot ? `readyState=${snapshot.readyState}` : "无快照",
        ));
        return checks;
    },
};

/** 统一构造检查项，避免每个硬案例重复写 shape */
function desc(description, ok, detail) {
    return {description, ok: ok === true, detail: ok === true ? undefined : String(detail ?? "")};
}
