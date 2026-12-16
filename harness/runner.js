/**
 * 靶场页面运行时
 *
 * 为什么是「一个通用运行器」而不是每个 case 生成一份页面脚本：
 * 数万级 case 如果各生成一个文件，维护成本全落在文件系统上；
 * 而它们表达的内容其实只是「同一套动作的不同参数」。这里把动作收敛成
 * 声明式 spec，由本文件统一执行，页面行为仍然与真实站点等价。
 *
 * 执行顺序（与真实站点一致）：
 *   1. hook 由验证器在 document-start 注入（先于本文件）
 *   2. 本文件读取 window.__GOAT_CASE 并执行页面自己的动作
 *
 * 边界：
 * - 只做页面动作，不做断言
 * - 不改写任何原生 API；探针独立于 hook
 *
 * 属于：harness（靶场页面运行时）
 */
(function () {
    "use strict";

    const spec = window.__GOAT_CASE || {};
    const params = spec.spec || {};
    const sockets = Object.create(null);

    /** 任意字节数组 → ArrayBuffer */
    function bytes(values) {
        return new Uint8Array(values).buffer;
    }

    /** 确定性二进制：内容可预测，断言可以逐字节比较 */
    function bigBytes(count) {
        const buffer = new Uint8Array(count);
        for (let i = 0; i < count; i++) {
            buffer[i] = (i * 7 + 3) & 0xff;
        }
        return buffer.buffer;
    }

    /**
     * 生成载荷
     *
     * 每次调用都新建实例：二进制对象不能被复用，否则页面与 hook 看到的
     * 可能是同一个 ArrayBuffer 被 detach 后的状态。
     */
    function payload(key) {
        switch (key) {
            case "text":
                return "hello-goat";
            case "json":
                return JSON.stringify({type: "ping", seq: 1});
            case "empty":
                return "";
            case "utf8cn":
                return "你好 🎯 websocket";
            case "arraybuffer":
                return bytes([1, 2, 3, 4]);
            case "uint8array":
                return new Uint8Array([9, 8, 7]);
            case "blob":
                return new Blob([new Uint8Array([5, 6, 7, 8])]);
            case "binaryLarge":
                return bigBytes(65536);
            default:
                return "hello-goat";
        }
    }

    /** 页面日志，方便人工排查 */
    function log(text) {
        const node = document.getElementById("log");
        if (node) {
            node.textContent += text + "\n";
        }
    }

    /** 页面侧尝试：失败只记录，不抛出（真实页面也会 try/catch） */
    function attempt(name, fn) {
        try {
            fn();
            GOAT.attempt(name, true);
            return true;
        } catch (error) {
            GOAT.attempt(name, false, error && error.name ? error.name + ": " + error.message : String(error));
            return false;
        }
    }

    /** 收到数据：登记到探针，并给页面 handler 计数（按连接分桶） */
    function onData(prefix, data, label) {
        GOAT.handlerHit(label || "main");
        log(prefix + (typeof data === "string" ? data : "[binary]"));
    }

    /** 注册页面的接收路径 */
    function registerReceive(socket, tag) {
        switch (params.receive) {
            case "onmessage":
                socket.onmessage = event => onData("on:", event.data, tag);
                break;
            case "addEventListener":
                socket.addEventListener("message", event => onData("add:", event.data, tag));
                break;
            case "both":
                socket.onmessage = event => onData("on:", event.data, tag);
                socket.addEventListener("message", event => onData("add:", event.data, tag));
                break;
            case "handleEvent":
                socket.addEventListener("message", {
                    handleEvent(event) {
                        onData("obj:", event.data, tag);
                    },
                });
                break;
            case "once":
                socket.addEventListener("message", event => onData("once:", event.data, tag), {once: true});
                break;
            case "none":
                // 页面故意不读消息：观察者必须在没有 handler 时也完成录制
                break;
            default:
                socket.onmessage = event => onData("on:", event.data);
                break;
        }
    }

    /** 页面侧发送 */
    function sendOn(socket, key) {
        attempt("send-" + key, () => socket.send(payload(key)));
    }

    /** 打开一条连接 */
    function open(tag, extra = {}) {
        const protocols = params.protocol === "none" ? undefined
            : params.protocol === "single" ? "chat"
            : ["chat", "superchat"];
        const socket = new WebSocket(GOAT.url(tag), protocols);
        socket.binaryType = params.binaryType || "blob";
        sockets[tag] = socket;
        GOAT.track(socket, tag);
        registerReceive(socket, tag);
        return socket;
    }

    /** 主流程 */
    function run() {
        const shape = params.shape;
        const sendPath = params.send || "instance";
        const volume = Number(params.volume || 1);

        // 连接形态：单连接 / 双连接 / 重连 / 构造即发
        // pending：还在建立 / 尚未登记关闭监听的连接数，防止提前标记完成
        let pending = 0;
        const main = open("main");

        // 构造后立即 send（CONNECTING 阶段）：浏览器应抛 InvalidStateError
        if (shape === "immediate" || sendPath === "beforeOpen") {
            sendOn(main, sendPath === "beforeOpen" ? "send-early" : "send");
        }

        // 双连接：第二条带自己的 tag，服务端用同一份剧本
        if (shape === "two") {
            open("second");
        }

        // 重连：先等回包到达，再关旧连接、开新连接。
        // 关得太早会与 echo 回包竞态：服务端已经发出，页面可能已在关闭中，
        // 那条消息既不属于 hook 的漏抓，也不该被断言为「必须录到」。
        if (shape === "reconnect") {
            pending++;
            setTimeout(() => {
                main.close(1000, "goat-reconnect");
                setTimeout(() => {
                    open("re");
                    pending--;
                }, 200);
            }, 600);
        }

        // open 后发送：覆盖单条 / 连发两条
        main.addEventListener("open", () => {
            if (shape === "sendOnOpen" || shape === "sendOnOpenTwice" || volume > 1) {
                const rounds = shape === "sendOnOpenTwice" ? 2 : volume;
                for (let i = 0; i < rounds; i++) {
                    sendOn(main, "send");
                }
            } else if (sendPath !== "beforeOpen" && sendPath !== "afterClose" && shape !== "immediate") {
                sendOn(main, sendPath === "prototype" ? "send" : "send");
            }
        });

        // 原型调用：绕过实例包装
        if (sendPath === "prototype") {
            main.addEventListener("open", () => {
                attempt("send-prototype", () => WebSocket.prototype.send.call(main, payload("send")));
            });
        }

        // 关闭之后再 send：先让连接真正收到一条回包，页面主动关闭，
        // 然后在 CLOSING/CLOSED 状态尝试发送。
        // Chromium 实测：这个阶段的 send 不抛异常，而是静默丢弃 ——
        // 正因如此，hook 绝不能把它录成一条正常消息。
        if (sendPath === "afterClose") {
            main.addEventListener("message", () => {
                main.close(1000, "goat-close-first");
                setTimeout(() => sendOn(main, "send-late"), 20);
            }, {once: true});
        }

        // 完成条件：所有已知连接都已关闭，且没有待建立的重连。
        // 兜底计时器保证即使连接一直开着（如 silent 场景）也能收尾。
        const done = () => {
            window.__GOAT_DONE = true;
            GOAT.mark("finished", true);
        };
        let settled = false;
        const finish = () => {
            if (settled || pending > 0) {
                return;
            }
            settled = true;
            setTimeout(done, 150);
        };
        const keys = Object.keys(sockets);
        for (const key of keys) {
            sockets[key].addEventListener("close", finish);
        }
        setTimeout(() => {
            settled = true;
            done();
        }, 2200);
    }

    // 探针与 hook 之外的页面状态，验证器直接读
    GOAT.mark("spec", params);
    try {
        run();
    } catch (error) {
        GOAT.attempt("run", false, String(error));
        window.__GOAT_DONE = true;
    }
})();
