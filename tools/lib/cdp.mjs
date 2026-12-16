/**
 * CDP 客户端 —— 只做协议层，不理解任何 case 语义
 *
 * 与 websocket-hook 的 `agent/cli/cdp-client.ts` 同构，但额外支持
 * **flatten 会话**：一个浏览器上并行开多个 target，每个 target 一个 sessionId。
 *
 * 属于：tools（靶场工具链）
 */

export class CdpClient {
    constructor(ws) {
        this.ws = ws;
        this.nextId = 0;
        this.pending = new Map();
        ws.addEventListener("message", event => {
            let message;
            try {
                message = JSON.parse(event.data);
            } catch (error) {
                return;
            }
            if (message.id !== undefined && this.pending.has(message.id)) {
                const {resolve, reject} = this.pending.get(message.id);
                this.pending.delete(message.id);
                if (message.error) {
                    reject(new Error(JSON.stringify(message.error)));
                } else {
                    resolve(message.result ?? {});
                }
            }
        });
    }

    /**
     * 连接一个 CDP endpoint
     *
     * @param {string} wsUrl
     */
    static async connect(wsUrl) {
        const ws = new WebSocket(wsUrl);
        await new Promise((resolve, reject) => {
            ws.addEventListener("open", resolve, {once: true});
            ws.addEventListener("error", reject, {once: true});
        });
        return new CdpClient(ws);
    }

    /**
     * 发一条调用
     *
     * @param {string} method
     * @param {object} params
     * @param {string} [sessionId] flatten 会话 ID
     */
    call(method, params = {}, sessionId = undefined) {
        return new Promise((resolve, reject) => {
            const id = ++this.nextId;
            this.pending.set(id, {resolve, reject});
            const payload = {id, method, params};
            if (sessionId) {
                payload.sessionId = sessionId;
            }
            this.ws.send(JSON.stringify(payload));
        });
    }

    close() {
        try {
            this.ws.close();
        } catch (error) {
            // ignore
        }
    }
}
