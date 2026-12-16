/**
 * 页面侧运行时 —— case 脚本共用的动作封装
 *
 * 为什么单独抽一层：生成器产出的页面脚本必须是「普通页面代码」，
 * 不能内联一堆 try/catch 与状态管理。这里把这些重复部分收敛成 GOAT 的方法，
 * 让生成的脚本只表达「这个 case 想做什么」。
 *
 * 边界：
 * - 只做页面侧动作与探针登记，不做断言（断言在 tools/lib/assertions.mjs）
 * - 不改写任何原生 API，不依赖 `$ws`：探针必须独立于 hook
 *
 * 属于：harness（靶场页面运行时）
 */
(function () {
    "use strict";

    const payloads = Object.create(null);
    const sockets = Object.create(null);
    const rounds = new Set();

    /** 任意字节数组 → ArrayBuffer */
    function bytes(values) {
        return new Uint8Array(values).buffer;
    }

    /** 生成 n 字节的确定性二进制（内容可预测，便于断言） */
    function bigBytes(count) {
        const buffer = new Uint8Array(count);
        for (let i = 0; i < count; i++) {
            buffer[i] = (i * 7 + 3) & 0xff;
        }
        return buffer.buffer;
    }

    /** 登记一种载荷的构造函数 */
    function definePayload(key, factory) {
        payloads[key] = factory;
    }

    /** 取载荷实例；每次调用都新建，保证二进制对象不复用 */
    function payloadFor(key) {
        const factory = payloads[key] || payloads.text;
        return factory ? factory() : "goat";
    }

    /** 页面侧尝试调用，失败不抛出（探针记录即可） */
    function trySend(fn) {
        try {
            fn();
            GOAT.attempt("send", true);
            return true;
        } catch (error) {
            GOAT.attempt("send", false, error && error.name + ": " + error.message);
            return false;
        }
    }

    /** 收到数据时的统一入口：登记到探针，并写进页面日志 */
    function onData(data) {
        GOAT.mark("lastData", typeof data === "string" ? data : "(binary)");
        const log = document.getElementById("log");
        if (log) {
            log.textContent += String(typeof data === "string" ? data : "[binary]").slice(0, 200) + "\n";
        }
    }

    /**
     * 打开一条连接
     *
     * @param {object} options
     * @param {string} [options.tag]     连接标签，服务端用它区分剧本
     * @param {string|string[]} [options.protocols]
     * @param {boolean} [options.sendOnConstruct]  构造后立即 send（浏览器会抛异常）
     * @param {number} [options.sendOnOpen]         open 后发几条
     * @param {number} [options.closeAfterMs]      这么久后主动关闭
     * @returns {WebSocket}
     */
    function open(options = {}) {
        const tag = options.tag || "main";
        const socket = new WebSocket(GOAT.url(tag), options.protocols === null ? undefined : options.protocols);
        sockets[tag] = socket;
        GOAT.track(socket, tag);

        if (options.sendOnConstruct) {
            trySend(() => socket.send(payloadFor("send-early")));
        }

        if (Number(options.sendOnOpen) > 0) {
            const count = Number(options.sendOnOpen);
            socket.addEventListener("open", () => {
                for (let i = 0; i < count; i++) {
                    trySend(() => socket.send(payloadFor(i === 0 ? "send" : "send-" + i)));
                }
            });
        }

        if (Number(options.closeAfterMs) > 0) {
            setTimeout(() => socket.close(1000, "goat-page-close"), Number(options.closeAfterMs));
        }

        // 页面脚本里的直接 send（生成器模板会用）
        if (options.immediatePayload) {
            trySend(() => socket.send(payloadFor(options.immediatePayload)));
        }

        return socket;
    }

    /**
     * 按轮次发送
     *
     * 已经 sendOnOpen 发过的不重复；`rounds > 0` 时在 open 之后补发。
     * 模板里统一调用一次，避免每个脚本都写循环。
     */
    function sendRounds(count) {
        if (!(count > 0)) {
            return;
        }
        rounds.add(count);
        // 由模板自己决定何时发；这里只把数量记到探针里
        GOAT.mark("rounds", count);
    }

    /** case 结束：设置完成标记，验证器据此停止等待 */
    function done() {
        window.__GOAT_DONE = true;
    }

    window.GOAT = Object.assign(window.GOAT || {}, {
        bytes,
        bigBytes,
        definePayload,
        payloadFor,
        trySend,
        onData,
        open,
        sendRounds,
        done,
        sockets,
    });
})();
