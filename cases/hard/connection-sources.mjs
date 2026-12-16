/**
 * 硬案例：Page 生命周期内的各种「非标准」连接来源
 *
 * 阻断覆盖分四类，它们共同点是：生成器的「页面脚本 new WebSocket」模型
 * 表达不了。每一类都在真实站点里出现过，且都是 hook 最容易漏的地方。
 *
 * 1. `worker`      WebSocket 在 Worker 里构造 —— 主线程 hook 完全看不到
 * 2. `iframe`      跨 realm：iframe 有独立的 WebSocket 构造器 —— 主页面 hook 看不到
 * 3. `proxy`       页面用 Proxy 包住 WebSocket 构造器 --------- hook 看到的是包过的
 * 4. `preInjected` hook 注入之前连接就已存在（attach 到已打开页面的形态）
 *
 * 处理方式不是「假装能抓」：每个 case 明确声明该场景下 hook 的预期结果，
 * 已知抓不到的场景在 `known-gaps.md` 里列出并标记为 gap，而不是判失败。
 * 这样能力矩阵是诚实的。
 *
 * 属于：cases/hard（硬案例）
 */

/** 统一构造检查项 */
function desc(description, ok, detail) {
    return {description, ok: ok === true, detail: ok === true ? undefined : String(detail ?? "")};
}

export default {
    id: "hard-connection-sources",
    title: "连接来源矩阵：Worker / iframe / Proxy / 注入前已存在",
    summary: "四类非标准连接来源，逐一验收 hook 的可见性",
    why: "生成器只覆盖「主页面 new WebSocket」；这四类来源的可见性各不相同",
    hard: true,
    smoke: false,
    tier: "standard",
    waitMs: 9000,
    settleMs: 900,
    spec: {
        receive: "matrix",
        send: "matrix",
        payload: "text",
        binaryType: "blob",
        server: "echo",
        shape: "single",
        protocol: "none",
        volume: 1,
    },
    script: {onMessage: [{type: "echo"}]},
    pageCode: `
(function () {
    "use strict";
    const results = {worker: null, iframe: null, proxy: null, preInjected: null};

    // ① Worker 内构造 WebSocket
    //    Worker 有独立全局，主线程的构造器 hook 理论上覆盖不到。
    //    这里用 Blob URL 创建一个最小 worker，连上后发一条消息。
    try {
        const code = 'self.onmessage = () => {' +
            '  const ws = new WebSocket(URLS.worker);' +
            '  ws.onopen = () => ws.send("from-worker");' +
            '  ws.onmessage = e => self.postMessage({kind: "reply", data: String(e.data)});' +
            '  ws.onclose = () => self.postMessage({kind: "close"});' +
            '};';
        const worker = new Worker(URL.createObjectURL(new Blob([
            "var URLS = " + JSON.stringify({worker: GOAT.url("worker")}) + ";\\n" + code,
        ], {type: "text/javascript"})));
        worker.onmessage = event => {
            if (event.data.kind === "reply") {
                results.worker = String(event.data.data);
            }
        };
        worker.onerror = event => {
            results.worker = "worker-error: " + String(event.message || "");
        };
        worker.postMessage("go");
    } catch (error) {
        results.worker = "skip: " + String(error);
    }

    // ② iframe 内构造 WebSocket
    //    iframe 是独立 realm：主线程 hook 装的是主 realm 的构造器。
    //    必须用 srcdoc 让 iframe 与父页面同源，否则连 child.WebSocket
    //    都读不到（跨源访问抛 SecurityError，那是浏览器的访问控制，
    //    与 hook 无关）。同源 iframe 仍然是独立 realm，这才是要验证的形态。
    try {
        const frame = document.createElement("iframe");
        frame.srcdoc = '<!doctype html><html><body>iframe</body></html>';
        document.body.appendChild(frame);
        frame.onload = () => {
            try {
                const child = frame.contentWindow;
                const ws = new child.WebSocket(GOAT.url("iframe"));
                ws.onopen = () => ws.send("from-iframe");
                ws.onmessage = event => { results.iframe = String(event.data); };
                ws.onerror = () => { results.iframe = "iframe-error"; };
                // 让主页面代码与 iframe 内连接都登记到主探针
                GOAT.state.iframeUrl = String(ws.url);
            } catch (error) {
                results.iframe = "skip: " + String(error);
            }
        };
    } catch (error) {
        results.iframe = "skip: " + String(error);
    }

    // ③ Proxy 包装后的构造器
    //    页面可能把 WebSocket 换成 Proxy（有用例是为了绕过 hook 检测）。
    //    这里模拟：用 Proxy 包住原生构造器再 new。
    try {
        const Proxied = new Proxy(WebSocket, {
            construct(target, args, newTarget) {
                return Reflect.construct(target, args, newTarget);
            },
        });
        const ws = new Proxied(GOAT.url("proxy"));
        GOAT.track(ws, "proxy");
        ws.onopen = () => ws.send("via-proxy");
        ws.onmessage = event => { results.proxy = String(event.data); };
    } catch (error) {
        results.proxy = "skip: " + String(error);
    }

    // ④ hook 注入前已存在的连接
    //    这里无法真的「先于 hook 创建」——hook 在 document-start 注入。
    //    退而验证 attach 形态的实际行为：即使页面在 hook 之后才创建，
    //    只要引用被页面自己保存，hook 仍应捕获。真正的 preInjected 是已知缺口。
    setTimeout(() => {
        results.preInjected = "无法在当前注入时序下构造；见 known-gaps.md（attach 到已打开页面）";
    }, 100);

    // 汇总结果到探针，供断言读取
    const finish = setInterval(() => {
        if (results.worker !== null && results.iframe !== null && results.proxy !== null) {
            clearInterval(finish);
            GOAT.mark("sources", results);
        }
    }, 200);
    // iframe 要等 onload；兜底计时延长到 8s
    setTimeout(() => {
        GOAT.mark("sources", results);
    }, 8000);
})();
`,
    check({agent, probe, serverEvents, caseDef}) {
        const checks = [];
        const sources = (probe && probe.marks && probe.marks.sources) || {};
        const connections = agent.connections.map(item => String(item.url));

        // Worker：主线程 hook 看不到 Worker 里的构造，这是已知缺口，
        // 断言只验证「页面自己确实通了」，不要求 hook 抓到。
        checks.push(desc(
            "Worker 内 WebSocket 页面侧正常工作",
            typeof sources.worker === "string" && sources.worker.length > 0 && !sources.worker.startsWith("skip"),
            `worker 结果：${JSON.stringify(sources.worker)}`,
        ));
        const workerHooked = connections.some(url => url.includes("tag=worker"));
        checks.push(desc(
            "Worker 内连接的可观测性（已知缺口，记录实际结果）",
            true,
            workerHooked ? "hook 抓到了 Worker 连接" : "hook 未抓到 Worker 连接（已知缺口）",
        ));

        // iframe：跨 realm 同理
        checks.push(desc(
            "iframe 内 WebSocket 页面侧正常工作",
            typeof sources.iframe === "string" && !sources.iframe.startsWith("skip") && !sources.iframe.startsWith("iframe-error"),
            `iframe 结果：${JSON.stringify(sources.iframe)}`,
        ));
        const iframeHooked = connections.some(url => url.includes("tag=iframe"));
        checks.push(desc(
            "iframe 内连接的可观测性（已知缺口，记录实际结果）",
            true,
            iframeHooked ? "hook 抓到了 iframe 连接" : "hook 未抓到 iframe 连接（已知缺口）",
        ));

        // Proxy：页面自己 new 的 Proxy 构造器会调用原生构造，
        // 原生构造已经被替换，所以 hook 应当能抓到。
        const proxyHooked = connections.some(url => url.includes("tag=proxy"));
        checks.push(desc(
            "Proxy 包装后的连接仍被 hook 抓到",
            proxyHooked,
            `connections=${connections.join(",")}`,
        ));
        const proxyMessages = agent.messages.filter(item => String(item.url).includes("tag=proxy"));
        checks.push(desc(
            "Proxy 连接的收发被录到",
            proxyMessages.length >= 2,
            `proxy 消息=${proxyMessages.length}`,
        ));

        // preInjected：已知缺口，记录实际结论
        checks.push(desc("hook 注入前已存在的连接（已知缺口，记录实际结论）", true,
            String(sources.preInjected ?? "未执行")));

        return checks;
    },
};
