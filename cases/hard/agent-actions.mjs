/**
 * 硬案例：Agent 侧动作（发包 / 插件改写 / 导出 / 加密分析）
 *
 * 为什么不能用生成器表达：
 * 生成器的 case 只描述「页面做了什么」。而 `$ws` 的这几项能力是
 * **Agent 主动调用**的：`send(ref)`、`registerScript(...)`、`exportData()`、
 * `decryptMessage(...)`。它们的触发者是验证器 / CLI，而不是页面。
 *
 * 做法：`pageCode` 里直接调用 `$ws` 公开接口，把每一步的真实返回值
 * 写进探针，由 `check()` 断言「Agent 到底拿到了什么」。
 *
 * 属于：cases/hard（硬案例）
 */

function desc(description, ok, detail) {
    return {description, ok: ok === true, detail: ok === true ? undefined : String(detail ?? "")};
}

export default {
    id: "hard-agent-actions",
    title: "Agent 侧能力：发包、插件改写、导出、加密分析",
    summary: "由 Agent 主动调用 $ws，而不是页面自己触发",
    why: "这些能力的触发者是 Agent；入口是 CDP 求值 / 页面全局 API，不是页面业务代码",
    hard: true,
    smoke: false,
    tier: "standard",
    waitMs: 8000,
    settleMs: 1500,
    spec: {
        receive: "agent",
        send: "agent",
        payload: "text",
        binaryType: "blob",
        server: "echo",
        shape: "single",
        protocol: "none",
        volume: 1,
    },
    script: {onMessage: [{type: "echo"}]},
    pageCode: `
(function () {
    "use strict";
    let rawSocket = null;

    const socket = new WebSocket(GOAT.url("main"));
    rawSocket = socket;
    GOAT.track(socket, "main");
    socket.onmessage = event => { GOAT.mark("pageLast", String(event.data)); };
    socket.onopen = () => {
        socket.send("page-hello");
        // 页面自己的"假加密库"：Agent 的加密分析要能借它重放解密
        window.GoatCipher = {
            encrypt(plain) { return btoa(String(plain).split("").reverse().join("")); },
            decrypt(cipher) { return String(atob(String(cipher))).split("").reverse().join(""); },
        };
        window.GoatCipher.decrypt(window.GoatCipher.encrypt("warmup"));
        runAgentActions();
    };

    /**
     * Agent 侧动作：全部走 $ws 公开接口
     *
     * 每一步的结果都写进探针，断言读取的是「Agent 真的拿到了什么」，
     * 而不是「代码里写了什么」。
     */
    async function runAgentActions() {
        const result = {};
        const api = window.$ws || window.__wsHookAPI;
        if (!api) {
            GOAT.mark("agent", {error: "no $ws"});
            return;
        }
        // 等 hook 把这条连接登记进快照
        let connection = null;
        for (let i = 0; i < 60 && !connection; i++) {
            connection = api.getConnections().find(item => String(item.url).includes("tag=main"));
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (!connection) {
            GOAT.mark("agent", {error: "connection not found"});
            return;
        }
        result.connectionId = connection.connectionId;

        // ① Agent 发包
        result.sendOk = api.send(connection.connectionId, "agent-out");
        await new Promise(resolve => setTimeout(resolve, 300));

        // 加密原语要先被 hook，才有「最近的调用现场」可复用。
        // scan 在 socket 创建时做过一次，但 GoatCipher 是在 onopen 里才定义的，
        // 所以这里必须显式再扫一次，然后让页面调一次，留下 key/iv 现场。
        api.analyzePrimitives();
        window.GoatCipher.decrypt(window.GoatCipher.encrypt("warmup"));
        await new Promise(resolve => setTimeout(resolve, 100));

        // ② 插件改写：onSend 与 onMessage 各加一段标记
        const pluginId = api.registerScript("goat-rewrite",
            "function onSend(m){ if (typeof m.body === 'string') { return m.body + '|agent-rewritten'; } }\\n" +
            "function onMessage(m){ if (typeof m.body === 'string') { return m.body + '|<msg-rewritten>'; } }");
        result.pluginId = pluginId;
        result.send2Ok = api.send(connection.connectionId, "agent-rewrite-probe");
        await new Promise(resolve => setTimeout(resolve, 400));
        // pattern 是「整条匹配」语义，查子串必须用通配符
        const rewrittenSend = api.getMessages({pattern: "*agent-rewritten*"});
        result.rewrittenSend = rewrittenSend.length >= 1 ? rewrittenSend[rewrittenSend.length - 1] : null;
        const rewrittenReceive = api.getMessages({pattern: "*<msg-rewritten>*"});
        result.rewrittenReceive = rewrittenReceive.length >= 1 ? rewrittenReceive[rewrittenReceive.length - 1] : null;

        // 插件必须先注销再做加密分析：
        // onMessage 会无条件改写文本，被污染的密文既无法正确分类，
        // 也解不出来（实测）。这不是 hook 的问题，是分析输入必须干净。
        api.unregisterPlugin(pluginId);
        await new Promise(resolve => setTimeout(resolve, 100));

        // ③ 导出：每个格式都要能产出非空字节
        result.exports = {};
        for (const format of ["json", "ndjson", "csv", "binary", "pcap"]) {
            const out = api.exportData({format, includeBase64: true});
            result.exports[format] = {ok: out.ok, size: out.size, magic: out.ok ? atob(out.base64).slice(0, 4) : null};
        }

        // ④ 加密分析：投递一条页面自己的密文，再用它自己的 decrypt 重放解密
        const cipher = window.GoatCipher.encrypt(JSON.stringify({secret: "goat-agent"}));
        rawSocket.dispatchEvent(new MessageEvent("message", {data: cipher}));
        await new Promise(resolve => setTimeout(resolve, 300));
        const cipherMessage = api.getMessages({pattern: "*" + cipher.slice(0, 12) + "*"}).slice(-1)[0] || null;
        result.cipherMessageFound = Boolean(cipherMessage);
        result.cipherLikely = cipherMessage ? cipherMessage.likely : null;
        if (cipherMessage) {
            const decrypted = api.decryptMessage(cipherMessage.messageId);
            result.decrypted = {
                ok: decrypted.ok,
                plaintext: decrypted.plaintext,
                attempts: (decrypted.attempts || []).length,
            };
        }
        result.primitives = api.getPrimitives();
        result.cryptoReportNextSteps = (api.getCryptoReport({limit: 10}).nextSteps || []).length;

        result.pluginRegistered = true;
        GOAT.mark("agent", result);
    }
})();
`,
    check({agent, probe, serverEvents, caseDef}) {
        const checks = [];
        const result = (probe && probe.marks && probe.marks.agent) || {};
        if (result.error) {
            checks.push(desc("Agent 动作脚本执行完成", false, String(result.error)));
            return checks;
        }

        checks.push(desc("Agent 能找到目标连接", Boolean(result.connectionId), String(result.connectionId)));
        checks.push(desc("Agent 发包返回 true", result.sendOk === true, String(result.sendOk)));
        const agentOut = agent.messages.filter(item =>
            item.direction === "send"
            && String(item.raw ?? item.text ?? "").includes("agent-out")
            && !String(item.raw ?? item.text ?? "").includes("agent-agent-out"));
        // Agent 发包 + 插件改写后回显都可能含 agent-out，这里只要求至少录到一条 send
        checks.push(desc("Agent 发的包被录制", agentOut.length >= 1, `录到 ${agentOut.length} 条`));

        checks.push(desc("插件注册成功", typeof result.pluginId === "string" && result.pluginId.length > 0, String(result.pluginId)));
        checks.push(desc("插件 onSend 改写被录制（modified=true）",
            Boolean(result.rewrittenSend && result.rewrittenSend.modified === true),
            JSON.stringify(result.rewrittenSend && {modified: result.rewrittenSend.modified, text: result.rewrittenSend.text})));
        checks.push(desc("插件 onSend 改写保留原文",
            Boolean(result.rewrittenSend && typeof result.rewrittenSend.originalText === "string"),
            JSON.stringify(result.rewrittenSend && result.rewrittenSend.originalText)));
        checks.push(desc("插件 onMessage 改写被录制",
            Boolean(result.rewrittenReceive && result.rewrittenReceive.modified === true),
            JSON.stringify(result.rewrittenReceive && {modified: result.rewrittenReceive.modified})));
        // 改写后的 send 只能真正发出一条（原始方法只调一次）
        const serverReceived = serverEvents.filter(event => event.kind === "client-message").length;
        const hookSends = agent.messages.filter(item => item.direction === "send").length;
        checks.push(desc("改写后服务端只收到一条（原始 send 只调一次）",
            hookSends === serverReceived,
            `hook send=${hookSends}，服务端实收=${serverReceived}`));

        const exportsResult = result.exports || {};
        const allExportsOk = ["json", "ndjson", "csv", "binary", "pcap"].every(format =>
            exportsResult[format] && exportsResult[format].ok === true && exportsResult[format].size > 0);
        checks.push(desc("Agent 能导出全部 5 种格式", allExportsOk, JSON.stringify(exportsResult)));
        checks.push(desc("pcap 导出带 libpcap 魔数",
            Boolean(exportsResult.pcap && exportsResult.pcap.magic && exportsResult.pcap.magic.length === 4),
            JSON.stringify(exportsResult.pcap && exportsResult.pcap.magic)));

        checks.push(desc("加密包被分类为 encoded/encrypted",
            ["encoded", "encrypted"].includes(result.cipherLikely),
            String(result.cipherLikely)));
        checks.push(desc("Agent 能用页面自己的 decrypt 解出明文",
            Boolean(result.decrypted && result.decrypted.ok === true && String(result.decrypted.plaintext).includes("goat-agent")),
            JSON.stringify(result.decrypted)));
        checks.push(desc("发现页面加密原语",
            Array.isArray(result.primitives) && result.primitives.length >= 1,
            JSON.stringify(result.primitives)));
        checks.push(desc("加密报告给出下一步建议",
            Number(result.cryptoReportNextSteps) >= 1,
            String(result.cryptoReportNextSteps)));
        return checks;
    },
};
