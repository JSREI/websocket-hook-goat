/**
 * 空间定义 —— 靶场的「case 坐标轴」与「组合合法性」
 *
 * 为什么单独一个模块：
 * standard 档（几百条）由 `tools/generate.mjs` 物化成 JSON，可 diff、可跑；
 * 但 mega 档是**几十亿条** case，物化成 JSON 会是几百 GB。
 * mega 档的做法是：**case id 就是空间里的索引**，服务端与验证器共用一个
 * 无状态的解码函数，按需把索引解成 spec / 剧本 / 期望。因此这里的解码必须
 *
 *   - 确定性的：同一个 index 永远得到同一份 case
 *   - 双射的：`encode(decode(i)) === i`，两条不同 case 绝不会共用一个 id
 *   - 无状态的：不依赖随机数、时间、文件、全局可变表
 *
 * 空间的构成：
 *
 *   组合坐标 = 连接形态 × 发送路径 × 服务端行为 × 协议 × 页面扰动 × 分片数
 *              （枚举时剔除「必然无法判定」的组合）
 *   自由坐标 = 接收路径 × (载荷 × binaryType) × (轮次 × 节奏 × 每轮载荷)
 *
 * 每个「组合坐标 × 自由坐标」都是一条**互不相同、可单独重放**的 case。
 *
 * 约束：只放纯数据与纯函数，不 import Node 模块。
 *
 * 属于：tools/lib（靶场工具链共享层）
 */

// ─────────────────────────────────────────────────────────────
// 维度定义
// ─────────────────────────────────────────────────────────────

/** 接收路径：页面如何拿到消息 */
export const RECEIVE_PATHS = [
    {key: "onmessage", title: "onmessage 属性"},
    {key: "addEventListener", title: "addEventListener"},
    {key: "both", title: "两条路径同时使用"},
    {key: "handleEvent", title: "EventListenerObject（handleEvent）"},
    {key: "once", title: "addEventListener + once"},
    {key: "none", title: "页面不注册 handler"},
];

/** 发送路径：页面在哪个时机调用 send */
export const SEND_PATHS = [
    {key: "instance", title: "open 后直接 socket.send"},
    {key: "prototype", title: "WebSocket.prototype.send.call 绕过实例"},
    {key: "beforeOpen", title: "CONNECTING 阶段 send"},
    {key: "afterClose", title: "关闭之后 send"},
    {key: "setTimeout", title: "setTimeout(0) 里 send"},
    {key: "microtask", title: "Promise 微任务里 send"},
    {key: "queueMicrotask", title: "queueMicrotask 里 send"},
    {key: "requestAnimationFrame", title: "requestAnimationFrame 里 send"},
];

/** 载荷维度：首轮载荷 */
export const PAYLOADS = [
    {key: "text", title: "文本", binary: false},
    {key: "json", title: "JSON 文本", binary: false},
    {key: "empty", title: "空字符串", binary: false},
    {key: "utf8cn", title: "中文 / emoji", binary: false},
    {key: "arraybuffer", title: "ArrayBuffer", binary: true},
    {key: "uint8array", title: "Uint8Array 视图", binary: true},
    {key: "blob", title: "Blob", binary: true},
    {key: "binaryLarge", title: "64KB 二进制", binary: true},
    {key: "float64array", title: "Float64Array 视图", binary: true},
    {key: "uint32array", title: "Uint32Array 视图", binary: true},
    {key: "dataview", title: "DataView 视图", binary: true},
    {key: "int8array", title: "Int8Array 视图（含负值）", binary: true},
    {key: "blobEmpty", title: "空 Blob", binary: true},
    {key: "textLong", title: "4KB 文本", binary: false},
    {key: "utf8surrogate", title: "生僻字 / 代理对", binary: false},
    {key: "jsonUnicode", title: "含 unicode 的 JSON", binary: false},
];

/** binaryType：决定浏览器交给页面的二进制表示 */
export const BINARY_TYPES = ["blob", "arraybuffer"];

/** 服务端行为：剧本 + 判定所需的元信息 */
export const SERVER_BEHAVIORS = [
    {key: "echo", title: "逐条回显", script: {onMessage: [{type: "echo"}]}, expectsReply: true},
    {key: "echoFragment", title: "回显时分片", script: {onMessage: [{type: "echoFragment", parts: 3}]}, expectsReply: true},
    {
        key: "burst",
        title: "一次请求回 3 条",
        script: {onMessage: [
            {type: "reply", text: "burst-1"},
            {type: "reply", text: "burst-2", delay: 20},
            {type: "reply", text: "burst-3", delay: 40},
        ]},
        expectsReply: true,
    },
    {key: "silent", title: "不回包", script: {silent: true}, expectsReply: false},
    {key: "delayed", title: "延迟 120ms 回包", script: {onMessage: [{type: "echo", delay: 120}]}, expectsReply: true},
    {key: "closeAfterReply", title: "回包后关闭 4001", script: {onMessage: [{type: "echo"}, {type: "close", code: 4001, reason: "goat-close", delay: 30}]}, expectsReply: true},
    {key: "abortAfterReply", title: "回包后强断 TCP", script: {onMessage: [{type: "echo"}, {type: "abort", delay: 30}]}, expectsReply: true},
    {key: "rejectHandshake", title: "握手 403 拒绝", script: {reject: {status: 403, reason: "GoatForbidden"}}, expectsReply: false},
    {key: "ping", title: "下发 ping", script: {onOpen: [{type: "ping", text: "goat-ping"}], onMessage: [{type: "echo"}]}, expectsReply: true},
    {key: "openReply", title: "连上即主动下发", script: {onOpen: [{type: "reply", text: "welcome-goat"}], onMessage: [{type: "echo"}]}, expectsReply: true},
    {key: "fragmentBinary", title: "二进制分片下发", script: {onOpen: [{type: "fragment", binaryBase64: "AAECAwQFBgcICQ==", parts: 4, delay: 5}], onMessage: [{type: "echo"}]}, expectsReply: true},
    {key: "pingThenClose", title: "ping 后发 close(1000)", script: {onOpen: [{type: "ping", text: "p"}, {type: "close", code: 1000, reason: "goat-ping-close", delay: 5}]}, expectsReply: false},
    {key: "abortOnOpen", title: "连上即强断", script: {onOpen: [{type: "abort", delay: 10}]}, expectsReply: false},
    {key: "closeOnOpen", title: "连上即 close(1000)", script: {onOpen: [{type: "close", code: 1000, reason: "goat-onopen"}]}, expectsReply: false},
    {key: "replyBinary", title: "服务端主动发二进制", script: {onOpen: [{type: "reply", binaryBase64: "AAECAwQFBgc=", delay: 5}], onMessage: [{type: "echo"}]}, expectsReply: true},
    {key: "echoCloseImmediate", title: "回显后立刻 close(1001)", script: {onMessage: [{type: "echo"}, {type: "close", code: 1001, reason: "goat-going-away"}]}, expectsReply: true},
    {key: "echoAbortImmediate", title: "回显后立刻强断", script: {onMessage: [{type: "echo"}, {type: "abort"}]}, expectsReply: true},
    {key: "silentClose3000", title: "不回包，300ms 后 close(3000)", script: {onOpen: [{type: "close", code: 3000, reason: "goat-idle", delay: 300}]}, expectsReply: false},
    {key: "silentAbort300", title: "不回包，300ms 后强断", script: {onOpen: [{type: "abort", delay: 300}]}, expectsReply: false},
    {key: "rejectHandshake401", title: "握手 401 拒绝", script: {reject: {status: 401, reason: "GoatUnauthorized"}}, expectsReply: false},
    {key: "rejectHandshake500", title: "握手 500 拒绝", script: {reject: {status: 500, reason: "GoatServerError"}}, expectsReply: false},
    {key: "pingBurst3", title: "连发 3 个 ping", script: {onOpen: [{type: "ping", text: "p1"}, {type: "ping", text: "p2", delay: 10}, {type: "ping", text: "p3", delay: 20}], onMessage: [{type: "echo"}]}, expectsReply: true},
    {key: "doubleReply", title: "回显两次（两次回包）", script: {onMessage: [{type: "echo"}, {type: "echo", delay: 15}]}, expectsReply: true},
    {key: "replyNonce", title: "回包附带请求序号", script: {onMessage: [{type: "replyNonce"}]}, expectsReply: true},
];

/** 连接形态 */
export const CONNECTION_SHAPES = [
    {key: "single", title: "单连接"},
    {key: "two", title: "两条连接（同剧本）"},
    {key: "reconnect", title: "收到回包后关闭并重连"},
    {key: "immediate", title: "构造后立即 send"},
    {key: "sendOnOpen", title: "open 后 send"},
    {key: "sendOnOpenTwice", title: "open 后连发两条"},
    {key: "sendAfterOpen", title: "open 之后延迟再发"},
    {key: "twoMixed", title: "两条连接，第二条剧本不同"},
    {key: "pageClose", title: "页面收到回包后主动关闭"},
];

/** 协议协商 */
export const PROTOCOLS = [
    {key: "none", protocols: null, selected: null},
    {key: "single", protocols: "chat", selected: "chat"},
    // 页面声明 [chat, superchat]，服务端故意选第二个：
    // 「协商结果 ≠ 声明顺序第一项」是真实的，hook 必须跟随服务端的选择
    {key: "list", protocols: ["chat", "superchat"], selected: "superchat"},
];

/** 轮次（主连接发几条） */
export const VOLUMES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 25, 32, 40, 50, 64];

/** 每条消息之间的间隔（ms） */
export const PACES = [0, 1, 5, 15, 40, 100, 250, 500];

/** 第 2 轮起的载荷（与首轮载荷交叉，形成「每轮内容不同」的用例） */
export const MESSAGE_PAYLOADS = [
    "text", "json", "empty", "utf8cn", "arraybuffer", "blob",
    "uint8array", "binaryLarge", "textLong", "float64array", "jsonUnicode", "blobEmpty",
];

/** 页面额外行为：扰动 hook 与页面的观察面 */
export const PAGE_TRICKS = [
    {key: "none", title: "无额外行为"},
    {key: "listenerRemove", title: "收到一条后摘掉自己的监听器"},
    {key: "listenerReplace", title: "收到一条后替换 onmessage"},
    {key: "closeInHandler", title: "收到一条后主动 close(1000)"},
    {key: "throwInHandler", title: "handler 内抛异常"},
    {key: "bufferRead", title: "收到的 Blob 主动 arrayBuffer() 一次"},
    {key: "binaryTypeFlip", title: "收到二进制后切换 binaryType"},
    {key: "duplicateHeavy", title: "同一函数再注册一次监听器"},
    {key: "sendInHandler", title: "收到一条后在 handler 里再发一条"},
    {key: "reopenAfterClose", title: "关闭后立刻新建一条连接"},
    {key: "protoPollute", title: "在 WebSocket.prototype 上挂自定义属性"},
    {key: "symbolKey", title: "用 Symbol 作为事件名注册（无效监听）"},
    {key: "captureOnce", title: "capture 阶段 + once 监听"},
    {key: "nestedDispatch", title: "handler 里同步关闭再打开"},
    {key: "errorHookOff", title: "页面把 onerror 置 null"},
    {key: "jsonParseInHandler", title: "handler 里 JSON.parse 文本"},
];

/** 分片数：只对分片类服务端行为有意义；其余固定 na */
export const FRAGMENT_PARTS = ["na", "2", "3", "4", "5", "6", "8", "9", "12", "16", "20", "32", "64"];

// ─────────────────────────────────────────────────────────────
// 组合坐标：合法组合的枚举
// ─────────────────────────────────────────────────────────────

const REJECT_SERVERS = new Set(["rejectHandshake", "rejectHandshake401", "rejectHandshake500"]);
const FRAGMENT_SERVERS = new Set(["echoFragment", "fragmentBinary"]);

const SERVER_META = SERVER_BEHAVIORS.map(item => ({
    key: item.key,
    expectsReply: item.expectsReply,
    onMessage: Boolean(item.script?.onMessage),
    reject: Boolean(item.script?.reject),
}));

const SERVER_META_BY_KEY = Object.fromEntries(SERVER_META.map(item => [item.key, item]));

/**
 * 组合是否合法
 *
 * 只剔除「必然无法判定」的组合，保留刁钻但可判定的组合。
 * 例如：silent + 轮次 64（能判「一条都不回」）保留；
 * 握手拒绝 + 双连接（两条都不会 open，判不出信息）剔除。
 */
export function isComboValid(combo) {
    const meta = SERVER_META_BY_KEY[combo.server];
    if (!meta) {
        return false;
    }
    const shape = combo.shape;
    const send = combo.send;

    // ① CONNECTING 阶段的 send 只在 immediate 形态下发生
    if (shape === "immediate" ? send !== "beforeOpen" : send === "beforeOpen") {
        return false;
    }
    // ② afterClose 必须先有回包、再关闭，才能进入「关闭后尝试 send」
    if (send === "afterClose" && !meta.expectsReply) {
        return false;
    }
    // ③ 握手被拒绝：不会 open、不会协商子协议、不会有第二条连接
    if (meta.reject) {
        if (combo.protocol !== "none") {
            return false;
        }
        if (shape !== "single" && shape !== "immediate") {
            return false;
        }
    }
    // ④ immediate 形态下，页面唯一的那次 send 在 CONNECTING 阶段被浏览器拒绝，
    //    服务端永远收不到 client-message。因此「靠收到消息才动作」的服务端剧本
    //    在这里不会触发；silent 与 reject 两种仍然自洽（前者本来就不回包，
    //    后者连握手都拒绝）。
    if (shape === "immediate" && meta.onMessage && combo.server !== "silent") {
        return false;
    }
    // ⑤ 依赖「收到一条回包才动作」的形态与扰动
    if ((shape === "reconnect" || shape === "pageClose" || shape === "twoMixed") && !meta.expectsReply) {
        return false;
    }
    if (combo.trick === "closeInHandler" && !meta.expectsReply) {
        return false;
    }
    // ⑥ 分片数只对分片类行为有意义
    if (FRAGMENT_SERVERS.has(combo.server) ? combo.parts === "na" : combo.parts !== "na") {
        return false;
    }
    // ⑦ 二进制读扰动需要服务端真的会主动发二进制
    if ((combo.trick === "bufferRead" || combo.trick === "binaryTypeFlip")
        && combo.server !== "replyBinary" && combo.server !== "fragmentBinary") {
        return false;
    }
    return true;
}

/**
 * 枚举合法组合
 *
 * 顺序固定（嵌套循环的顺序就是 rank 顺序），**发布后不可重排**：
 * 重排会让同一批 id 指向不同的 case。
 */
function enumerateCombos() {
    const combos = [];
    for (const shape of CONNECTION_SHAPES) {
        for (const send of SEND_PATHS) {
            // 与 isComboValid ① 保持同构，提前跳过提升枚举速度
            if (shape.key === "immediate" ? send.key !== "beforeOpen" : send.key === "beforeOpen") {
                continue;
            }
            for (const server of SERVER_BEHAVIORS) {
                for (const protocol of PROTOCOLS) {
                    for (const trick of PAGE_TRICKS) {
                        for (const parts of FRAGMENT_PARTS) {
                            const combo = {
                                shape: shape.key,
                                send: send.key,
                                server: server.key,
                                protocol: protocol.key,
                                trick: trick.key,
                                parts,
                            };
                            if (isComboValid(combo)) {
                                combos.push(combo);
                            }
                        }
                    }
                }
            }
        }
    }
    return combos;
}

/** 组合表（模块级只算一次；纯数据，不依赖外部状态） */
export const COMBOS = enumerateCombos();

/** 组合键 → rank */
export const COMBO_INDEX = new Map(COMBOS.map((item, index) => [
    [item.shape, item.send, item.server, item.protocol, item.trick, item.parts].join("|"),
    index,
]));

export const COMBO_COUNT = COMBOS.length;

// ─────────────────────────────────────────────────────────────
// 自由坐标
// ─────────────────────────────────────────────────────────────

/** 文本载荷只有 blob 一种表示；二进制载荷两种表示都合法 */
const TRANSPORT_CODES = [];
for (let payloadIndex = 0; payloadIndex < PAYLOADS.length; payloadIndex++) {
    const choices = PAYLOADS[payloadIndex].binary ? BINARY_TYPES : ["blob"];
    for (const binaryType of choices) {
        TRANSPORT_CODES.push({
            payloadIndex,
            binaryIndex: BINARY_TYPES.indexOf(binaryType),
        });
    }
}
const TRANSPORT_SIZE = TRANSPORT_CODES.length;

/**
 * 轮次参数：轮次 × 节奏 × 每轮载荷
 *
 * 约束：轮次为 1 时「节奏」与「第 2 轮载荷」都不影响行为，因此只有一种坐标。
 * 否则会出现大量行为完全相同的「不同 case」——那是注水，不是覆盖。
 */
const BURST_SIZE = 1 + (VOLUMES.length - 1) * PACES.length * MESSAGE_PAYLOADS.length;

export function burstCode(volumeIndex, paceIndex, messagePayloadIndex) {
    if (volumeIndex === 0) {
        return 0;
    }
    return 1 + ((volumeIndex - 1) * PACES.length + paceIndex) * MESSAGE_PAYLOADS.length + messagePayloadIndex;
}

export function burstOf(code) {
    if (code === 0) {
        return {volumeIndex: 0, paceIndex: 0, messagePayloadIndex: 0};
    }
    const rest = code - 1;
    const volumeIndex = Math.floor(rest / (PACES.length * MESSAGE_PAYLOADS.length)) + 1;
    const within = rest % (PACES.length * MESSAGE_PAYLOADS.length);
    return {
        volumeIndex,
        paceIndex: Math.floor(within / MESSAGE_PAYLOADS.length),
        messagePayloadIndex: within % MESSAGE_PAYLOADS.length,
    };
}

/** 自由坐标总数 */
export const FREE_SIZE = RECEIVE_PATHS.length * TRANSPORT_SIZE * BURST_SIZE;

/** 空间总额 —— 每个坐标都是一条互不相同的 case */
export const SPACE_SIZE = COMBO_COUNT * FREE_SIZE;

// ─────────────────────────────────────────────────────────────
// 索引 ↔ 坐标
// ─────────────────────────────────────────────────────────────

/**
 * 索引 → 完整维度
 *
 * @param {number} index [0, SPACE_SIZE)
 * @returns {object|null} 越界返回 null
 */
export function decode(index) {
    const value = Number(index);
    if (!Number.isInteger(value) || value < 0 || value >= SPACE_SIZE) {
        return null;
    }
    const comboRank = Math.floor(value / FREE_SIZE);
    let rest = value % FREE_SIZE;

    const combo = COMBOS[comboRank];
    if (!combo) {
        return null;
    }

    const receiveIndex = rest % RECEIVE_PATHS.length;
    rest = Math.floor(rest / RECEIVE_PATHS.length);

    const transport = TRANSPORT_CODES[rest % TRANSPORT_SIZE];
    rest = Math.floor(rest / TRANSPORT_SIZE);

    const burst = burstOf(rest);

    return {
        shape: combo.shape,
        send: combo.send,
        server: combo.server,
        protocol: combo.protocol,
        pageTrick: combo.trick,
        parts: combo.parts,
        receive: RECEIVE_PATHS[receiveIndex].key,
        payload: PAYLOADS[transport.payloadIndex].key,
        binaryType: BINARY_TYPES[transport.binaryIndex],
        volume: VOLUMES[burst.volumeIndex],
        pace: PACES[burst.paceIndex],
        messagePayload: MESSAGE_PAYLOADS[burst.messagePayloadIndex],
    };
}

/**
 * 完整维度 → 索引（decode 的逆）
 *
 * 用于「复现某条 case」「由维度造 id」；也是双射测试的抓手。
 * 不合法的维度组合返回 null，而不是抛异常 —— 它和「越界」是同一类问题。
 */
export function encode(dimensions = {}) {
    const combo = {
        shape: dimensions.shape ?? CONNECTION_SHAPES[0].key,
        send: dimensions.send ?? SEND_PATHS[0].key,
        server: dimensions.server ?? SERVER_BEHAVIORS[0].key,
        protocol: dimensions.protocol ?? PROTOCOLS[0].key,
        trick: dimensions.pageTrick ?? PAGE_TRICKS[0].key,
        parts: dimensions.parts ?? FRAGMENT_PARTS[0],
    };
    // 只在出现 beforeOpen 时才校验它对形态的约束；其它形态默认 send 合法。
    if (!isComboValid(combo)) {
        return null;
    }
    const comboRank = COMBO_INDEX.get(
        [combo.shape, combo.send, combo.server, combo.protocol, combo.trick, combo.parts].join("|"),
    );
    if (comboRank === undefined) {
        return null;
    }

    const payloadKey = dimensions.payload ?? PAYLOADS[0].key;
    const payloadIndex = PAYLOADS.findIndex(item => item.key === payloadKey);
    if (payloadIndex < 0) {
        return null;
    }
    const binaryType = dimensions.binaryType ?? BINARY_TYPES[0];
    const transportCode = TRANSPORT_CODES.findIndex(item =>
        item.payloadIndex === payloadIndex
        && BINARY_TYPES[item.binaryIndex] === binaryType);
    if (transportCode < 0) {
        return null;
    }

    const receiveKey = dimensions.receive ?? RECEIVE_PATHS[0].key;
    const receiveIndex = RECEIVE_PATHS.findIndex(item => item.key === receiveKey);
    if (receiveIndex < 0) {
        return null;
    }

    const volume = String(dimensions.volume ?? VOLUMES[0]);
    const volumeIndex = VOLUMES.findIndex(item => String(item) === volume);
    if (volumeIndex < 0) {
        return null;
    }
    const paceIndex = volumeIndex === 0
        ? 0
        : PACES.findIndex(item => String(item) === String(dimensions.pace ?? PACES[0]));
    const messagePayloadIndex = volumeIndex === 0
        ? 0
        : MESSAGE_PAYLOADS.indexOf(String(dimensions.messagePayload ?? MESSAGE_PAYLOADS[0]));
    if (paceIndex < 0 || messagePayloadIndex < 0) {
        return null;
    }

    const freeIndex = receiveIndex
        + RECEIVE_PATHS.length * (transportCode
            + TRANSPORT_SIZE * burstCode(volumeIndex, paceIndex, messagePayloadIndex));

    return comboRank * FREE_SIZE + freeIndex;
}

// ─────────────────────────────────────────────────────────────
// 查找与展示
// ─────────────────────────────────────────────────────────────

export function payloadOf(key) {
    return PAYLOADS.find(item => item.key === key) ?? PAYLOADS[0];
}

export function serverOf(key) {
    return SERVER_BEHAVIORS.find(item => item.key === key) ?? SERVER_BEHAVIORS[0];
}

export function shapeOf(key) {
    return CONNECTION_SHAPES.find(item => item.key === key) ?? CONNECTION_SHAPES[0];
}

export function protocolOf(key) {
    return PROTOCOLS.find(item => item.key === key) ?? PROTOCOLS[0];
}

export function trickOf(key) {
    return PAGE_TRICKS.find(item => item.key === key) ?? PAGE_TRICKS[0];
}

/** 千分位 */
export function formatCount(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 维度取值表：维度名 → 全部取值（测试与报告都按它检查覆盖） */
export const AXIS_VALUES = {
    shape: CONNECTION_SHAPES.map(item => item.key),
    send: SEND_PATHS.map(item => item.key),
    server: SERVER_BEHAVIORS.map(item => item.key),
    protocol: PROTOCOLS.map(item => item.key),
    pageTrick: PAGE_TRICKS.map(item => item.key),
    parts: [...FRAGMENT_PARTS],
    receive: RECEIVE_PATHS.map(item => item.key),
    payload: PAYLOADS.map(item => item.key),
    binaryType: [...BINARY_TYPES],
    volume: VOLUMES.map(String),
    pace: PACES.map(String),
    messagePayload: [...MESSAGE_PAYLOADS],
};

/** 维度清单（报告/manifest 用） */
export function axisSummary() {
    return [
        {key: "receive", title: "接收路径", values: RECEIVE_PATHS.map(item => item.key)},
        {key: "send", title: "发送路径", values: SEND_PATHS.map(item => item.key)},
        {key: "payload", title: "首轮载荷", values: PAYLOADS.map(item => item.key)},
        {key: "binaryType", title: "binaryType", values: [...BINARY_TYPES]},
        {key: "server", title: "服务端行为", values: SERVER_BEHAVIORS.map(item => item.key)},
        {key: "shape", title: "连接形态", values: CONNECTION_SHAPES.map(item => item.key)},
        {key: "protocol", title: "协议", values: PROTOCOLS.map(item => item.key)},
        {key: "volume", title: "轮次", values: VOLUMES.map(String)},
        {key: "pace", title: "节奏 ms", values: PACES.map(String)},
        {key: "messagePayload", title: "每轮载荷", values: [...MESSAGE_PAYLOADS]},
        {key: "pageTrick", title: "页面扰动", values: PAGE_TRICKS.map(item => item.key)},
        {key: "parts", title: "分片数", values: [...FRAGMENT_PARTS]},
    ];
}

/** 空间规模报告 */
export function spaceStats() {
    return {
        combos: COMBO_COUNT,
        transport: TRANSPORT_SIZE,
        burst: BURST_SIZE,
        free: FREE_SIZE,
        space: SPACE_SIZE,
        spaceText: formatCount(SPACE_SIZE),
        axes: axisSummary().map(item => ({...item, size: item.values.length})),
    };
}

/** 兼容旧命名：验证器把这份数据结构当作「空间」 */
export const MASTER_SPACE = {
    combos: COMBOS,
    servers: Object.fromEntries(SERVER_BEHAVIORS.map(item => [item.key, item])),
    shapes: Object.fromEntries(CONNECTION_SHAPES.map(item => [item.key, item])),
    payloads: Object.fromEntries(PAYLOADS.map(item => [item.key, item])),
    size: SPACE_SIZE,
};
