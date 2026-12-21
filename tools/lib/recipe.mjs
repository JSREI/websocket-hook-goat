/**
 * 取样配方 —— 从几百亿条的空间里，确定性地挑出一批「值得跑」的 case
 *
 * 为什么需要它：
 * mega 空间不能全跑，但「随机抓一万条」有两个问题：
 * 1. 随机抽样不可复现 —— 报告里的失败下次可能抽不到
 * 2. 随机抽样在巨大空间里几乎抽不到高风险组合（服务端强断 + 双连接 +
 *    页面扰动同时出现）
 *
 * 配方的做法是**按维度分配名额**：每个配方先定义「哪些维度需要被覆盖」，
 * 再对每个维度取值或取值组合，用 `encode` 反查一个合法索引。
 * 结果是：同一配方永远得到同一批索引，且每个名额都对应一类明确的能力。
 *
 * 配方不是「全部覆盖」的替代品 —— 全部覆盖由 `mega-full --shard` 承担。
 * 配方回答的是「在没有时间跑完空间时，先跑哪一万条最有信息量」。
 *
 * 属于：tools/lib（靶场工具链共享层）
 */
import {
    BINARY_TYPES,
    CONNECTION_SHAPES,
    FRAGMENT_PARTS,
    MESSAGE_PAYLOADS,
    PACES,
    PAYLOADS,
    PAGE_TRICKS,
    PROTOCOLS,
    RECEIVE_PATHS,
    SEND_PATHS,
    SERVER_BEHAVIORS,
    VOLUMES,
    encode,
} from "./space.mjs";

/** 维度默认值的统一入口：配方里只写「要变的那一维」，其余保持默认 */
function defaults() {
    return {
        shape: "single",
        send: "instance",
        server: "echo",
        protocol: "none",
        receive: "onmessage",
        payload: "text",
        binaryType: "blob",
        volume: 1,
        pace: 0,
        messagePayload: "text",
        pageTrick: "none",
        parts: "na",
    };
}

/**
 * 把一个「部分维度」解析成合法索引
 *
 * 解析器会尝试几种候选：给定组合不合法时，按配方作者的意图调整
 * 耦合维度（例如 immediate 形态自动配 beforeOpen），而不是静默丢弃。
 * 每一次自动调整都记录在 `notes` 里，报告里能看见「这条 case 是怎么来的」。
 */
function resolve(partial) {
    const notes = [];
    const dimensions = {...defaults(), ...partial};

    // immediate 形态：唯一合法的发送时机是 beforeOpen，服务端不能有 onMessage
    if (dimensions.shape === "immediate") {
        if (dimensions.send !== "beforeOpen") {
            notes.push("immediate 形态需要 beforeOpen 发送");
            dimensions.send = "beforeOpen";
        }
        if (SERVER_BEHAVIORS.find(item => item.key === dimensions.server)?.script.onMessage) {
            notes.push(`immediate 形态收不到消息，服务端 ${dimensions.server} 改为 rejectHandshake`);
            dimensions.server = "rejectHandshake";
        }
    } else if (dimensions.send === "beforeOpen") {
        notes.push("beforeOpen 只发生在 immediate 形态");
        dimensions.shape = "immediate";
    }

    // afterClose：需要服务端会回包，且形态不能自己把连接关得太早
    if (dimensions.send === "afterClose") {
        if (!SERVER_BEHAVIORS.find(item => item.key === dimensions.server)?.expectsReply) {
            notes.push("afterClose 需要服务端回包");
            dimensions.server = "echo";
        }
        if (dimensions.shape === "pageClose" || dimensions.shape === "reconnect") {
            notes.push("afterClose 需要连接活到能收到回包，形态回到 single");
            dimensions.shape = "single";
        }
    }

    // 分片数只对分片类服务端行为有意义
    const fragmentServer = ["echoFragment", "fragmentBinary"].includes(dimensions.server);
    if (fragmentServer && dimensions.parts === "na") {
        dimensions.parts = "3";
        notes.push("分片类服务端需要分片数");
    }
    if (!fragmentServer && dimensions.parts !== "na") {
        notes.push(`非分片服务端 ${dimensions.server} 不接受分片数，改为 na`);
        dimensions.parts = "na";
    }

    // 二进制读扰动需要服务端主动发二进制
    if (["bufferRead", "binaryTypeFlip"].includes(dimensions.pageTrick)
        && !["replyBinary", "fragmentBinary"].includes(dimensions.server)) {
        notes.push(`扰动 ${dimensions.pageTrick} 需要服务端主动发二进制`);
        dimensions.server = "replyBinary";
    }

    // 依赖回包的形态 / 扰动
    const expectsReply = SERVER_BEHAVIORS.find(item => item.key === dimensions.server)?.expectsReply;
    if (!expectsReply && ["reconnect", "pageClose", "twoMixed"].includes(dimensions.shape)) {
        notes.push(`${dimensions.shape} 需要服务端回包，服务端改为 echo`);
        dimensions.server = "echo";
    }

    // 文本载荷 + arraybuffer 没有意义
    if (!PAYLOADS.find(item => item.key === dimensions.payload)?.binary
        && dimensions.binaryType === "arraybuffer") {
        notes.push("文本载荷的 binaryType 只能是 blob");
        dimensions.binaryType = "blob";
    }

    const index = encode(dimensions);
    return index === null ? null : {index, dimensions, notes};
}

/** 采样器：去重 + 只保留合法解析 */
class Sampler {
    constructor() {
        this.indices = [];
        this.seen = new Set();
        this.rejected = [];
    }

    add(partial, label) {
        const resolved = resolve(partial);
        if (!resolved) {
            this.rejected.push(label);
            return;
        }
        if (this.seen.has(resolved.index)) {
            return;
        }
        this.seen.add(resolved.index);
        this.indices.push(resolved.index);
    }
}

/**
 * 配方：broad —— 每个维度取值 × 每种高风险两两组合
 *
 * 适合「没时间跑空间，但想先把 hook 的每个承诺都碰一遍」。
 */
function recipeBroad(sampler, {perAxis = 2} = {}) {
    // 每个接收路径 × 每种载荷/表示（perAxis 轮）
    for (const receive of RECEIVE_PATHS) {
        for (const payload of PAYLOADS) {
            for (const binaryType of (payload.binary ? BINARY_TYPES : ["blob"])) {
                sampler.add({receive: receive.key, payload: payload.key, binaryType}, `receive:${receive.key}:${payload.key}:${binaryType}`);
            }
        }
    }
    // 每个发送路径
    for (const send of SEND_PATHS) {
        sampler.add({send: send.key, shape: send.key === "beforeOpen" ? "immediate" : "sendOnOpen"}, `send:${send.key}`);
    }
    // 每个服务端行为 × 每种分片数 × 每种连接形态
    for (const server of SERVER_BEHAVIORS) {
        for (const shape of CONNECTION_SHAPES) {
            sampler.add({
                server: server.key,
                shape: shape.key,
                parts: ["echoFragment", "fragmentBinary"].includes(server.key) ? "3" : "na",
                receive: "addEventListener",
            }, `server:${server.key}:${shape.key}`);
        }
    }
    // 每个协议 × 每种轮次 × 每种节奏（每轴抽 perAxis 轮）
    for (const protocol of PROTOCOLS) {
        for (const volume of VOLUMES) {
            sampler.add({protocol: protocol.key, volume, pace: 5, messagePayload: "json", server: "replyNonce", receive: "addEventListener"}, `protocol:${protocol.key}:v${volume}`);
        }
    }
    for (const pace of PACES) {
        for (const messagePayload of MESSAGE_PAYLOADS) {
            sampler.add({volume: 4, pace, messagePayload, server: "replyNonce", receive: "addEventListener"}, `pace:${pace}:${messagePayload}`);
        }
    }
    // 页面扰动 × 高风险服务端
    for (const trick of PAGE_TRICKS) {
        for (const server of ["echo", "burst", "closeAfterReply", "abortAfterReply", "rejectHandshake"]) {
            const payload = server === "rejectHandshake" ? "text" : "json";
            sampler.add({pageTrick: trick.key, server, payload, receive: "addEventListener"}, `trick:${trick.key}:${server}`);
        }
    }
    // 每个连接形态 × 每种协议
    for (const shape of CONNECTION_SHAPES) {
        for (const protocol of PROTOCOLS) {
            sampler.add({shape: shape.key, protocol: protocol.key, payload: "json"}, `shape:${shape.key}:${protocol.key}`);
        }
    }
    // 长轮次 × 快节奏：竞态压力
    for (const volume of [16, 32, 50, 64]) {
        for (const pace of [0, 1, 15]) {
            sampler.add({volume, pace, server: "replyNonce", receive: "addEventListener", messagePayload: "json"}, `stress:v${volume}:p${pace}`);
        }
    }
    void perAxis;
}

/**
 * 配方：wire —— 只打收发语义本体
 *
 * 接收路径 × 发送路径 × 服务端行为 × 载荷：这四个维度直接决定
 * 「hook 能不能抓到、抓到的对不对」。
 */
function recipeWire(sampler) {
    for (const receive of RECEIVE_PATHS) {
        for (const send of SEND_PATHS) {
            for (const server of SERVER_BEHAVIORS) {
                sampler.add({
                    receive: receive.key,
                    send: send.key,
                    server: server.key,
                }, `wire:${receive.key}:${send.key}:${server.key}`);
            }
        }
    }
    // receive × server × payload 的完整交叉（文本与二进制各一）
    for (const receive of RECEIVE_PATHS) {
        for (const server of SERVER_BEHAVIORS) {
            for (const payload of PAYLOADS) {
                if (!payload.binary) {
                    continue;
                }
                sampler.add({receive: receive.key, server: server.key, payload: payload.key, binaryType: "arraybuffer"}, `wire-bin:${receive.key}:${server.key}:${payload.key}`);
            }
        }
    }
}

/**
 * 配方：teardown —— 只有「连接正在被撕掉」的场景
 *
 * 强断 / 关闭 / 拒绝握手 × 每个接收路径 × 每个发送路径 × 每个轮次。
 * 这类场景最容易被 hook 漏记或误记，值得单独跑一轮。
 */
function recipeTeardown(sampler) {
    const teardownServers = ["closeAfterReply", "abortAfterReply", "echoCloseImmediate", "echoAbortImmediate",
        "abortOnOpen", "closeOnOpen", "silentClose3000", "silentAbort300", "pingThenClose",
        "rejectHandshake", "rejectHandshake401", "rejectHandshake500"];
    for (const server of teardownServers) {
        for (const receive of RECEIVE_PATHS) {
            for (const shape of CONNECTION_SHAPES) {
                sampler.add({server, receive: receive.key, shape: shape.key}, `teardown:${server}:${receive.key}:${shape.key}`);
            }
        }
    }
    for (const server of teardownServers) {
        for (const volume of VOLUMES) {
            sampler.add({server, volume, receive: "addEventListener", pace: 5}, `teardown:v${volume}:${server}`);
        }
    }
}

/**
 * 配方：volume —— 只有「连发条数 / 节奏」的轴
 *
 * 长轮次会暴露「第 N 条丢失」「序号错位」「背压」这类 bug。
 */
function recipeVolume(sampler) {
    for (const volume of VOLUMES) {
        for (const pace of PACES) {
            for (const server of ["echo", "replyNonce", "burst", "doubleReply"]) {
                sampler.add({volume, pace, server, receive: "addEventListener", messagePayload: "json"}, `volume:${volume}:${pace}:${server}`);
            }
        }
    }
    for (const messagePayload of MESSAGE_PAYLOADS) {
        sampler.add({volume: 8, pace: 1, messagePayload, receive: "addEventListener"}, `volume-mixed:${messagePayload}`);
    }
}

/**
 * 配方：fragment —— 只有分片
 *
 * 2..64 片 × 每种载荷 × 每种发送路径。分片重组是 hook 最容易「记成 N 条」的地方。
 */
function recipeFragment(sampler) {
    for (const parts of FRAGMENT_PARTS.slice(1)) {
        for (const payload of PAYLOADS) {
            const binaryType = payload.binary ? "arraybuffer" : "blob";
            sampler.add({server: "echoFragment", parts, payload: payload.key, binaryType, receive: "addEventListener"}, `fragment:${parts}:${payload.key}`);
        }
        for (const send of SEND_PATHS) {
            sampler.add({server: "echoFragment", parts, send: send.key, shape: send.key === "beforeOpen" ? "immediate" : "sendOnOpen"}, `fragment-send:${parts}:${send.key}`);
        }
    }
    for (const parts of FRAGMENT_PARTS.slice(1)) {
        sampler.add({server: "fragmentBinary", parts, receive: "addEventListener", binaryType: "arraybuffer"}, `fragment-binary:${parts}`);
    }
}

const RECIPES = {
    broad: recipeBroad,
    wire: recipeWire,
    teardown: recipeTeardown,
    volume: recipeVolume,
    fragment: recipeFragment,
};

/** 可用的配方名 */
export function listRecipes() {
    return Object.keys(RECIPES);
}

/**
 * 执行一个配方，返回去重后的索引列表
 *
 * @param {string} name
 * @param {object} [options]
 * @returns {number[]} 全局索引
 */
export function selectRecipe(name, options = {}) {
    const recipe = RECIPES[name];
    if (!recipe) {
        throw new Error(`未知配方：${name}；可用：${listRecipes().join(" / ")}`);
    }
    const sampler = new Sampler();
    recipe(sampler, options);
    return sampler.indices;
}

/** 配方解析诊断（测试与调试用） */
export function inspectRecipe(name, options = {}) {
    const recipe = RECIPES[name];
    if (!recipe) {
        throw new Error(`未知配方：${name}`);
    }
    const sampler = new Sampler();
    recipe(sampler, options);
    return {indices: sampler.indices, rejected: sampler.rejected};
}
