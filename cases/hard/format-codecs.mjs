/**
 * 硬案例：二进制编码器 / 压缩展开 / 协议结构推断
 *
 * 为什么不能用生成器表达：
 * 生成器的维度是「页面怎么收发」，而这三项能力是 **hook 在收到字节之后
 * 怎么解释它**。它们没有对应的页面动作维度，却正是 Agent 读懂二进制协议的关键：
 *
 * 1. 二进制 msgpack 帧 → `format: msgpack-map`，text 是可读结构（不是 hex）
 * 2. 二进制 protobuf 帧（无 schema）→ `format: protobuf`，列出字段号与类型
 * 3. gzip 报文 → `likely: compressed`；`expandMessage(id)` 原地替换成明文、条数不变
 * 4. 协议结构推断 → `getProtocolOverview()` 按结构签名聚类，样本 id 可直接用
 *
 * 做法与 `agent-actions` 一致：全部走 `$ws` 公开接口，结果写进探针，
 * 断言只读 Agent 真的拿到了什么。
 *
 * 属于：cases/hard（硬案例）
 */

function desc(description, ok, detail) {
    return {description, ok: ok === true, detail: ok === true ? undefined : String(detail ?? "")};
}

/** 十六进制 → Uint8Array（页面里没有 Buffer，统一用它构造测试帧） */
const PAGE_HELPERS = `
function hexBytes(hex) {
    const clean = hex.replace(/\\s+/g, "");
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
    return out;
}
async function gzipBytes(text) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
`;

export default {
    id: "hard-format-codecs",
    title: "二进制编码器 / 压缩展开 / 协议结构推断",
    summary: "hook 收到字节后怎么解释：msgpack、protobuf、gzip、协议聚类",
    why: "这几项能力没有页面维度可生成，但决定 Agent 能否读懂二进制协议",
    hard: true,
    smoke: false,
    tier: "standard",
    waitMs: 8000,
    settleMs: 1500,
    spec: {
        receive: "agent",
        send: "agent",
        payload: "binary",
        binaryType: "arraybuffer",
        server: "echo",
        shape: "single",
        protocol: "none",
        volume: 1,
        // 能力矩阵按这个标记归类；新增同类硬案例时沿用同一个值
        feature: "format-codecs",
    },
    script: {onMessage: [{type: "echo"}]},
    pageCode: `
(function () {
    "use strict";
    ${PAGE_HELPERS}
    const socket = new WebSocket(GOAT.url("main"));
    GOAT.track(socket, "main");
    socket.onopen = () => { run(); };

    /** 往页面自己的 socket 投递一条二进制 receive —— 与真实服务端下发同一条路径 */
    function deliver(data) {
        socket.dispatchEvent(new MessageEvent("message", {data}));
    }

    async function run() {
        const result = {};
        const api = window.$ws || window.__wsHookAPI;
        if (!api) {
            GOAT.mark("agent", {error: "no $ws"});
            return;
        }
        // 等连接登记
        for (let i = 0; i < 60 && !api.getConnections().some(c => String(c.url).includes("tag=main")); i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }

        // ① msgpack：{a: 1, b: "hii"}
        deliver(hexBytes("82 a1 61 01 a1 62 a3 68 69 69"));
        await new Promise(resolve => setTimeout(resolve, 200));
        const msgpack = api.getMessages({format: "msgpack-map"}).slice(-1)[0] || null;
        result.msgpack = msgpack ? {
            format: msgpack.format,
            text: msgpack.text,
            textIsHexPreview: /^(\\d\\d )+/.test(String(msgpack.text)),
        } : null;

        // ② protobuf：field1 string "hello"，field2 varint 300
        deliver(hexBytes("0a 05 68 65 6c 6c 6f 10 ac 02"));
        await new Promise(resolve => setTimeout(resolve, 200));
        const protobuf = api.getMessages({format: "protobuf"}).slice(-1)[0] || null;
        result.protobuf = protobuf ? {format: protobuf.format, text: protobuf.text} : null;

        // ③ 普通文本 JSON 仍然归 json 编码器，不被二进制编码器抢走
        deliver('{"type":"join","room":7}');
        await new Promise(resolve => setTimeout(resolve, 200));
        const json = api.getMessages({format: "json"}).slice(-1)[0] || null;
        result.json = json ? {format: json.format} : null;

        // ④ gzip：先分类为 compressed，expand 后原地变明文
        const gz = await gzipBytes('{"type":"compressed","n":7}');
        deliver(gz);
        await new Promise(resolve => setTimeout(resolve, 200));
        const compressed = api.getMessages({likely: "compressed"}).slice(-1)[0] || null;
        result.compressed = compressed ? {messageId: compressed.messageId, likely: compressed.likely, size: compressed.size} : null;
        if (compressed) {
            const before = api.getMessages().length;
            result.expand = await api.expandMessage(compressed.messageId);
            const after = api.getMessages().length;
            const expanded = api.getMessage(compressed.messageId);
            result.expandAfter = {
                sameCount: before === after,
                decompressed: Boolean(expanded && expanded.decompressed),
                textHasPlain: Boolean(expanded && String(expanded.text).includes('"n": 7')),
                text: expanded ? String(expanded.text).slice(0, 120) : "",
                likely: expanded ? expanded.likely : null,
            };
        }

        // ⑤ 协议结构推断：上面各类报文应被聚成多类，且样本 id 可用
        const overview = api.getProtocolOverview({limit: 50});
        result.protocol = {
            clusterCount: Array.isArray(overview.clusters) ? overview.clusters.length : 0,
            signatures: (overview.clusters || []).map(cluster => cluster.signature).slice(0, 8),
            hasSampleIds: (overview.clusters || []).every(cluster => Array.isArray(cluster.sampleMessageIds) && cluster.sampleMessageIds.length >= 1),
            summaryLines: (overview.summary || []).length,
            summary: (overview.summary || []).slice(0, 4),
            formats: overview.formats || {},
        };

        // ⑥ 协议推断与加密报告里的同一份数据一致
        const report = api.getCryptoReport({limit: 50});
        result.sameProtocolInReport = Boolean(report && report.protocol
            && report.protocol.clusters.length === result.protocol.clusterCount);

        GOAT.mark("agent", result);
    }
})();
`,
    check({probe}) {
        const checks = [];
        const result = (probe && probe.marks && probe.marks.agent) || {};
        if (result.error) {
            checks.push(desc("Agent 动作脚本执行完成", false, String(result.error)));
            return checks;
        }

        checks.push(desc("二进制 msgpack 被编码器认领（不是 hex 预览）",
            Boolean(result.msgpack && result.msgpack.format === "msgpack-map" && !result.msgpack.textIsHexPreview),
            JSON.stringify(result.msgpack)));
        checks.push(desc("msgpack 还原出可读结构（含字段 b 的值）",
            Boolean(result.msgpack && String(result.msgpack.text).includes('"hii"')),
            JSON.stringify(result.msgpack && result.msgpack.text)));
        checks.push(desc("无 schema 的 protobuf 被列出字段号与值",
            Boolean(result.protobuf && result.protobuf.format === "protobuf"
                && String(result.protobuf.text).includes('#1 "hello"')
                && String(result.protobuf.text).includes("#2 300")),
            JSON.stringify(result.protobuf && String(result.protobuf.text).slice(0, 160))));
        checks.push(desc("文本 JSON 仍归 json 编码器（不被二进制编码器抢走）",
            Boolean(result.json && result.json.format === "json"),
            JSON.stringify(result.json)));

        checks.push(desc("gzip 帧被分类为 compressed",
            Boolean(result.compressed && result.compressed.likely === "compressed"),
            JSON.stringify(result.compressed)));
        checks.push(desc("expand 成功并报告内层格式",
            Boolean(result.expand && result.expand.ok === true && result.expand.inner === "json"),
            JSON.stringify(result.expand)));
        checks.push(desc("expand 原地替换明文且不新增消息",
            Boolean(result.expandAfter && result.expandAfter.sameCount === true
                && result.expandAfter.decompressed === true
                && result.expandAfter.textHasPlain === true),
            JSON.stringify(result.expandAfter)));
        checks.push(desc("expand 后分类变为内层类型",
            Boolean(result.expandAfter && result.expandAfter.likely === "json"),
            String(result.expandAfter && result.expandAfter.likely)));

        checks.push(desc("协议推断聚出多个结构类别",
            Number(result.protocol && result.protocol.clusterCount) >= 3,
            JSON.stringify(result.protocol && result.protocol.signatures)));
        checks.push(desc("每个类别都带可用样本 id",
            Boolean(result.protocol && result.protocol.hasSampleIds),
            JSON.stringify(result.protocol && result.protocol.signatures)));
        checks.push(desc("协议推断给出可执行摘要",
            Number(result.protocol && result.protocol.summaryLines) >= 1,
            JSON.stringify(result.protocol && result.protocol.summary)));
        checks.push(desc("加密报告里的 protocol 与 getProtocolOverview 一致",
            result.sameProtocolInReport === true,
            String(result.sameProtocolInReport)));
        return checks;
    },
};
