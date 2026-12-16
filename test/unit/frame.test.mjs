/**
 * 帧编解码与连接的单元测试 —— 不需要浏览器
 *
 * 为什么必须先测靶场自己：
 * 靶场是「验收方」。如果它的帧解析、剧本执行、断言逻辑本身错了，
 * 失败会指向 hook，白白浪费排查时间。这里用真实字节验证 RFC 6455 的语义。
 *
 * 属于：test（靶场自测）
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
    OPCODE,
    FrameParser,
    computeAccept,
    encodeFrame,
    parseOneFrame,
} from "../../server/frame.mjs";

/** 构造一个客户端帧（必须掩码） */
function clientFrame(opcode, payload, {fin = true, mask = Uint8Array.of(1, 2, 3, 4)} = {}) {
    const bytes = Buffer.from(payload);
    const header = [(fin ? 0x80 : 0) | opcode];
    if (bytes.length < 126) {
        header.push(0x80 | bytes.length);
    } else {
        header.push(0x80 | 126, bytes.length >> 8, bytes.length & 0xff);
    }
    const masked = Buffer.from(bytes);
    for (let i = 0; i < masked.length; i++) {
        masked[i] ^= mask[i % 4];
    }
    return Buffer.concat([Buffer.from(header), Buffer.from(mask), masked]);
}

test("服务端帧：长度编码覆盖 125 / 126 / 65535 / 65536 边界", () => {
    const cases = [0, 1, 125, 126, 65535, 65536];
    for (const size of cases) {
        const payload = Buffer.alloc(size, 0x41);
        const frame = encodeFrame(OPCODE.TEXT, payload);
        const parsed = parseOneFrame(frame);
        assert.ok(parsed, `长度 ${size} 应能解析`);
        assert.equal(parsed.frame.payload.length, size, `长度 ${size} 编码后应能还原`);
        assert.equal(parsed.consumed, frame.length);
    }
});

test("客户端掩码帧能被正确解掩码", () => {
    const frame = clientFrame(OPCODE.TEXT, "hello-goat");
    const parsed = parseOneFrame(frame);
    assert.ok(parsed);
    assert.equal(parsed.frame.payload.toString("utf8"), "hello-goat");
    assert.equal(parsed.frame.fin, true);
});

test("增量解析：一个帧被拆成两段到达", () => {
    const frame = clientFrame(OPCODE.TEXT, "split-across-tcp");
    const parser = new FrameParser();
    assert.equal(parser.feed(frame.subarray(0, 3)).length, 0, "只到一半时不应产出帧");
    const frames = parser.feed(frame.subarray(3));
    assert.equal(frames.length, 1);
    assert.equal(parser.assemble(frames[0]).data.toString("utf8"), "split-across-tcp");
});

test("分片消息：3 个 continuation 帧被组装成 1 条消息", () => {
    const parser = new FrameParser();
    const parts = ["goat-", "frag-", "probe"];
    const frames = [
        {...parseOneFrame(clientFrame(OPCODE.TEXT, parts[0], {fin: false})).frame},
        ...parts.slice(1).map((text, index) => {
            const opcode = OPCODE.CONTINUATION;
            const fin = index === parts.length - 2;
            return {...parseOneFrame(clientFrame(opcode, text, {fin})).frame};
        }),
    ];
    const assembled = frames.map(frame => parser.assemble(frame)).filter(Boolean);
    assert.equal(assembled.length, 1, "三个分片只能产出一条消息");
    assert.equal(assembled[0].data.toString("utf8"), parts.join(""));
});

test("控制帧可以插在分片中间", () => {
    const parser = new FrameParser();
    const first = parseOneFrame(clientFrame(OPCODE.TEXT, "a", {fin: false})).frame;
    assert.equal(parser.assemble(first), null, "首片不完整时返回 null");
    const ping = parseOneFrame(clientFrame(OPCODE.PING, "ping")).frame;
    const pingMessage = parser.assemble(ping);
    assert.equal(pingMessage.type, "ping", "控制帧必须立即返回，不受分片状态影响");
    const second = parseOneFrame(clientFrame(OPCODE.CONTINUATION, "b", {fin: true})).frame;
    const message = parser.assemble(second);
    assert.equal(message.data.toString("utf8"), "ab");
});

test("close 帧解析出 code 与 reason", () => {
    const payload = Buffer.alloc(2 + 11);
    payload.writeUInt16BE(4001, 0);
    Buffer.from("goat-reason").copy(payload, 2);
    const frame = parseOneFrame(clientFrame(OPCODE.CLOSE, payload)).frame;
    const parser = new FrameParser();
    const message = parser.assemble(frame);
    assert.equal(message.type, "close");
    assert.equal(message.code, 4001);
    assert.equal(message.reason, "goat-reason");
});

test("Sec-WebSocket-Accept 符合 RFC 示例", () => {
    // RFC 6455 1.3 的示例：key 与期望 accept
    assert.equal(computeAccept("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});
