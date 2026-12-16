/**
 * 页面探针 —— 记录「页面自己看到了什么」
 *
 * 为什么需要它：验证 hook 不能只相信 hook 自己的数据。必须有一条独立的、
 * 不经过 hook 的数据来源，证明页面的 handler 真的被触发、收到的数据内容
 * 真的正确、close/error 的语义真的没被破坏。
 *
 * 探针只使用页面标准 API（addEventListener），不依赖任何 hook 能力；
 * 页面代码通过 `GOAT.track(ws)` 主动登记要观测的 socket。
 *
 * 属于：harness（靶场页面运行时，不属于 websocket-hook 的六层）
 */
(function () {
    "use strict";

    const state = {
        // caseId 由服务端写进页面全局；探针读它，便于报告定位
        caseId: window.__GOAT_CASE_ID || "",
        title: "",
        /** 每个被登记的 socket 一条记录 */
        sockets: [],
        /** 细粒度事件流，便于排障 */
        events: [],
        /** 硬案例用来自定义字段 */
        marks: {},
        /** 未捕获错误：页面出错在靶场里必须显式暴露 */
        errors: [],
        /** 页面主动报告「我尝试了某个操作」，例如 before-open 的 send */
        attempts: [],
        openedAt: Date.now(),
    };

    function now() {
        return Date.now() - state.openedAt;
    }

    /** 把消息数据归一成可比较的形态 */
    function describeData(data) {
        if (typeof data === "string") {
            return {kind: "string", text: data, size: data.length};
        }
        if (typeof Blob !== "undefined" && data instanceof Blob) {
            return {kind: "blob", size: data.size};
        }
        if (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) {
            return {kind: "arraybuffer", size: data.byteLength, bytes: Array.from(new Uint8Array(data))};
        }
        if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(data)) {
            return {kind: "typedarray", size: data.byteLength, bytes: Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))};
        }
        return {kind: typeof data, size: 0};
    }

    /** 异步补齐 Blob 内容 —— 验证 hook 的 enrich 与页面读到的内容一致 */
    function describeAsync(data, callback) {
        if (typeof Blob === "undefined" || !(data instanceof Blob)) {
            callback(describeData(data));
            return;
        }
        data.arrayBuffer()
            .then(buffer => {
                const described = describeData(data);
                described.bytes = Array.from(new Uint8Array(buffer));
                callback(described);
            })
            .catch(error => callback({kind: "blob", size: data.size, error: String(error)}));
    }

    /**
     * 登记一个 socket
     *
     * 用 addEventListener 而不是属性赋值，原因是属性赋值会被页面代码自己覆盖；
     * 探针必须独立于页面写法，才能同时观测 onmessage 与 addEventListener 两条路径。
     */
    function track(socket, label) {
        const record = {
            label: label || "main",
            url: "",
            openCount: 0,
            messageCount: 0,
            closeCount: 0,
            errorCount: 0,
            lastData: null,
            lastDatas: [],
            closeCode: null,
            closeReason: null,
            wasClean: null,
            binaryType: "blob",
            protocol: "",
            readyStateAtEnd: null,
        };
        state.sockets.push(record);
        try {
            record.url = String(socket.url || "");
        } catch (error) {
            record.url = "";
        }

        socket.addEventListener("open", () => {
            record.openCount++;
            record.protocol = String(socket.protocol || "");
            record.binaryType = String(socket.binaryType || "blob");
            state.events.push({at: now(), kind: "open", label: record.label});
        });

        socket.addEventListener("message", event => {
            record.messageCount++;
            const data = event.data;
            record.binaryType = String(socket.binaryType || "blob");
            state.events.push({at: now(), kind: "message", label: record.label, data: describeData(data)});
            describeAsync(data, described => {
                record.lastData = described;
                record.lastDatas.push(described);
                // lastData 异步回填后同步一份到事件里，断言只需要读最后一条
                const lastEvent = state.events[state.events.length - 1];
                if (lastEvent && lastEvent.kind === "message" && !lastEvent.bytes) {
                    lastEvent.bytes = described.bytes;
                }
            });
        });

        socket.addEventListener("close", event => {
            record.closeCount++;
            record.closeCode = event.code;
            record.closeReason = event.reason;
            record.wasClean = event.wasClean;
            record.readyStateAtEnd = socket.readyState;
            state.events.push({at: now(), kind: "close", label: record.label, code: event.code, wasClean: event.wasClean});
        });

        socket.addEventListener("error", () => {
            record.errorCount++;
            state.events.push({at: now(), kind: "error", label: record.label});
        });

        return socket;
    }

    /** 记录一次页面侧尝试（例如在 CONNECTING 阶段调用 send 被抛出异常） */
    function attempt(name, ok, detail) {
        state.attempts.push({at: now(), name: name, ok: ok === true, detail: detail === undefined ? null : String(detail)});
    }

    /**
     * 页面自己的 handler 命中次数
     *
     * 与探针的 messageCount 分开：探针自己也是监听器，它看到的条数
     * 永远等于服务端实发；页面 handler 的 once 语义只能由页面侧计数体现。
     */
    function handlerHit(label) {
        state.handlerHits = (state.handlerHits || 0) + 1;
        // 按连接分桶：多连接 case 里两个 socket 各命中一次不能算成「once 失效」
        state.handlerHitsByLabel = state.handlerHitsByLabel || {};
        const key = label || "main";
        state.handlerHitsByLabel[key] = (state.handlerHitsByLabel[key] || 0) + 1;
    }

    /** 自定义标记 */
    function mark(name, value) {
        try {
            state.marks[name] = JSON.parse(JSON.stringify(value === undefined ? true : value));
        } catch (error) {
            state.marks[name] = String(value);
        }
    }

    /**
     * 生成当前 case 的 ws 地址
     *
     * 每条连接带一个 tag，服务端据此决定给这条连接用哪份剧本；
     * 同一个 case 的多条连接因此可以互不干扰。
     */
    function url(tag) {
        const base = window.__GOAT_WS_BASE || "/ws";
        const caseId = encodeURIComponent(window.__GOAT_CASE_ID || "");
        const suffix = tag ? "&tag=" + encodeURIComponent(tag) : "";
        return base + "?case=" + caseId + suffix;
    }

    window.addEventListener("error", event => {
        state.errors.push({at: now(), message: String(event.message || ""), stack: String(event.error && event.error.stack || "")});
    });
    window.addEventListener("unhandledrejection", event => {
        state.errors.push({at: now(), message: "unhandledrejection: " + String(event.reason && event.reason.message || event.reason)});
    });

    window.GOAT = {
        track: track,
        attempt: attempt,
        mark: mark,
        url: url,
        handlerHit: handlerHit,
        state: state,
    };
})();
