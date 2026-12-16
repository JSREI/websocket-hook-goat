/**
 * WebSocket 帧编解码 —— RFC 6455 第 5 章的最小实现
 *
 * 为什么自己写而不是用 `ws`：
 * 这个靶场要精确制造真实逆向里最难处理的边界——分片帧、ping/pong、
 * 自定义关闭码、TCP 强断（浏览器报 1006）。`ws` 把这些细节封装掉了，
 * 想验证 hook 在「一帧还没收全」「服务端突然拔线」时的表现就做不到。
 *
 * 职责边界：
 * - 只做字节层面的编解码与分片组装
 * - 不做握手、不做连接行为（在 ws.mjs）
 * - 不校验 UTF-8 合法性（浏览器侧自己会校验）
 *
 * 属于：server（靶场服务端，不属于 websocket-hook 的六层）
 */

import { createHash } from "node:crypto";

export const OPCODE = {
    CONTINUATION: 0x0,
    TEXT: 0x1,
    BINARY: 0x2,
    CLOSE: 0x8,
    PING: 0x9,
    PONG: 0xa,
};

/** 协议要求的握手 GUID，用于计算 Sec-WebSocket-Accept */
export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * 编码一个服务端 → 客户端的帧（服务端帧不掩码）
 *
 * @param {number} opcode
 * @param {Uint8Array|Buffer} payload
 * @param {{fin?: boolean}} options
 */
export function encodeFrame(opcode, payload, options = {}) {
    const fin = options.fin !== false;
    const bytes = Buffer.from(payload);
    const headerParts = [];
    headerParts.push((fin ? 0x80 : 0x00) | (opcode & 0x0f));

    if (bytes.length < 126) {
        headerParts.push(bytes.length);
    } else if (bytes.length < 65536) {
        headerParts.push(126, bytes.length >> 8, bytes.length & 0xff);
    } else {
        headerParts.push(127);
        // 64 位长度：高位用两个 32 位字写，避免 Number 精度问题
        const hi = Math.floor(bytes.length / 2 ** 32);
        const lo = bytes.length % 2 ** 32;
        headerParts.push(
            (hi >> 24) & 0xff, (hi >> 16) & 0xff, (hi >> 8) & 0xff, hi & 0xff,
            (lo >> 24) & 0xff, (lo >> 16) & 0xff, (lo >> 8) & 0xff, lo & 0xff,
        );
    }
    return Buffer.concat([Buffer.from(headerParts), bytes]);
}

/**
 * 增量解析器 —— TCP 分块到达时也能正确切帧
 *
 * 一条消息可能跨多个 TCP 包，也可能跨多个 WebSocket 帧（分片）。
 * 这里只负责「切出完整帧」，跨帧拼接由 `MessageAssembler` 负责。
 */
export class FrameParser {
    constructor() {
        /** 未消费完的字节 */
        this.buffer = Buffer.alloc(0);
        /** 当前分片消息的拼装状态 */
        this.fragments = null;
        this.closed = false;
    }

    /**
     * 喂入一段字节，返回本次能切出的完整帧
     *
     * @param {Buffer} chunk
     * @returns {{fin: boolean, opcode: number, payload: Buffer}[]}
     */
    feed(chunk) {
        this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
        const frames = [];
        while (true) {
            const parsed = parseOneFrame(this.buffer);
            if (!parsed) {
                break;
            }
            this.buffer = this.buffer.subarray(parsed.consumed);
            frames.push(parsed.frame);
        }
        return frames;
    }

    /**
     * 把帧组装成完整消息
     *
     * 控制帧（close/ping/pong）可以插在分片中间，不能受分片状态影响。
     *
     * @param {{fin: boolean, opcode: number, payload: Buffer}} frame
     * @returns {{type: 'text'|'binary'|'close'|'ping'|'pong', data?: Buffer, code?: number, reason?: string} | null}
     */
    assemble(frame) {
        const {fin, opcode, payload} = frame;
        if (opcode === OPCODE.PING) {
            return {type: "ping", data: payload};
        }
        if (opcode === OPCODE.PONG) {
            return {type: "pong", data: payload};
        }
        if (opcode === OPCODE.CLOSE) {
            const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
            return {type: "close", code, reason};
        }

        if (opcode === OPCODE.CONTINUATION) {
            if (!this.fragments) {
                throw new Error("收到 continuation 帧但没有可续的分片消息");
            }
            this.fragments.chunks.push(payload);
            if (!fin) {
                return null;
            }
            const assembled = Buffer.concat(this.fragments.chunks);
            const type = this.fragments.type;
            this.fragments = null;
            return {type, data: assembled};
        }

        // 新消息起点
        if (this.fragments) {
            throw new Error("上一条分片消息尚未结束");
        }
        if (!fin) {
            this.fragments = {type: opcode === OPCODE.TEXT ? "text" : "binary", chunks: [payload]};
            return null;
        }
        // 单帧消息：控制帧不掩码校验，数据帧交给上层
        return {type: opcode === OPCODE.TEXT ? "text" : "binary", data: payload};
    }
}

/**
 * 尝试从缓冲区头部解析一帧
 *
 * @returns {{frame: {fin: boolean, opcode: number, payload: Buffer}, consumed: number} | null}
 */
export function parseOneFrame(buffer) {
    if (buffer.length < 2) {
        return null;
    }
    const first = buffer[0];
    const second = buffer[1];
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;

    if (length === 126) {
        if (buffer.length < offset + 2) {
            return null;
        }
        length = buffer.readUInt16BE(offset);
        offset += 2;
    } else if (length === 127) {
        if (buffer.length < offset + 8) {
            return null;
        }
        const hi = buffer.readUInt32BE(offset);
        const lo = buffer.readUInt32BE(offset + 4);
        // 超过 2^53 的帧在这个靶场里没有意义，也超出 Buffer 能力
        length = hi * 2 ** 32 + lo;
        offset += 8;
    }

    let maskKey = null;
    if (masked) {
        if (buffer.length < offset + 4) {
            return null;
        }
        maskKey = buffer.subarray(offset, offset + 4);
        offset += 4;
    }
    if (buffer.length < offset + length) {
        return null;
    }

    let payload = buffer.subarray(offset, offset + length);
    if (masked) {
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) {
            payload[i] ^= maskKey[i % 4];
        }
    }
    return {frame: {fin, opcode, payload}, consumed: offset + length};
}

/**
 * 计算 Sec-WebSocket-Accept
 *
 * @param {string} key
 * @returns {string}
 */
export function computeAccept(key) {
    return createHash("sha1").update(key + WS_GUID).digest("base64");
}
