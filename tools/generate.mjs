/**
 * 生成器 —— 把 standard 档（可提交的目录）与 mega 档（不可物化的空间）连起来
 *
 * 两种档位，两种存在形式：
 *
 * 1. **standard**：几百条，物化成 `cases/catalog-standard.json`。
 *    为什么物化：它要进仓库、被 diff、被别的工具读取；规模也允许。
 *    它由「每个人一次」的显式组合列表驱动（见 `STANDARD_PLAN`）。
 *
 * 2. **mega**：几百亿条，**不物化**。`tools/lib/space.mjs` 定义坐标轴，
 *    `server/case-space.mjs` 把索引解成 case。目录在这里只产出：
 *    - 空间规模与维度清单（`cases/manifest.md`）
 *    - 每个维度的「代表性索引」（`cases/anchors.json`），用于定点回归
 *    这样仓库体积与空间大小完全解耦。
 *
 * 用法：
 *   node tools/generate.mjs            生成 standard 目录 + manifest + anchors
 *   node tools/generate.mjs --count    只打印规模
 *   node tools/generate.mjs --describe 0 20   打印空间里前 20 条 case
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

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
    encode as encodeDimensions,
    spaceStats,
} from "./lib/space.mjs";
import { buildCase, describeRange, megaIdOf } from "../server/case-space.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CASES_DIR = path.join(ROOT, "cases");
const HARD_DIR = path.join(CASES_DIR, "hard");
const STANDARD_CATALOG = path.join(CASES_DIR, "catalog-standard.json");
const ANCHORS = path.join(CASES_DIR, "anchors.json");
const MANIFEST = path.join(CASES_DIR, "manifest.md");

const SEND_KEYS = SEND_PATHS.map(item => item.key);
const SERVER_KEYS = SERVER_BEHAVIORS.map(item => item.key);

/** 取一个维度取值（按 key），找不到直接报错：配置写错时不该静默降级 */
function pick(list, key) {
    const item = list.find(entry => (typeof entry === "string" ? entry : entry.key) === key);
    if (!item) {
        throw new Error(`维度没有取值：${key}`);
    }
    return item;
}

function base(overrides = {}) {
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
        group: "standard",
        ...overrides,
    };
}

/**
 * standard 档的显式组合
 *
 * 为什么是手挑而不是叉积：standard 要能在一两分钟内跑完，
 * 它的职责是「每个维度至少一次 + 高风险两两组合」，不是覆盖全部组合。
 * 全组合由 mega 档承担。
 */
function buildStandardPlan() {
    const plan = [];

    // ① 接收路径 × 载荷/表示：录制正确性核心
    for (const receive of RECEIVE_PATHS) {
        for (const payload of PAYLOADS) {
            for (const binaryType of BINARY_TYPES) {
                if (!payload.binary && binaryType === "arraybuffer") {
                    continue;
                }
                plan.push(base({receive: receive.key, payload: payload.key, binaryType, group: "receive"}));
            }
        }
    }

    // ② 发送路径 × 载荷：实例 / 原型 / 非法时机 / 异步时机
    for (const send of SEND_PATHS) {
        for (const payload of ["text", "json", "arraybuffer", "blob"]) {
            const overrides = {send: send.key, payload, binaryType: pick(PAYLOADS, payload).binary ? "arraybuffer" : "blob", group: "send"};
            if (send.key === "beforeOpen") {
                // CONNECTING 阶段 send 只在 immediate 形态发生。
                // 服务端配 echo（能连上、会回包），这样「伪造一条 send」
                // 在断言上可观测：hook 多出 1 条，服务端实收仍是 0。
                overrides.shape = "immediate";
                overrides.server = "silent";
            } else if (send.key === "afterClose") {
                overrides.volume = 1;
            } else {
                overrides.volume = 2;
                overrides.pace = 5;
            }
            plan.push(base(overrides));
        }
    }

    // ③ 服务端行为 × 分片数 × 载荷
    for (const server of SERVER_BEHAVIORS) {
        for (const payload of PAYLOADS) {
            const parts = ["echoFragment", "fragmentBinary"].includes(server.key) ? "3" : "na";
            plan.push(base({server: server.key, payload: payload.key, binaryType: payload.binary ? "arraybuffer" : "blob", parts, receive: "addEventListener", group: "server"}));
        }
    }
    for (const parts of FRAGMENT_PARTS.slice(1)) {
        plan.push(base({server: "echoFragment", parts, payload: "text", receive: "addEventListener", group: "fragment"}));
    }

    // ④ 连接形态 × 接收路径
    for (const shape of CONNECTION_SHAPES) {
        for (const receive of RECEIVE_PATHS) {
            // immediate 是「构造即发」形态：它的 send 只能是 beforeOpen，
            // 且服务端收不到消息。单独成组，不和普通形态混在一起。
            if (shape.key === "immediate") {
                plan.push(base({shape: "immediate", send: "beforeOpen", server: "silent", receive: receive.key, payload: "text", group: "shape"}));
                continue;
            }
            plan.push(base({shape: shape.key, receive: receive.key, payload: "json", group: "shape"}));
        }
    }

    // ⑤ 协议 × 连接形态（协商结果必须进快照）
    for (const protocol of PROTOCOLS) {
        for (const shape of ["single", "two"]) {
            plan.push(base({protocol: protocol.key, shape, payload: "json", group: "protocol"}));
        }
    }

    // ⑥ 轮次 × 节奏 × 每轮载荷（长连发与慢节奏是竞态高发区）
    for (const volume of VOLUMES) {
        for (const pace of PACES) {
            plan.push(base({volume, pace, messagePayload: "json", receive: "addEventListener", server: "replyNonce", group: "burst"}));
        }
    }
    for (const messagePayload of MESSAGE_PAYLOADS) {
        plan.push(base({volume: 3, pace: 5, messagePayload, receive: "addEventListener", group: "burst"}));
    }

    // ⑦ 页面扰动 × 服务端行为（扰动必须发生在「能收到消息」的场景里）
    for (const trick of PAGE_TRICKS) {
        if (trick.key === "none") {
            continue;
        }
        const server = ["bufferRead", "binaryTypeFlip"].includes(trick.key) ? "replyBinary" : "echo";
        plan.push(base({pageTrick: trick.key, server, payload: server === "replyBinary" ? "blob" : "text", binaryType: server === "replyBinary" ? "arraybuffer" : "blob", receive: "addEventListener", group: "trick"}));
    }

    // ⑧ 高风险两两组合：接收路径 × 拆连类服务端行为
    for (const receive of RECEIVE_PATHS) {
        for (const server of ["closeAfterReply", "abortAfterReply", "echoCloseImmediate", "echoAbortImmediate", "rejectHandshake"]) {
            plan.push(base({receive: receive.key, server, payload: "text", group: "edge"}));
        }
    }

    // ⑨ 异常在 handler 里：页面自身出错时 hook 仍要录到
    for (const trick of ["throwInHandler", "jsonParseInHandler", "listenerRemove", "listenerReplace"]) {
        for (const server of ["echo", "burst"]) {
            plan.push(base({pageTrick: trick, server, payload: "json", receive: "addEventListener", group: "edge"}));
        }
    }

    return plan;
}

/** 稳定 id：维度键拼接（standard 档） */
export function caseIdOf(spec) {
    return [
        spec.group,
        spec.receive,
        spec.send,
        spec.payload,
        spec.binaryType,
        spec.server,
        spec.shape,
        spec.protocol,
        "v" + spec.volume,
        "p" + spec.pace,
        "m" + spec.messagePayload,
        "t" + spec.pageTrick,
        "f" + spec.parts,
    ].join("-")
        .replace(/[^a-z0-9-]/gi, "-")
        .toLowerCase();
}

/** 由维度机械推导的期望 */
function expectOf(dimensions) {
    const rejected = Boolean(pick(SERVER_BEHAVIORS, dimensions.server).script.reject);
    const protocol = rejected ? null : pick(PROTOCOLS, dimensions.protocol).selected;
    return {
        connection: {protocol},
        page: {open: !rejected},
        dimensions: {...dimensions},
    };
}

/** 组合 → 一条 standard case（纯数据） */
function toCase(dimensions) {
    const id = caseIdOf(dimensions);
    const server = pick(SERVER_BEHAVIORS, dimensions.server);
    const shape = pick(CONNECTION_SHAPES, dimensions.shape);
    const payload = pick(PAYLOADS, dimensions.payload);
    const script = structuredClone(server.script);
    if (dimensions.parts !== "na") {
        for (const action of script.onMessage ?? []) {
            if (action.type === "echoFragment") {
                action.parts = Number(dimensions.parts);
            }
        }
        for (const action of script.onOpen ?? []) {
            if (action.type === "fragment") {
                action.parts = Number(dimensions.parts);
            }
        }
    }
    const spec = {
        receive: dimensions.receive,
        send: dimensions.send,
        payload: dimensions.payload,
        binaryType: dimensions.binaryType,
        server: dimensions.server,
        shape: dimensions.shape,
        protocol: dimensions.protocol,
        volume: dimensions.volume,
        pace: dimensions.pace,
        messagePayload: dimensions.messagePayload,
        pageTrick: dimensions.pageTrick,
        parts: dimensions.parts,
    };
    return {
        id,
        title: `${shape.title} × ${server.title} × ${payload.title}`,
        summary: `receive=${dimensions.receive}；send=${dimensions.send}；binaryType=${dimensions.binaryType}；轮次=${dimensions.volume}`,
        group: dimensions.group,
        generated: true,
        tier: "standard",
        // 覆盖页面兜底（volume × pace + 3000）+ 回包观察窗口
        waitMs: 3600 + Number(dimensions.volume) * Number(dimensions.pace)
            + (dimensions.server === "delayed" ? 1200 : 400),
        settleMs: 400,
        spec,
        script,
        expect: expectOf(dimensions),
        srcDimensions: dimensions,
    };
}

/**
 * 读硬案例
 *
 * 硬案例是 `.mjs`，默认导出一个 case 描述：必须有 `id`、`spec`，
 * 可选 `pageCode` 与 `check()`（断言函数只能从源文件重新挂载，
 * 因为目录 JSON 会把函数丢掉）。
 */
async function loadHardCases() {
    if (!fs.existsSync(HARD_DIR)) {
        return [];
    }
    const files = fs.readdirSync(HARD_DIR).filter(name => name.endsWith(".mjs") && !name.startsWith("_"));
    const cases = [];
    for (const file of files) {
        const module = await import(url.pathToFileURL(path.join(HARD_DIR, file)).href);
        const def = module.default;
        if (!def || !def.id) {
            throw new Error(`硬案例 ${file} 必须默认导出一个带 id 的 case 描述`);
        }
        cases.push({
            tier: "standard",
            // 硬案例不属于生成器的任何维度组；显式给一个组名，
            // 让报告、能力矩阵与覆盖率都能按组归类，而不是落到 undefined
            group: def.group ?? "hard",
            waitMs: 3000,
            settleMs: 500,
            ...def,
            hard: true,
            source: `cases/hard/${file}`,
        });
    }
    return cases;
}

/** 合并生成案例与硬案例，产出 standard 目录 */
function buildCatalog(plan, hardCases, tierName) {
    const cases = {};
    const tiers = {smoke: [], standard: []};

    for (const dimensions of plan) {
        const entry = toCase(dimensions);
        if (cases[entry.id]) {
            throw new Error(`case id 冲突：${entry.id}`);
        }
        cases[entry.id] = entry;
        tiers.standard.push(entry.id);
    }
    for (const hard of hardCases) {
        if (cases[hard.id]) {
            throw new Error(`硬案例 id 与生成案例冲突：${hard.id}`);
        }
        cases[hard.id] = hard;
        tiers.standard.push(hard.id);
        if (hard.smoke) {
            tiers.smoke.push(hard.id);
        }
    }

    // smoke 档：从 standard 里挑「每类难点各一条」，保证一分钟内回答「hook 是否可用」
    const want = [
        {group: "receive", receive: "onmessage"},
        {group: "receive", receive: "addEventListener", payload: "json"},
        {group: "receive", payload: "arraybuffer"},
        {group: "receive", payload: "blob"},
        {group: "receive", receive: "none"},
        {group: "receive", receive: "once"},
        {group: "receive", receive: "handleEvent"},
        {group: "server", server: "echoFragment"},
        {group: "server", server: "abortAfterReply"},
        {group: "server", server: "closeAfterReply"},
        {group: "server", server: "rejectHandshake"},
        {group: "send", send: "prototype"},
        {group: "send", send: "beforeOpen"},
        {group: "shape", shape: "two"},
        {group: "burst", volume: 25},
        {group: "trick", pageTrick: "throwInHandler"},
    ];
    for (const criteria of want) {
        const match = Object.values(cases).find(entry => {
            if (!entry.generated) {
                return false;
            }
            return Object.entries(criteria).every(([key, value]) => entry.srcDimensions?.[key] === value
                || entry.spec?.[key] === value
                || entry.group === value);
        });
        if (match) {
            tiers.smoke.push(match.id);
        }
    }
    tiers.smoke = [...new Set(tiers.smoke)];
    // 冒烟档太小会让「整体是否可用」的结论不稳：不足 10 条时补足
    if (tiers.smoke.length < 10) {
        for (const id of tiers.standard) {
            if (tiers.smoke.length >= 10) {
                break;
            }
            if (!tiers.smoke.includes(id) && cases[id].generated) {
                tiers.smoke.push(id);
            }
        }
    }

    return {
        version: 1,
        tier: tierName,
        generatedAt: new Date().toISOString(),
        hook: {
            bundle: "../websocket-hook/dist/index.js",
            apiName: "__wsHookAPI",
            alias: "$ws",
        },
        total: Object.keys(cases).length,
        tiers,
        cases,
    };
}

/**
 * 代表性索引（anchors）
 *
 * 为什么需要：mega 档不能全跑，但「每个维度的每个取值都至少被我亲手跑过」
 * 是可信的最低门槛。anchors 是满足这条门槛的一组索引 —— 它们不是采样，
 * 而是**用一个确定规则选出的、覆盖全部维度和已知难点**的固定集合。
 */
function buildAnchors() {
    const stats = spaceStats();
    const anchors = [];

    /**
     * 同一个索引只能出现一次
     *
     * 否则验证器会把「同一个 case」并发跑多次：服务端事件按 case id 分桶，
     * 两次运行的收发会混在一起，断言看到「send=1 但服务端实收=2」这种假失败。
     */
    const seen = new Set();

    function add(label, dimensions) {
        // 用 encode 反查索引：找不到就说明维度组合不合法，必须显式暴露
        const index = encodeDimensions(dimensions);
        if (index === null) {
            throw new Error(`锚点不合法：${label} ${JSON.stringify(dimensions)}`);
        }
        if (seen.has(index)) {
            return;
        }
        seen.add(index);
        const caseDef = buildCase(index);
        anchors.push({
            label,
            id: megaIdOf(index),
            index,
            dimensions: caseDef.spec,
            title: caseDef.title,
        });
    }

    // 每个接收路径 × 每种文本/二进制表示
    for (const receive of RECEIVE_PATHS) {
        for (const payload of PAYLOADS) {
            if (payload.binary) {
                add(`receive:${receive.key}:${payload.key}`, base({
                    receive: receive.key, payload: payload.key, binaryType: "arraybuffer",
                }));
            } else {
                add(`receive:${receive.key}:${payload.key}`, base({receive: receive.key, payload: payload.key}));
            }
        }
    }
    // 每个发送路径（选一个能产生流量的服务端）
    for (const send of SEND_PATHS) {
        add(`send:${send.key}`, base({
            send: send.key,
            // afterClose 只在 single 形态下成立（页面收到回包后自己关闭再发）；
            // pageClose 形态本身就要求「收到回包就关」，会抢在 afterClose 之前
            shape: send.key === "beforeOpen" ? "immediate" : "sendOnOpen",
            server: send.key === "beforeOpen" ? "rejectHandshake" : "echo",
        }));
    }
    // 每个服务端行为 × 每种分片数
    for (const server of SERVER_BEHAVIORS) {
        add(`server:${server.key}`, base({server: server.key, parts: server.key === "echoFragment" || server.key === "fragmentBinary" ? "3" : "na", receive: "addEventListener"}));
    }
    for (const parts of FRAGMENT_PARTS.slice(1)) {
        add(`fragment:${parts}`, base({server: "echoFragment", parts, receive: "addEventListener"}));
    }
    // 每个连接形态 × 每个页面扰动
    for (const shape of CONNECTION_SHAPES) {
        // immediate 的唯一合法发送时机是 beforeOpen（CONNECTING 阶段的 send）
        add(`shape:${shape.key}`, shape.key === "immediate"
            ? base({shape: "immediate", send: "beforeOpen", server: "rejectHandshake", volume: 1})
            : base({shape: shape.key, volume: 2, pace: 5}));
    }
    for (const trick of PAGE_TRICKS) {
        const server = ["bufferRead", "binaryTypeFlip"].includes(trick.key) ? "replyBinary" : "echo";
        add(`trick:${trick.key}`, base({
            pageTrick: trick.key, server, receive: "addEventListener",
            payload: server === "replyBinary" ? "blob" : "text",
            binaryType: server === "replyBinary" ? "arraybuffer" : "blob",
        }));
    }
    // 每个协议、每个轮次、每个节奏
    for (const protocol of PROTOCOLS) {
        add(`protocol:${protocol.key}`, base({protocol: protocol.key}));
    }
    for (const volume of VOLUMES) {
        add(`volume:${volume}`, base({volume, server: "replyNonce", receive: "addEventListener", pace: 5, messagePayload: "json"}));
    }
    for (const pace of PACES) {
        add(`pace:${pace}`, base({volume: 4, pace, server: "replyNonce", receive: "addEventListener", messagePayload: "json"}));
    }
    for (const messagePayload of MESSAGE_PAYLOADS) {
        add(`messagePayload:${messagePayload}`, base({volume: 3, pace: 5, messagePayload, receive: "addEventListener"}));
    }

    return {
        version: 1,
        generatedAt: new Date().toISOString(),
        space: stats.space,
        spaceText: stats.spaceText,
        count: anchors.length,
        anchors,
    };
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

async function main() {
    const countOnly = process.argv.includes("--count");
    const describeIndex = process.argv.includes("--describe");

    if (describeIndex) {
        const at = process.argv.indexOf("--describe");
        const start = Number(process.argv[at + 1] ?? 0);
        const count = Number(process.argv[at + 2] ?? 10);
        console.log(describeRange(start, count));
        return;
    }

    const hardCases = await loadHardCases();
    const standardCatalog = buildCatalog(buildStandardPlan(), hardCases, "standard");
    const stats = spaceStats();
    const anchors = buildAnchors();

    if (countOnly) {
        console.log(JSON.stringify({
            standard: standardCatalog.total,
            smoke: standardCatalog.tiers.smoke.length,
            hard: hardCases.length,
            megaSpace: stats.space,
            megaSpaceText: stats.spaceText,
            megaCombos: stats.combos,
            anchors: anchors.count,
        }, null, 2));
        return;
    }

    fs.mkdirSync(CASES_DIR, {recursive: true});
    fs.writeFileSync(STANDARD_CATALOG, JSON.stringify(standardCatalog, null, 2));
    fs.writeFileSync(ANCHORS, JSON.stringify(anchors, null, 2));
    fs.writeFileSync(MANIFEST, renderManifest(standardCatalog, stats, anchors));

    console.log(`standard：${standardCatalog.total} 条（smoke ${standardCatalog.tiers.smoke.length} 条）`);
    console.log(`mega 空间：${stats.spaceText} 条（组合 ${stats.combos} × 自由 ${stats.free}），不物化`);
    console.log(`锚点：${anchors.count} 条（覆盖全部维度取值）`);
    console.log(`输出：${path.relative(ROOT, STANDARD_CATALOG)} / ${path.relative(ROOT, ANCHORS)} / ${path.relative(ROOT, MANIFEST)}`);
}

function renderManifest(standardCatalog, stats, anchors) {
    const lines = [
        "# 靶场清单（自动生成，勿手改）",
        "",
        `- standard：**${standardCatalog.total}**（smoke **${standardCatalog.tiers.smoke.length}**）`,
        `- mega：**${stats.spaceText}** 条（不物化；case id 即空间索引）`,
        `- mega 组合坐标：**${stats.combos}**，自由坐标：**${stats.free}**`,
        `- 锚点：**${anchors.count}** 条（覆盖全部维度取值，用于定点回归）`,
        "",
        "## 维度",
        "",
        "| 维度 | 取值 | 为什么重要 |",
        "| --- | --- | --- |",
        `| 接收路径 | ${RECEIVE_PATHS.map(item => item.key).join(" / ")} | onmessage 与 addEventListener 走不同拦截路径，去重与 once 都依赖它们 |`,
        `| 发送路径 | ${SEND_PATHS.map(item => item.key).join(" / ")} | 原型调用绕过实例包装；异步时机不能漏；非法时机不能伪造 |`,
        `| 首轮载荷 | ${PAYLOADS.map(item => item.key).join(" / ")} | Blob / 视图 / 64KB 决定 hook 能否同步或异步拿到内容 |`,
        `| binaryType | ${BINARY_TYPES.join(" / ")} | 站点改 arraybuffer 时录制形态随之变化 |`,
        `| 服务端行为 | ${SERVER_BEHAVIORS.map(item => item.key).join(" / ")} | 分片、连发、强断、拒绝握手是录制语义的真正难点 |`,
        `| 连接形态 | ${CONNECTION_SHAPES.map(item => item.key).join(" / ")} | 双连接隔离、重连、页面主动关闭、构造即发 |`,
        `| 协议 | ${PROTOCOLS.map(item => item.key).join(" / ")} | 协商结果必须出现在连接快照里（list 选 superchat） |`,
        `| 轮次 | ${VOLUMES.join(" / ")} | 几十条连发时不能丢、不能串位 |`,
        `| 节奏 | ${PACES.join(" / ")} | 0ms 同步连发与 500ms 慢发是两类竞态 |`,
        `| 每轮载荷 | ${MESSAGE_PAYLOADS.join(" / ")} | 同一连接里混发文本与二进制 |`,
        `| 页面扰动 | ${PAGE_TRICKS.map(item => item.key).join(" / ")} | 摘监听器、抛异常、原型污染、Symbol 事件名 |`,
        `| 分片数 | ${FRAGMENT_PARTS.join(" / ")} | 2 片到 64 片，重组必须始终是一条 |`,
        "",
        "## 冒烟档",
        "",
        "| case | 标题 |",
        "| --- | --- |",
    ];
    for (const id of standardCatalog.tiers.smoke) {
        const entry = standardCatalog.cases[id];
        if (entry) {
            lines.push(`| ${id} | ${entry.title} |`);
        }
    }
    lines.push("", "## 硬案例", "", "| case | 标题 | 为什么不能用生成器表达 |", "| --- | --- | --- |");
    for (const entry of Object.values(standardCatalog.cases)) {
        if (entry.hard) {
            lines.push(`| ${entry.id} | ${entry.title} | ${entry.why ?? ""} |`);
        }
    }
    return lines.join("\n") + "\n";
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
