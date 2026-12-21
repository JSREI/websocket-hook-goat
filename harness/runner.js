/**
 * 靶场页面运行时
 *
 * 为什么是「一个通用运行器」而不是每个 case 生成一份页面脚本：
 * 空间里有上百亿条 case，各生成一个文件既不可维护也不是真实站点形态。
 * 这里把页面行为收敛成声明式 spec，由本文件统一执行 —— 页面代码仍然
 * 是普通外链脚本，与真实站点「页面自己打开连接」的时序完全一致。
 *
 * 执行顺序（与真实站点一致）：
 *   1. hook 由验证器在 document-start 注入（先于本文件）
 *   2. 本文件读取 window.__GOAT_CASE.spec 并执行页面自己的动作
 *
 * 本文件支持的全部维度见 tools/lib/space.mjs：
 *   shape / send / receive / payload / binaryType / volume / pace /
 *   messagePayload / pageTrick / parts
 *
 * 边界：
 * - 只做页面动作，不做断言
 * - 不改写任何原生 API；探针独立于 hook
 *
 * 属于：harness（靶场页面运行时）
 */
(function () {
    "use strict";

    const spec = (window.__GOAT_CASE && window.__GOAT_CASE.spec) || {};
    const sockets = Object.create(null);
    const timers = new Set();
    let finished = false;

    /** 任意字节数组 → ArrayBuffer */
    function bytes(values) {
        return new Uint8Array(values).buffer;
    }

    /** 确定性二进制：同一 (length, seq) 永远得到同一份内容，断言可逐字节比较 */
    function bytesWith(seq, length) {
        const buffer = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
            buffer[i] = (i * 7 + 3 + seq * 13) & 0xff;
        }
        return buffer.buffer;
    }

    /** 64KB 确定性二进制 */
    function bigBytes(seq) {
        return bytesWith(seq, 65536);
    }

    /**
     * 载荷工厂
     *
     * 文本载荷里嵌入轮次序号：服务端事件流的 `text` 与 hook 记录可以逐条对账，
     * 「第 3 轮被录成了第 1 轮」这种错位会被内容比对抓住。
     */
    function payloadFor(key, seq) {
        const index = Number(seq || 0);
        switch (key) {
            case "text": return `text-goat-${index}`;
            case "json": return JSON.stringify({type: "goat", seq: index});
            case "empty": return "";
            case "utf8cn": return `你好🎯-${index}`;
            case "textLong": return "x".repeat(4000) + "-" + index;
            case "utf8surrogate": return `𠮷野家-${index}`;
            case "jsonUnicode": return JSON.stringify({name: "🎯", seq: index});
            case "arraybuffer": return bytesWith(index, 4);
            case "uint8array": return new Uint8Array(bytesWith(index, 3));
            case "float64array": return new Float64Array([index, 1.5]);
            case "uint32array": return new Uint32Array([index, 2]);
            case "dataview": return new DataView(bytesWith(index, 8));
            case "int8array": return new Int8Array([-1, -2, index % 100]);
            case "blob": return new Blob([bytesWith(index, 4)]);
            case "blobEmpty": return new Blob([]);
            case "binaryLarge": return bigBytes(index);
            default: return `text-goat-${index}`;
        }
    }

    /** 页面日志，方便人工排查 */
    function log(text) {
        const node = document.getElementById("log");
        if (node) {
            node.textContent += String(text).slice(0, 200) + "\n";
        }
    }

    /** 记录一次发送尝试；失败只记录，不抛出 */
    function attemptSend(label, fn) {
        try {
            fn();
            GOAT.attempt(label, true);
            return true;
        } catch (error) {
            GOAT.attempt(label, false, (error && error.name ? error.name + ": " : "") + String(error && error.message || error));
            return false;
        }
    }

    /** 收到数据：给页面自己的 handler 计数，并写日志 */
    function onData(tag, data, prefix) {
        GOAT.handlerHit(tag);
        log(prefix + (typeof data === "string" ? data : "[binary]"));
    }

    /** 注册页面的接收路径（探针不受影响：GOAT.track 自己另有一条监听） */
    function registerReceive(socket, tag) {
        switch (spec.receive) {
            case "onmessage":
                socket.onmessage = event => onData(tag, event.data, "on:");
                break;
            case "addEventListener":
                socket.addEventListener("message", event => onData(tag, event.data, "add:"));
                break;
            case "both":
                socket.onmessage = event => onData(tag, event.data, "on:");
                socket.addEventListener("message", event => onData(tag, event.data, "add:"));
                break;
            case "handleEvent":
                socket.addEventListener("message", {
                    handleEvent(event) {
                        onData(tag, event.data, "obj:");
                    },
                });
                break;
            case "once":
                socket.addEventListener("message", event => onData(tag, event.data, "once:"), {once: true});
                break;
            case "none":
                // 页面故意不读消息：观察者必须在没有 handler 时也完成录制
                break;
            default:
                socket.onmessage = event => onData(tag, event.data, "on:");
                break;
        }
    }

    /** 协议参数 */
    function protocolsFor() {
        if (spec.protocol === "none") {
            return undefined;
        }
        if (spec.protocol === "single") {
            return "chat";
        }
        return ["chat", "superchat"];
    }

    /** 创建一条连接；扰动代码（如果有）在这里挂上 */
    function spawn(tag) {
        const socket = new WebSocket(GOAT.url(tag), protocolsFor());
        try {
            socket.binaryType = spec.binaryType || "blob";
        } catch (error) {
            // 非法值：保持浏览器默认
        }
        socket.__goatTag = tag;
        sockets[tag] = socket;
        GOAT.track(socket, tag);
        registerReceive(socket, tag);
        if (typeof window.__GOAT_TRICK === "function") {
            try {
                window.__GOAT_TRICK(socket);
            } catch (error) {
                GOAT.attempt("trick", false, String(error));
            }
        }
        return socket;
    }

    /** 定时器登记：结束时统一清理，避免页面残留任务影响下一 case */
    function later(fn, delay) {
        const timer = setTimeout(() => {
            timers.delete(timer);
            if (finished) {
                return;
            }
            try {
                fn();
            } catch (error) {
                GOAT.attempt("timer", false, String(error));
            }
        }, Math.max(0, Number(delay) || 0));
        timers.add(timer);
        return timer;
    }

    /** 收尾：只标记完成，不清定时器（定时器回调自己会检查 finished） */
    function finish(mark) {
        if (finished) {
            return;
        }
        finished = true;
        GOAT.mark(mark, true);
        window.__GOAT_DONE = true;
    }

    /**
     * 按发送路径调用 send
     *
     * 路径决定「在哪个时机、通过哪个函数」写入：
     * - instance/prototype：直接 / 原型绕过
     * - setTimeout / microtask / queueMicrotask / rAF：异步时机
     */
    function sendVia(socket, data, path) {
        switch (path) {
            case "prototype":
                return attemptSend("send-prototype", () => WebSocket.prototype.send.call(socket, data));
            case "setTimeout":
                return attemptSend("send-setTimeout", () => setTimeout(() => {
                    attemptSend("send-deferred", () => socket.send(data));
                }, 0));
            case "microtask":
                return attemptSend("send-microtask", () => Promise.resolve().then(() => {
                    attemptSend("send-deferred", () => socket.send(data));
                }));
            case "queueMicrotask":
                return attemptSend("send-queueMicrotask", () => queueMicrotask(() => {
                    attemptSend("send-deferred", () => socket.send(data));
                }));
            case "requestAnimationFrame": {
                const schedule = typeof window.requestAnimationFrame === "function"
                    ? fn => window.requestAnimationFrame(fn)
                    : fn => setTimeout(fn, 16);
                return attemptSend("send-rAF", () => schedule(() => {
                    attemptSend("send-deferred", () => socket.send(data));
                }));
            }
            default:
                return attemptSend("send-instance", () => socket.send(data));
        }
    }

    /** 第 n 轮的载荷：首轮用 payload，之后用 messagePayload */
    function payloadAt(round, tag) {
        // 文本载荷统一加连接前缀，保证「不同连接的同轮文本」也可区分
        const data = payloadFor(round === 0 ? spec.payload : spec.messagePayload, round);
        if (typeof data !== "string" || tag === "main") {
            return data;
        }
        try {
            const parsed = JSON.parse(data);
            if (parsed && typeof parsed === "object") {
                return JSON.stringify({...parsed, via: tag});
            }
        } catch (error) {
            // 不是 JSON 文本：确认是普通字符串后直接加前缀
        }
        if (data.startsWith("你好") || data.startsWith("𠮷")) {
            return data + "@" + tag;
        }
        return tag + ":" + data;
    }

    /**
     * 发 volume 条，间隔 pace
     *
     * 发送路径决定「每条在什么时机写入」；实例与原型路径同步写入，
     * 其余路径各自异步。体积很大的载荷（64KB）用 pace 控制背压。
     */
    function sendRounds(socket, options) {
        const volume = Math.max(1, Number(spec.volume) || 1);
        const pace = Math.max(0, Number(spec.pace) || 0);
        const startDelay = Number(options.startDelay) || 0;
        const tag = options.tag || "main";
        for (let round = 0; round < volume; round++) {
            const delay = startDelay + round * pace;
            later(() => {
                sendVia(socket, payloadAt(round, tag), spec.send);
            }, delay);
        }
    }

    /** 关闭连接（页面主动）：失败只记录 */
    function pageClose(socket, code, reason) {
        try {
            socket.close(code, reason);
        } catch (error) {
            GOAT.attempt("close", false, String(error));
        }
    }

    /**
     * 主流程
     *
     * 每个 shape 对应一种「连接编排」；send 路径与轮次在其上叠加。
     */
    function run() {
        const shape = spec.shape;
        const main = spawn("main");

        // ── 构造即发：CONNECTING 阶段的 send 会被浏览器拒绝 ──
        if (shape === "immediate") {
            sendVia(main, payloadAt(0, "main"), "instance");
            planEnd(200);
            return;
        }

        // ── 收到第一条回包后关闭 ──
        if (shape === "pageClose") {
            main.addEventListener("message", () => {
                pageClose(main, 1000, "goat-page-close");
            }, {once: true});
        }

        // ── 关闭后重连：先等回包，再关旧开新 ──
        if (shape === "reconnect") {
            let reconnected = false;
            main.addEventListener("message", () => {
                if (reconnected) {
                    return;
                }
                reconnected = true;
                pageClose(main, 1000, "goat-reconnect");
                later(() => {
                    const re = spawn("re");
                    sendRounds(re, {startDelay: 0, tag: "re"});
                }, 200);
            }, {once: true});
        }

        // ── 第二条连接 ──
        if (shape === "two" || shape === "twoMixed") {
            later(() => {
                const second = spawn("second");
                if (shape === "two") {
                    sendRounds(second, {startDelay: 0, tag: "second"});
                } else {
                    // twoMixed：第二条只发一条，服务端第二条连接回一条就关
                    later(() => sendVia(second, payloadAt(0, "second"), spec.send), 0);
                }
            }, 10);
        }

        // ── 主连接发送编排 ──
        // open 事件可能早于监听器注册吗？不会：连接是刚创建的 CONNECTING，
        // 但为了与旧实现一致的时序，统一在 open 回调里开始发送。
        main.addEventListener("open", () => {
            switch (shape) {
                case "sendAfterOpen":
                    // 延迟发送：与「open 立即发送」可区分（hook 必须能录到两种时序）
                    sendRounds(main, {startDelay: 60, tag: "main"});
                    break;
                case "sendOnOpenTwice": {
                    // open 里同步连发两条，其余按 pace
                    const volume = Math.max(1, Number(spec.volume) || 1);
                    const burst = Math.min(2, volume);
                    for (let round = 0; round < burst; round++) {
                        sendVia(main, payloadAt(round, "main"), spec.send);
                    }
                    for (let round = burst; round < volume; round++) {
                        later(() => sendVia(main, payloadAt(round, "main"), spec.send), round * (Number(spec.pace) || 0));
                    }
                    break;
                }
                default:
                    sendRounds(main, {startDelay: 0, tag: "main"});
                    break;
            }
        }, {once: true});

        // ── 关闭之后 send：先正常发完，收到回包后关闭，再尝试发送 ──
        if (spec.send === "afterClose") {
            main.addEventListener("message", () => {
                pageClose(main, 1000, "goat-close-first");
                later(() => attemptSend("send-late", () => main.send("send-late-goat")), 20);
            }, {once: true});
        }

        planEnd(400);
    }

    /**
     * 收尾
     *
     * 发送编排本身由定时器驱动；最后一个定时器执行后再留一段观察窗口，
     * 让回包到达 —— 验证器拿到 `__GOAT_DONE` 时消息应该已经在探针里。
     */
    function planEnd(extraDelay) {
        const volume = Math.max(1, Number(spec.volume) || 1);
        const pace = Math.max(0, Number(spec.pace) || 0);
        const totalMs = volume * pace + 200 + extraDelay;
        later(() => {
            // 给最后一条回包留时间：回包通常 < 50ms，分片/延迟行为更久
            later(() => finish("finished"), 260);
        }, totalMs);
    }

    /** 兜底：无论编排是否出错，页面都不能永远不结束 */
    // 兜底时长按「理论发送时长」自适应：64 条 × 500ms 已经是 32 秒，
    // 固定 6 秒会在页面还没发完时强行收尾 —— 那是靶场的假阴性，不是 hook 的问题。
    const volumeForBudget = Math.max(1, Number(spec.volume) || 1);
    const paceForBudget = Math.max(0, Number(spec.pace) || 0);
    const budget = Number(spec.budgetMs) || Math.max(3000, volumeForBudget * paceForBudget + 3000);
    later(() => finish("finishedByTimeout"), budget);

    GOAT.mark("spec", spec);
    GOAT.mark("plannedVolume", Number(spec.volume) || 1);
    // 扰动代码里的「重新打开连接」复用同一个 spawn（探针与协议设置都保持一致）
    GOAT.open = options => spawn((options && options.tag) || "main");

    try {
        run();
    } catch (error) {
        GOAT.attempt("run", false, String(error));
        finish("finishedByRunError");
    }
})();
