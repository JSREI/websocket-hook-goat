/**
 * case 解析 —— 把「索引」变成一条完整可执行的 case
 *
 * 这是 mega 档的心脏：standard 目录里一条 case 是一块 JSON；
 * mega 档一条 case 是 `index` 经过本模块解释后得到的结果。
 * 服务端与验证器都只通过这里取 case，保证「id、剧本、断言」三方一致。
 *
 * 解析内容：
 * - `spec`     页面运行时读它做动作
 * - `script`   服务端剧本（按 tag 可能有不同剧本）
 * - `expect`   由维度机械推导的期望（断言层只把它当兜底，仍以服务端事件流为准）
 * - `pageCode` 由页面扰动（pageTrick）生成的额外页面代码
 * - `timing`   由轮次与节奏推导的等待窗口
 *
 * 属于：server（靶场服务端，与验证器共享）
 */
import {
    PAGE_TRICKS,
    PAYLOADS,
    PROTOCOLS,
    SERVER_BEHAVIORS,
    SPACE_SIZE,
    decode,
    formatCount,
    payloadOf,
    shapeOf,
} from "../tools/lib/space.mjs";

export { SPACE_SIZE, formatCount };

const SERVERS_BY_KEY = Object.fromEntries(SERVER_BEHAVIORS.map(item => [item.key, item]));

/**
 * 服务端剧本
 *
 * 在维度定义的基础剧本上叠加两类派生：
 * - 分片数：分片类行为按 `parts` 覆盖
 * - 其它剧本原样使用
 */
export function scriptOf(dimensions) {
    const server = SERVERS_BY_KEY[dimensions.server];
    const base = structuredClone(server?.script ?? {});
    if (dimensions.parts !== "na") {
        for (const action of base.onMessage ?? []) {
            if (action.type === "echoFragment") {
                action.parts = Number(dimensions.parts);
            }
        }
        for (const action of base.onOpen ?? []) {
            if (action.type === "fragment") {
                action.parts = Number(dimensions.parts);
            }
        }
    }
    return base;
}

/**
 * 第二条连接的剧本（仅 twoMixed）
 *
 * 第二条连接「回显一条就关闭」：验证两条连接的关闭互不串扰，
 * 且第一条连接后续轮次的消息不会因为第二条关闭而丢失。
 */
export function scriptsOf(dimensions) {
    if (dimensions.shape !== "twoMixed") {
        return undefined;
    }
    const second = scriptOf(dimensions);
    if (Array.isArray(second.onMessage) && second.onMessage.length > 0) {
        second.onMessageFirstRun = "close";
        second.onMessage = second.onMessage.slice(0, 1);
    } else {
        second.silent = true;
    }
    return {second};
}

/**
 * 由维度推导等待窗口
 *
 * 等待必须覆盖「发送轮次 × 节奏」的真实耗时，否则长轮次、慢节奏的 case
 * 会在页面还没发完时就被验证器判定完成 —— 那是靶场的假阴性。
 */
/** 载荷的「重」程度：64KB 二进制在页面里要走两次 Blob→ArrayBuffer */
const HEAVY_PAYLOADS = new Set(["binaryLarge", "textLong"]);

export function timingOf(dimensions) {
    const volume = Number(dimensions.volume);
    const pace = Number(dimensions.pace);
    const server = SERVERS_BY_KEY[dimensions.server];
    // 重载荷 × 高轮次：页面与 hook 都要对每条 Blob 做 ArrayBuffer 转换，
    // 8 路并发时渲染器主线程会被压住。实测这类 case 需要更宽的观察窗口，
    // 否则会在页面还没处理完时被 CDP 求值超时打断（误判成 hook 未注入）。
    const heavy = HEAVY_PAYLOADS.has(dimensions.payload) || HEAVY_PAYLOADS.has(dimensions.messagePayload);
    const heavyFactor = heavy ? Math.min(3, 1 + volume / 8) : 1;
    const key = dimensions.server;
    const extra = key === "delayed" ? 1000
        : key === "silent" ? 1600
        : key === "silentClose3000" || key === "silentAbort300" ? 1800
        : key === "burst" || key === "doubleReply" ? 900
        : key === "closeAfterReply" || key === "abortAfterReply" ? 500
        : 400;
    const reconnect = dimensions.shape === "reconnect" ? 1200 : 0;
    const pageClose = dimensions.shape === "pageClose" ? 400 : 0;
    // 必须比页面自身的兜底（volume × pace + 3000）更长：验证器先超时的话，
    // 页面还在发消息就被取快照，断言会看到「少了几条」的假失败。
    const waitMs = Math.round((4000 + volume * pace + Math.max(extra, 1200) + reconnect + pageClose) * heavyFactor);
    return {
        waitMs,
        settleMs: Math.max(300, Math.min(2500, Math.round(waitMs / 7))),
    };
}

/**
 * 页面扰动对应的额外页面代码
 *
 * 为什么用代码而不是 spec 参数：有些扰动是「注册方式」（Symbol 事件名、
 * 同一函数注册两次、capture+once），spec 参数表达不了；而它又必须发生在
 * 页面自己的脚本里（与真实站点同构）。
 *
 * 约定：这里产出一个 `window.__GOAT_TRICK = function(socket){...}`，
 * harness 每创建一个 socket 就调用一次。socket 还必须带 `GOAT.open` 的封装，
 * 才能让扰动里的「重新打开连接」复用同一套探针登记。
 */
const TRICK_CODE = {
    listenerRemove: `
    socket.__goatOwn = event => { GOAT.handlerHit(socket.__goatTag); };
    socket.addEventListener("message", socket.__goatOwn);
    socket.addEventListener("message", () => { socket.removeEventListener("message", socket.__goatOwn); }, {once: true});`,
    listenerReplace: `
    socket.addEventListener("message", () => {
        const replacement = event => { GOAT.handlerHit(socket.__goatTag); };
        socket.onmessage = replacement;
    }, {once: true});`,
    closeInHandler: `
    socket.addEventListener("message", () => {
        try { socket.close(1000, "goat-trick-close"); } catch (error) {}
    }, {once: true});`,
    throwInHandler: `
    socket.addEventListener("message", () => { throw new Error("goat-trick-throw"); }, {once: true});`,
    bufferRead: `
    socket.addEventListener("message", event => {
        const data = event.data;
        if (typeof Blob !== "undefined" && data instanceof Blob) {
            data.arrayBuffer().then(() => GOAT.mark("bufferRead", true)).catch(() => {});
        } else if (data instanceof ArrayBuffer) {
            GOAT.mark("bufferRead", true);
        }
    });`,
    binaryTypeFlip: `
    socket.addEventListener("message", () => {
        try {
            socket.binaryType = socket.binaryType === "blob" ? "arraybuffer" : "blob";
            GOAT.mark("binaryTypeFlipped", socket.binaryType);
        } catch (error) {}
    }, {once: true});`,
    duplicateHeavy: `
    const goatSame = event => { GOAT.handlerHit(socket.__goatTag); };
    socket.addEventListener("message", goatSame);
    socket.addEventListener("message", goatSame);`,
    // 只发一次：echo 回包会再次触发 handler，不设上限就是无限回环
    // （真实页面写成这样确实是 bug，但靶场 case 必须有界才可判定）
    sendInHandler: `
    socket.addEventListener("message", () => {
        try { socket.send("handler-send"); } catch (error) { GOAT.attempt("send-handler", false, String(error)); }
    }, {once: true});`,
    reopenAfterClose: `
    socket.addEventListener("close", () => {
        try { GOAT.open({tag: socket.__goatTag + "-reopen", sendOnOpen: 1}); } catch (error) {}
    }, {once: true});`,
    protoPollute: `
    try {
        WebSocket.prototype.goatPolluted = 42;
        GOAT.mark("prototypePolluted", WebSocket.prototype.goatPolluted);
    } catch (error) { GOAT.attempt("protoPollute", false, String(error)); }`,
    symbolKey: `
    try {
        socket.addEventListener(Symbol("goat"), () => {});
        GOAT.mark("symbolKey", true);
    } catch (error) { GOAT.attempt("symbolKey", false, String(error)); }`,
    captureOnce: `
    socket.addEventListener("message", event => { GOAT.handlerHit(socket.__goatTag); }, {capture: true, once: true});`,
    nestedDispatch: `
    socket.addEventListener("message", () => {
        try {
            socket.close(1000, "goat-nested");
            GOAT.open({tag: socket.__goatTag + "-nested", sendOnOpen: 1});
        } catch (error) {}
    }, {once: true});`,
    errorHookOff: `
    try { socket.onerror = null; GOAT.mark("onerrorOff", true); } catch (error) {}`,
    jsonParseInHandler: `
    socket.addEventListener("message", event => {
        try {
            if (typeof event.data === "string") JSON.parse(event.data);
        } catch (error) { GOAT.mark("jsonParseFailed", true); }
    });`,
};

/**
 * 页面扰动代码
 *
 * 返回 `window.__GOAT_TRICK = function (socket) {...};` 或 null（无扰动）。
 */
export function trickCodeOf(dimensions) {
    const code = TRICK_CODE[dimensions.pageTrick];
    if (!code) {
        return null;
    }
    return `window.__GOAT_TRICK = function (socket) {\n${code}\n};`;
}

/**
 * case id
 *
 * 形如 `mega-0000000123456789`：定长数字，字典序与数值序一致
 * （分片、报告排序、二分定位都依赖这一点）。
 */
export function megaIdOf(index) {
    return "mega-" + String(index).padStart(16, "0");
}

export function indexOfMegaId(id) {
    const match = /^mega-(\d{16})$/.exec(String(id));
    if (!match) {
        return null;
    }
    return Number(match[1]);
}

/**
 * 索引 → 完整 case
 */
export function buildCase(index) {
    const dimensions = decode(index);
    if (!dimensions) {
        return null;
    }
    return buildCaseFromDimensions(dimensions, index);
}

/**
 * 由维度构造完整 case（供测试、调试、复现使用）
 */
export function buildCaseFromDimensions(dimensions, index = null) {
    const timing = timingOf(dimensions);
    const server = SERVERS_BY_KEY[dimensions.server];
    const shape = shapeOf(dimensions.shape);
    const payload = payloadOf(dimensions.payload);
    const rejected = Boolean(server?.script?.reject);
    const protocol = rejected
        ? null
        : PROTOCOLS.find(item => item.key === dimensions.protocol)?.selected ?? null;

    const caseDef = {
        id: index === null ? null : megaIdOf(index),
        // 标题要让人一眼看出「这条 case 为什么存在」，而不是一串维度名
        title: `${shape.title} × ${server.title} × ${payload.title}｜${dimensions.receive}·${dimensions.send}·v${dimensions.volume}`,
        summary: `receive=${dimensions.receive}；send=${dimensions.send}；payload=${dimensions.payload}/${dimensions.binaryType}；轮次=${dimensions.volume}；节奏=${dimensions.pace}ms；每轮载荷=${dimensions.messagePayload}；扰动=${dimensions.pageTrick}；分片=${dimensions.parts}`,
        group: "mega",
        generated: true,
        tier: "mega",
        waitMs: timing.waitMs,
        settleMs: timing.settleMs,
        spec: {...dimensions},
        script: scriptOf(dimensions),
        expect: {
            connection: {protocol},
            page: {
                open: !rejected,
                closeCode: expectedCloseCode(dimensions.server),
            },
            dimensions,
        },
    };
    const scripts = scriptsOf(dimensions);
    if (scripts) {
        caseDef.scripts = scripts;
    }
    const trickCode = trickCodeOf(dimensions);
    if (trickCode) {
        caseDef.pageCode = trickCode;
    }
    return caseDef;
}

/**
 * 由服务端行为推导「服务端一定会主动关闭、code 是多少」
 *
 * 只覆盖「服务端必然主动关闭」的剧本；页面主动关闭、拆连竞态由断言层
 * 按服务端实际事件流判定，不在这里预判。
 */
function expectedCloseCode(serverKey) {
    switch (serverKey) {
    case "closeAfterReply": return 4001;
    case "echoCloseImmediate": return 1001;
    case "closeOnOpen":
    case "pingThenClose": return 1000;
    case "silentClose3000": return 3000;
    case "abortAfterReply":
    case "echoAbortImmediate":
    case "abortOnOpen":
    case "silentAbort300": return 1006;
    default: return null;
    }
}

export { SPACE_SIZE as MEGA_SIZE };

/**
 * 描述一段索引区间（`npm run cases:describe` 用）
 */
export function describeRange(start, count) {
    const lines = [];
    const end = Math.min(SPACE_SIZE, start + count);
    for (let index = start; index < end; index++) {
        const caseDef = buildCase(index);
        if (caseDef) {
            lines.push(`${caseDef.id}  ${caseDef.title}\n    ${caseDef.summary}`);
        }
    }
    return lines.join("\n");
}
