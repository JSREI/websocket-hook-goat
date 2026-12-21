/**
 * 单条 WebSocket 连接 —— 握手、收发、行为剧本
 *
 * 每条连接有一个「剧本」（script），由 case 描述给出。剧本描述服务端
 * 在什么时点做什么：
 *   - `onOpen`:   握手完成后立刻执行的动作（下发消息 / 关闭 / 强断）
 *   - `onMessage`: 每收到客户端一条消息时执行的动作（echo / 延迟回包 / 不回）
 *   - `delays`:   把消息按延迟排队，模拟服务端处理耗时（制造乱序、竞态）
 *
 * 语义约定（决定靶场能否表达真实场景）：
 * - 动作是数据，不是函数。这样 case 描述可以被序列化、被 diff、被别的语言复刻。
 * - 关闭码、强断、分片都是显式动作。默认行为是「echo 原样回去」。
 * - 服务端永远不回包这件事（`silent: true`）也是动作：hook 必须能证明
 *   「页面没收到任何消息」时不会凭空造消息。
 *
 * 属于：server（靶场服务端）
 */
import { Buffer } from "node:buffer";

import { OPCODE, encodeFrame, computeAccept } from "./frame.mjs";
import { FrameParser } from "./frame.mjs";

/**
 * 动作解释器 —— 把声明式动作翻译成字节
 *
 * 动作类型：
 * - `echo`       把收到的文本/二进制原样回给客户端
 * - `reply`      回一条固定内容（`text` / `binaryBase64`），可指定延迟
 * - `replyNonce` 回一条带「本轮序号」的文本，用于验证连发不串位
 * - `close`      干净关闭：发 close 帧并在确认后断开
 * - `abort`      强断：直接销毁 TCP（浏览器侧报 1006）
 * - `ping`       发一个 ping 帧（页面不会触发 message，但可能触发底层行为）
 * - `fragment`   把一条消息拆成多帧发送（验证分片重组）
 * - `noop`       什么都不做
 *
 * 时间单位都是毫秒；`delay` 表示「从这里起 T 毫秒后」。
 */
export class Connection {
    /**
     * @param {import('node:net').Socket} socket
     * @param {object} options
     * @param {object} options.script 行为剧本
     * @param {(event: object) => void} [options.onEvent] 连接级事件回调（供采集器记录服务端真实行为）
     * @param {string} [options.path]
     * @param {object} [options.protocol] 覆盖服务端选择的子协议
     */
    constructor(socket, options = {}) {
        this.socket = socket;
        this.script = options.script ?? {};
        this.protocolOverride = options.protocol;
        this.onEvent = options.onEvent ?? (() => {});
        this.parser = new FrameParser();
        this.open = false;
        this.closed = false;
        this.path = options.path ?? "/";
        this.handshaken = false;
        this.timers = new Set();
        /** 收到的客户端消息计数，供剧本按序号做不同行为 */
        this.receivedCount = 0;

        socket.on("data", chunk => this.onData(chunk));
        socket.on("error", () => this.destroy("socket-error"));
        socket.on("close", () => {
            this.closed = true;
            this.clearTimers();
            this.onEvent({kind: "tcp-close", path: this.path});
        });
    }

    /** 握手：只在 HTTP Upgrade 之后调用一次 */
    upgrade(headers) {
        if (this.handshaken) {
            return;
        }
        this.handshaken = true;

        // 剧本可以拒绝握手：返回 4xx/5xx，不升级。
        // 浏览器侧只会看到 error + close(1006)，这是「服务端拒连」的真实形态。
        if (this.script.reject) {
            const status = Number(this.script.reject.status ?? 403);
            this.socket.write(
                `HTTP/1.1 ${status} ${this.script.reject.reason ?? "Forbidden"}\r\n` +
                "Connection: close\r\nContent-Length: 0\r\n\r\n",
            );
            this.closed = true;
            this.onEvent({kind: "reject", path: this.path, status});
            const timer = setTimeout(() => this.socket.end(), 50);
            if (timer.unref) {
                timer.unref();
            }
            this.timers.add(timer);
            return;
        }

        const key = headers["sec-websocket-key"];
        const accept = computeAccept(String(key));
        const protocols = String(headers["sec-websocket-protocol"] ?? "")
            .split(",")
            .map(item => item.trim())
            .filter(Boolean);
        // 服务端选择子协议：剧本可以指定，其次用连接参数覆盖，默认选第一个。
        // 覆盖参数用于「页面声明 list、服务端选 superchat」这类协商结果与声明不同的场景。
        const selected = this.script.protocol ?? this.protocolOverride ?? protocols[0] ?? null;
        const lines = [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
        ];
        if (selected) {
            lines.push(`Sec-WebSocket-Protocol: ${selected}`);
        }
        const headerText = lines.join("\r\n") + "\r\n\r\n";
        this.socket.write(headerText);
        this.open = true;
        this.onEvent({kind: "open", path: this.path, protocol: selected});
        // 握手数据与帧数据可能贴在同一个 TCP 包里；先让 onData 继续消费剩余字节
        this.runActions(this.script.onOpen ?? []);
    }

    /** 收到一段 TCP 数据 */
    onData(chunk) {
        let frames;
        try {
            frames = this.parser.feed(chunk);
        } catch (error) {
            this.onEvent({kind: "frame-error", detail: String(error)});
            this.destroy("protocol-error");
            return;
        }
        for (const frame of frames) {
            let message;
            try {
                message = this.parser.assemble(frame);
            } catch (error) {
                this.onEvent({kind: "frame-error", detail: String(error)});
                this.destroy("protocol-error");
                return;
            }
            if (!message) {
                continue;
            }
            if (message.type === "ping") {
                this.writeFrame(OPCODE.PONG, message.data ?? Buffer.alloc(0));
                this.onEvent({kind: "client-ping", path: this.path});
                continue;
            }
            if (message.type === "pong") {
                this.onEvent({kind: "client-pong", path: this.path});
                continue;
            }
            if (message.type === "close") {
                this.onEvent({kind: "client-close", path: this.path, code: message.code, reason: message.reason});
                this.close(1000, "server-ack");
                continue;
            }
            this.receivedCount++;
            const data = message.data;
            this.onEvent({
                kind: "client-message",
                path: this.path,
                type: message.type,
                text: message.type === "text" ? Buffer.from(data).toString("utf8") : null,
                bytes: Buffer.from(data),
                index: this.receivedCount,
            });
            this.handleClientMessage(message);
        }
    }

    /** 按剧本处理一条客户端消息 */
    handleClientMessage(message) {
        const script = this.script;
        if (script.silent === true) {
            return;
        }
        if (script.onMessageFirstRun === "close") {
            // 「只回第一条，回完就关」：用于验证 hook 不会把后续轮次记成已回包
            this.sendEcho(message);
            this.close(1000, "goat-first-only");
            return;
        }
        const actions = script.onMessage ?? [{type: "echo"}];
        this.runActions(actions, message);
    }

    /** 回显一条消息（echo 与 echoFragment 共用） */
    sendEcho(message, action = {}) {
        if (message.type === "text") {
            const text = Buffer.from(message.data).toString("utf8");
            if (action.type === "echoFragment") {
                this.sendFragmented(Buffer.from(text, "utf8"), OPCODE.TEXT, action.parts ?? 3);
            } else {
                this.sendText(text);
            }
        } else if (action.type === "echoFragment") {
            this.sendFragmented(Buffer.from(message.data), OPCODE.BINARY, action.parts ?? 3);
        } else {
            this.sendBinary(Buffer.from(message.data));
        }
    }

    /**
     * 执行一组动作
     *
     * @param {object[]} actions
     * @param {object} [message] 触发这条动作的客户端消息（echo 需要它）
     */
    runActions(actions, message) {
        for (const action of actions) {
            const delay = Number(action.delay ?? 0);
            if (delay > 0) {
                const timer = setTimeout(() => {
                    this.timers.delete(timer);
                    this.safeRun(() => this.runAction(action, message));
                }, delay);
                if (timer.unref) {
                    timer.unref();
                }
                this.timers.add(timer);
            } else {
                this.safeRun(() => this.runAction(action, message));
            }
        }
    }

    /** 执行单个动作 */
    runAction(action, message) {
        switch (action.type) {
            case "echo":
            case "echoFragment": {
                // 没有客户端消息的 echo（比如 onOpen 里写 echo）没有意义，忽略
                if (!message) {
                    return;
                }
                this.sendEcho(message, action);
                return;
            }
            case "reply": {
                if (typeof action.text === "string") {
                    this.sendText(action.text);
                } else if (typeof action.binaryBase64 === "string") {
                    this.sendBinary(Buffer.from(action.binaryBase64, "base64"));
                }
                return;
            }
            case "replyNonce": {
                // 「第几轮请求」由服务端自己数，保证 hook 记录的 messageId ↔ 内容可对账
                if (!message) {
                    return;
                }
                this.sendText(`nonce-${this.receivedCount}`);
                return;
            }
            case "fragment": {
                if (typeof action.text === "string") {
                    this.sendFragmented(Buffer.from(action.text, "utf8"), OPCODE.TEXT, action.parts ?? 2);
                } else if (typeof action.binaryBase64 === "string") {
                    this.sendFragmented(Buffer.from(action.binaryBase64, "base64"), OPCODE.BINARY, action.parts ?? 2);
                }
                return;
            }
            case "ping": {
                this.writeFrame(OPCODE.PING, Buffer.from(action.text ?? "", "utf8"));
                return;
            }
            case "close": {
                this.close(action.code ?? 1000, action.reason ?? "goat");
                return;
            }
            case "abort": {
                this.destroy("abort");
                return;
            }
            case "noop":
            default:
                return;
        }
    }

    /** 发送一条文本消息 */
    sendText(text) {
        if (this.closed) {
            return;
        }
        this.writeFrame(OPCODE.TEXT, Buffer.from(text, "utf8"));
        this.onEvent({kind: "server-text", path: this.path, text});
    }

    /** 发送一条二进制消息 */
    sendBinary(bytes) {
        if (this.closed) {
            return;
        }
        this.writeFrame(OPCODE.BINARY, Buffer.from(bytes));
        this.onEvent({kind: "server-binary", path: this.path, bytes: Buffer.from(bytes)});
    }

    /**
     * 以「一帧多片」的形式发送
     *
     * 这是 `ws` 库很难精确控制的场景：浏览器 API 会把分片重组，
     * hook 必须记录成一条消息而不是 N 条。
     */
    sendFragmented(bytes, opcode, parts) {
        if (this.closed) {
            return;
        }
        const total = Buffer.from(bytes);
        const count = Math.max(2, Math.min(parts, total.length || 1));
        const size = Math.ceil(total.length / count);
        let first = true;
        for (let offset = 0; offset < total.length || first; offset += size) {
            const chunk = total.subarray(offset, Math.min(offset + size, total.length));
            const fin = offset + size >= total.length;
            this.writeFrame(first ? opcode : OPCODE.CONTINUATION, chunk, {fin});
            first = false;
        }
        this.onEvent({
            kind: "server-fragmented",
            path: this.path,
            text: opcode === OPCODE.TEXT ? total.toString("utf8") : null,
            parts: count,
        });
    }

    /** 写一个帧 */
    writeFrame(opcode, payload, options = {}) {
        if (this.closed || !this.open) {
            return;
        }
        this.socket.write(encodeFrame(opcode, payload, options));
    }

    /**
     * 干净关闭：发 close 帧，等服务端确认后断开
     *
     * 浏览器收到 close 帧会报 `close` 事件，closeCode 是这里指定的值。
     */
    close(code = 1000, reason = "") {
        if (this.closed) {
            return;
        }
        const reasonBytes = Buffer.from(reason, "utf8");
        const payload = Buffer.alloc(2 + reasonBytes.length);
        payload.writeUInt16BE(code, 0);
        reasonBytes.copy(payload, 2);
        this.writeFrame(OPCODE.CLOSE, payload);
        this.onEvent({kind: "server-close", path: this.path, code, reason});
        this.closed = true;
        this.clearTimers();
        // 给 close 帧一点时间写出去，再断开
        const timer = setTimeout(() => {
            this.socket.end();
        }, 80);
        if (timer.unref) {
            timer.unref();
        }
        this.timers.add(timer);
    }

    /**
     * 强断 —— 直接销毁 TCP
     *
     * 浏览器看到的是一次异常关闭：closeCode=1006、close.wasClean=false。
     * 这是 hook 最容易漏记的场景（没有 close 帧，只有 error + close 事件）。
     */
    destroy(reason) {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this.clearTimers();
        this.onEvent({kind: "abort", path: this.path, reason});
        this.socket.destroy();
    }

    clearTimers() {
        for (const timer of this.timers) {
            clearTimeout(timer);
        }
        this.timers.clear();
    }

    /** 动作里的异常不能影响连接本身 */
    safeRun(fn) {
        try {
            fn();
        } catch (error) {
            this.onEvent({kind: "action-error", detail: String(error)});
        }
    }
}
