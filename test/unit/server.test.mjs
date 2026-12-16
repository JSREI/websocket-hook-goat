/**
 * 服务端剧本与路由的单元测试 —— 不需要浏览器
 *
 * 覆盖两件事：
 * 1. 剧本里的动作（echo / close / abort / silent / 分片 / 拒握手）真的按声明执行
 * 2. `/case/<id>` 渲染出的页面带正确的 case 描述，且不会把 `</script>` 漏进 JSON
 *
 * 这两条如果错了，验证器的全部结论都会失真。
 *
 * 属于：test（靶场自测）
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Buffer } from "node:buffer";

import { Connection } from "../../server/connection.mjs";
import { chooseScript, renderCasePage } from "../../server/serve.mjs";
import { FrameParser, OPCODE, encodeFrame } from "../../server/frame.mjs";

/**
 * 用 EventEmitter 冒充 net.Socket
 *
 * Connection 只用到 `write / end / destroy / on`，用真实 socket 反而
 * 需要端口与异步握手。这里直接喂字节，断言它写出来的帧。
 */
function fakeSocket() {
    const writes = [];
    const socket = {
        writes,
        write(chunk) {
            writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            return true;
        },
        end() {
            socket.ended = true;
        },
        destroy() {
            socket.destroyed = true;
        },
        on() {
            // Connection 的事件订阅在这里无意义；测试直接调用 onData
        },
    };
    return socket;
}

/** 构造握手字节 */
function handshake(protocols = "") {
    return {
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-protocol": protocols,
    };
}

/** 把 Connection 写出的数据里最后一个信息帧解析出来 */
function lastFrames(socket, parser) {
    const raw = Buffer.concat(socket.writes);
    // 握手响应是 HTTP 文本，帧从 \r\n\r\n 之后开始
    const headerEnd = raw.indexOf("\r\n\r\n");
    const body = headerEnd >= 0 ? raw.subarray(headerEnd + 4) : raw;
    return parser.feed(body);
}

test("echo 剧本：回显客户端文本", () => {
    const socket = fakeSocket();
    const events = [];
    const connection = new Connection(socket, {
        script: {onMessage: [{type: "echo"}]},
        onEvent: event => events.push(event),
    });
    connection.upgrade(handshake());
    const parser = new FrameParser();
    // 喂一个掩码文本帧
    const frame = clientText("hello-goat");
    const frames = parser.feed(frame);
    connection.onData(frame);

    assert.ok(events.some(event => event.kind === "open"));
    assert.ok(events.some(event => event.kind === "client-message" && event.text === "hello-goat"));

    const out = lastFrames(socket, new FrameParser());
    assert.ok(out.length >= 1, "服务端应写出至少一个帧");
    assert.equal(out[out.length - 1].opcode, OPCODE.TEXT);
    assert.equal(out[out.length - 1].payload.toString("utf8"), "hello-goat");
    void frames;
});

test("silent 剧本：收到消息但完全不回包", () => {
    const socket = fakeSocket();
    const events = [];
    const connection = new Connection(socket, {script: {silent: true}, onEvent: event => events.push(event)});
    connection.upgrade(handshake());
    connection.onData(clientText("no-reply-pls"));

    const out = lastFrames(socket, new FrameParser());
    assert.equal(out.length, 0, "silent 时不应写出信息帧");
    assert.ok(events.some(event => event.kind === "client-message"));
});

test("close 剧本：发出带 code/reason 的 close 帧", () => {
    const socket = fakeSocket();
    const connection = new Connection(socket, {
        script: {onMessage: [{type: "close", code: 4001, reason: "goat-close"}]},
        onEvent: () => {},
    });
    connection.upgrade(handshake());
    connection.onData(clientText("trigger-close"));

    const out = lastFrames(socket, new FrameParser());
    const closeFrame = out.find(frame => frame.opcode === OPCODE.CLOSE);
    assert.ok(closeFrame, "应写出 close 帧");
    assert.equal(closeFrame.payload.readUInt16BE(0), 4001);
    assert.equal(closeFrame.payload.subarray(2).toString("utf8"), "goat-close");
});

test("abort 剧本：直接 destroy 而不是发 close 帧", () => {
    const socket = fakeSocket();
    const connection = new Connection(socket, {
        script: {onMessage: [{type: "abort"}]},
        onEvent: () => {},
    });
    connection.upgrade(handshake());
    connection.onData(clientText("trigger-abort"));
    assert.equal(socket.destroyed, true, "abort 必须 destroy TCP");
    const out = lastFrames(socket, new FrameParser());
    assert.equal(out.filter(frame => frame.opcode === OPCODE.CLOSE).length, 0, "abort 不应发 close 帧");
});

test("fragment 剧本：一条消息被拆成多帧发送", () => {
    const socket = fakeSocket();
    const connection = new Connection(socket, {
        script: {onMessage: [{type: "fragment", text: "goat-fragments", parts: 3}]},
        onEvent: () => {},
    });
    connection.upgrade(handshake());
    connection.onData(clientText("trigger-fragment"));

    const out = lastFrames(socket, new FrameParser());
    const dataFrames = out.filter(frame => frame.opcode === OPCODE.TEXT || frame.opcode === OPCODE.CONTINUATION);
    assert.equal(dataFrames.length, 3, "应拆成 3 帧");
    assert.equal(dataFrames.filter(frame => frame.fin).length, 1, "只有最后一帧 fin=true");
});

test("reject 剧本：握手返回 403，不升级", () => {
    const socket = fakeSocket();
    const events = [];
    const connection = new Connection(socket, {
        script: {reject: {status: 403, reason: "GoatForbidden"}},
        onEvent: event => events.push(event),
    });
    connection.upgrade(handshake());
    const response = Buffer.concat(socket.writes).toString("utf8");
    assert.ok(response.startsWith("HTTP/1.1 403"), response.slice(0, 40));
    assert.ok(events.some(event => event.kind === "reject"));
});

test("子协议协商：服务端选择与声明一致", () => {
    const socket = fakeSocket();
    const connection = new Connection(socket, {script: {}, onEvent: () => {}});
    connection.upgrade(handshake("chat,superchat"));
    const response = Buffer.concat(socket.writes).toString("utf8");
    assert.ok(response.includes("Sec-WebSocket-Protocol: chat"), response);
});

test("chooseScript：按 tag 取不同剧本，缺省回退到默认", () => {
    const caseDef = {
        script: {onMessage: [{type: "echo"}]},
        scripts: {second: {onMessage: [{type: "reply", text: "second"}]}},
    };
    assert.equal(chooseScript(caseDef, "second").onMessage[0].type, "reply");
    assert.equal(chooseScript(caseDef, "main").onMessage[0].type, "echo");
    assert.equal(chooseScript(undefined, "main").onMessage, undefined, "没有 case 时给空剧本");
});

test("renderCasePage：case 描述进页面，且 </script> 不会截断", () => {
    const caseDef = {
        spec: {receive: "onmessage"},
        expect: {page: {open: true}},
        title: "标题",
        summary: '含 </script> 的摘要',
    };
    const html = renderCasePage("demo-case", caseDef);
    assert.ok(html.includes("window.__GOAT_CASE = "), "case 描述必须写进页面");
    assert.ok(!html.includes("</script> 的摘要"), "用户文本必须转义，不能截断脚本");
    assert.ok(html.includes("\\u003c/script>"), "JSON 里的 < 应转义为 \\u003c");
    assert.ok(html.includes('src="/harness/runner.js"'), "页面必须加载通用运行器");
    assert.ok(html.includes("__GOAT_CASE_ID"), "页面必须先写 case id");
});

/** 构造一个掩码客户端文本帧 */
function clientText(text) {
    const bytes = Buffer.from(text, "utf8");
    const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const masked = Buffer.from(bytes);
    for (let i = 0; i < masked.length; i++) {
        masked[i] ^= mask[i % 4];
    }
    const header = [0x81, 0x80 | masked.length];
    return Buffer.concat([Buffer.from(header), mask, masked]);
}

/** 让编码器也参与，防止只用自写帧导致的循环验证 */
test("编码器与解析器对同一载荷互相可逆", () => {
    const payload = Buffer.from("round-trip-goat");
    const frame = encodeFrame(OPCODE.BINARY, payload);
    const parser = new FrameParser();
    const parsed = parser.feed(frame);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].payload.toString("utf8"), "round-trip-goat");
});
