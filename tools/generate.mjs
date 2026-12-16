/**
 * 靶场目录生成器 —— 把「维度」展开成 case 目录
 *
 * 核心判断：
 * 手写一万个页面不可维护。但 WebSocket 逆向的场景天然是多维正交的
 * （接收路径 × 发送路径 × 载荷 × binaryType × 服务端行为 × 连接形态 × 协议 × 轮次），
 * 交叉积很容易到万级，而且断言可以由维度机械推导。
 *
 * 产出：
 * - `cases/catalog.json`      smoke + standard 档（提交进仓库，可 diff）
 * - `cases/catalog-full.json` full 档（按需生成，十几万条，不进仓库）
 * - `cases/manifest.md`       人可读的维度与覆盖矩阵
 *
 * 页面不是每个 case 一个 HTML：页面运行时（`harness/runner.js`）读取
 * `window.__GOAT_CASE.spec` 后执行动作。这样 case 之间只差参数，
 * 与真实站点「页面代码自己打开连接」的时序完全一致。
 *
 * 手写硬案例放在 `cases/hard/*.mjs`，表达生成器覆盖不到的语义
 * （once、handleEvent、原型绕过之外的更多特殊写法）。
 *
 * 用法：
 *   node tools/generate.mjs            生成 smoke + standard 目录
 *   node tools/generate.mjs --full     额外生成 full 目录
 *   node tools/generate.mjs --count    只打印规模，不写文件
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CASES_DIR = path.join(ROOT, "cases");
const HARD_DIR = path.join(CASES_DIR, "hard");
const CATALOG = path.join(CASES_DIR, "catalog.json");
const FULL_CATALOG = path.join(CASES_DIR, "catalog-full.json");
const MANIFEST = path.join(CASES_DIR, "manifest.md");

// ─────────────────────────────────────────────────────────────
// 维度定义
// ─────────────────────────────────────────────────────────────

/**
 * 接收路径：页面如何拿到消息
 *
 * 每条取值都要单独验证「录制存在且内容正确」，因为它们走的是
 * hook 里完全不同的代码分支（onmessage 属性 vs addEventListener 包装）。
 */
export const RECEIVE_PATHS = [
    {key: "onmessage", title: "onmessage 属性", notes: "最基础的写法，也是 hook 必须转发原生 setter 的场景"},
    {key: "addEventListener", title: "addEventListener", notes: "包装器路径；页面摘监听器、once 都依赖这条"},
    {key: "both", title: "两条路径同时使用", notes: "同一次派发只能录一条，这是不变量 6 的直接验收"},
    {key: "handleEvent", title: "EventListenerObject（handleEvent）", notes: "对象式监听器；invokeListener 必须保留 this 语义"},
    {key: "once", title: "addEventListener + once", notes: "原生触发一次后回收映射"},
    {key: "none", title: "页面不注册 handler", notes: "页面不读消息时，观察者仍然必须完成录制"},
];

/** 发送路径：页面如何发消息 */
export const SEND_PATHS = [
    {key: "instance", title: "socket.send", notes: "实例方法 hook 的主路径；改写通过参数数组完成"},
    {key: "prototype", title: "WebSocket.prototype.send.call", notes: "绕过实例包装；原型兜底必须补录且不重复"},
    {key: "beforeOpen", title: "CONNECTING 阶段 send", notes: "浏览器抛 InvalidStateError；hook 不能把页面搞挂"},
    {key: "afterClose", title: "关闭之后 send", notes: "同样抛异常；录制不能凭空多出一条"},
];

/**
 * 载荷维度
 *
 * 覆盖 `send` / `MessageEvent.data` 的每一种浏览器类型。
 * `blob` 与 `arraybuffer` 的差别直接决定 hook 能否同步拿到内容。
 */
export const PAYLOADS = [
    {key: "text", title: "文本", binary: false},
    {key: "json", title: "JSON 文本", binary: false},
    {key: "empty", title: "空字符串", binary: false},
    {key: "utf8cn", title: "中文 / emoji", binary: false},
    {key: "arraybuffer", title: "ArrayBuffer", binary: true},
    {key: "uint8array", title: "Uint8Array 视图", binary: true},
    {key: "blob", title: "Blob", binary: true},
    {key: "binaryLarge", title: "64KB 二进制", binary: true},
];

/** binaryType：决定浏览器交给页面的二进制表示 */
export const BINARY_TYPES = ["blob", "arraybuffer"];

/**
 * 服务端行为
 *
 * 这些行为决定 hook 看到的事件序列，是「录制正确性」的核心变量。
 */
export const SERVER_BEHAVIORS = [
    {key: "echo", title: "逐条回显", script: {onMessage: [{type: "echo"}]}},
    {key: "echoFragment", title: "回显时分 3 片", script: {onMessage: [{type: "echoFragment", parts: 3}]}},
    {
        key: "burst",
        title: "一次请求回 3 条",
        script: {onMessage: [
            {type: "reply", text: "burst-1"},
            {type: "reply", text: "burst-2", delay: 20},
            {type: "reply", text: "burst-3", delay: 40},
        ]},
    },
    {key: "silent", title: "不回包", script: {silent: true}},
    {key: "delayed", title: "延迟 120ms 回包", script: {onMessage: [{type: "echo", delay: 120}]}},
    {key: "closeAfterReply", title: "回包后关闭 4001", script: {onMessage: [{type: "echo"}, {type: "close", code: 4001, reason: "goat-close", delay: 30}]}},
    {key: "abortAfterReply", title: "回包后强断 TCP", script: {onMessage: [{type: "echo"}, {type: "abort", delay: 30}]}},
    {key: "rejectHandshake", title: "握手 403 拒绝", script: {reject: {status: 403, reason: "GoatForbidden"}}},
    {key: "ping", title: "下发 ping", script: {onOpen: [{type: "ping", text: "goat-ping"}], onMessage: [{type: "echo"}]}},
    {key: "openReply", title: "连上即主动下发", script: {onOpen: [{type: "reply", text: "welcome-goat"}], onMessage: [{type: "echo"}]}},
];

/** 连接形态 */
export const CONNECTION_SHAPES = [
    {key: "single", title: "单连接"},
    {key: "two", title: "两条连接"},
    {key: "reconnect", title: "关闭后重连"},
    {key: "immediate", title: "构造后立即 send"},
    {key: "sendOnOpen", title: "open 后 send"},
    {key: "sendOnOpenTwice", title: "open 后连发两条"},
];

/** 协议协商 */
export const PROTOCOLS = [
    {key: "none", protocols: null, selected: null},
    {key: "single", protocols: "chat", selected: "chat"},
    {key: "list", protocols: ["chat", "superchat"], selected: "chat"},
];

/** 轮次 */
export const VOLUMES = [1, 2];

// ─────────────────────────────────────────────────────────────
// 组合策略
// ─────────────────────────────────────────────────────────────

/**
 * 标准档组合 —— 覆盖每个维度，并让高风险维度两两组合
 *
 * 不做全交叉的理由：全交叉是 6×4×8×2×10×6×3×2 ≈ 13.8 万；
 * 这不适合每次 CI 都跑。标准档控制在几百，失败定位也快。
 */
function buildStandardPlan() {
    const plan = [];

    // ① 接收路径 × 载荷 × binaryType —— 录制正确性核心
    for (const receive of RECEIVE_PATHS) {
        for (const payload of PAYLOADS) {
            for (const binaryType of BINARY_TYPES) {
                if (!payload.binary && binaryType === "arraybuffer") {
                    continue;
                }
                plan.push(base({group: "receive", receive, payload, binaryType}));
            }
        }
    }

    // ② 发送路径 × 载荷
    for (const send of SEND_PATHS) {
        for (const payload of PAYLOADS) {
            if ((send.key === "beforeOpen" || send.key === "afterClose") && payload.key !== "text") {
                continue;
            }
            const spec = base({group: "send", send, payload, binaryType: payload.binary ? "arraybuffer" : "blob"});
            if (send.key === "afterClose") {
                // 关闭之后的 send：页面在收到第一条回包后主动关闭，
                // 再尝试发送。不能复用 reconnect 形态——那会在 open 时立刻关闭，
                // 回包根本到不了，断言就无法区分「hook 漏抓」与「页面没收到」。
                // 轮次固定为 1：页面收到首发回包就关闭，此时第二条回包可能
                // 还在路上（服务端已发出、页面已关闭），那是原生竞态，
                // 不是 hook 的录制问题。
                spec.shape = "single";
                spec.volume = 1;
            } else if (send.key === "beforeOpen") {
                spec.shape = "immediate";
            }
            // 两条消息：一条正常 send、一条非法 send。
            // afterClose 分支已把 volume 固定为 1（见上），这里不能再覆盖。
            if (spec.shape !== "single") {
                spec.volume = 2;
            }
            plan.push(spec);
        }
    }

    // ③ 服务端行为 × 载荷
    for (const server of SERVER_BEHAVIORS) {
        for (const payload of PAYLOADS) {
            plan.push(base({group: "server", server, payload, binaryType: payload.binary ? "arraybuffer" : "blob", receive: RECEIVE_PATHS[1]}));
        }
    }

    // ④ 连接形态 × 接收路径
    for (const shape of CONNECTION_SHAPES) {
        for (const receive of RECEIVE_PATHS) {
            plan.push(base({group: "shape", shape: shape.key, receive, payload: PAYLOADS[1]}));
        }
    }

    // ⑤ 协议 × 连接形态
    for (const protocol of PROTOCOLS) {
        for (const shape of [CONNECTION_SHAPES[0], CONNECTION_SHAPES[1]]) {
            plan.push(base({group: "protocol", protocol, shape: shape.key, payload: PAYLOADS[1]}));
        }
    }

    // ⑥ 高风险两两组合：发送路径 × 强断/关闭/拒绝/ping
    for (const receive of RECEIVE_PATHS) {
        for (const server of SERVER_BEHAVIORS.filter(item => ["closeAfterReply", "abortAfterReply", "rejectHandshake", "ping"].includes(item.key))) {
            // edge 组合的「发送路径」保持默认 instance。
            // 这里不要魔改 spec.send：id 与 spec 必须来自同一份组合，
            // 否则 catalog 里 id、spec、断言三者会不一致（靶场自测会抓到）。
            plan.push(base({group: "edge", receive, server, payload: PAYLOADS[0]}));
        }
    }

    return plan;
}

/** 组装一份默认组合 */
function base(overrides = {}) {
    return {
        group: "receive",
        receive: RECEIVE_PATHS[0],
        send: SEND_PATHS[0],
        payload: PAYLOADS[0],
        binaryType: "blob",
        server: SERVER_BEHAVIORS[0],
        shape: "sendOnOpen",
        protocol: PROTOCOLS[0],
        volume: 1,
        ...overrides,
    };
}

/**
 * full 档 —— 更完整的交叉
 *
 * 规模在十万级，必须配合分片跑（`verify.mjs --shard i/n`）。
 * 这里只展开「接收路径 × 载荷 × 服务端 × binaryType × 发送路径」，
 * 其余维度仍由标准档覆盖。
 */
/**
 * full 档可与「服务端行为」交叉的连接形态
 *
 * 排除 immediate / reconnect 的理由（两条都由 standard 的 shape 维度覆盖）：
 * - `immediate`：CONNECTING 时 send 被浏览器拒绝，服务端根本收不到消息，
 *   任何「收到消息才动作」的服务端行为（echo / close / abort / burst）都不会触发。
 *   把 closeCode 期望写成 4001 是自相矛盾的组合。
 * - `reconnect`：页面 600ms 主动关闭，与服务端「回包后关闭 / 强断」竞态。
 *   回包可能已发出、页面已关闭 —— 这是原生竞态，不该判成 hook 漏抓。
 */
const FULL_COMPATIBLE_SHAPES = ["single", "two", "sendOnOpen", "sendOnOpenTwice"];

function buildFullPlan() {
    const plan = [];
    for (const receive of RECEIVE_PATHS) {
        for (const payload of PAYLOADS) {
            for (const binaryType of BINARY_TYPES) {
                if (!payload.binary && binaryType === "arraybuffer") {
                    continue;
                }
                for (const server of SERVER_BEHAVIORS) {
                    // 连接形态 × 协议 × 轮次：这三条决定「同一份收发逻辑
                    // 在不同生命周期里的表现」，full 档必须覆盖
                    for (const shape of FULL_COMPATIBLE_SHAPES.map(key => CONNECTION_SHAPES.find(item => item.key === key))) {
                        for (const protocol of PROTOCOLS) {
                            // 握手被拒绝时不会协商子协议：只测 none
                            if (server.key === "rejectHandshake" && protocol.key !== "none") {
                                continue;
                            }
                            for (const volume of VOLUMES) {
                                plan.push(base({
                                    group: "full",
                                    receive,
                                    payload,
                                    server,
                                    binaryType,
                                    shape: shape.key,
                                    protocol,
                                    volume,
                                }));
                            }
                        }
                    }
                }
            }
        }
    }
    // 发送路径在 full 档单独叠加：接收侧已覆盖全量，发送侧只与文本载荷交叉
    for (const send of SEND_PATHS) {
        for (const server of SERVER_BEHAVIORS) {
            plan.push(base({
                group: "full-send",
                send,
                server,
                payload: PAYLOADS[0],
                shape: send.key === "beforeOpen" ? "immediate" : send.key === "afterClose" ? "reconnect" : "sendOnOpen",
            }));
        }
    }
    return plan;
}

/** smoke 档 —— 一分钟内定位「hook 是否整体可用」 */
function buildSmokePlan() {
    return [
        base({group: "smoke"}),
        base({group: "smoke", receive: RECEIVE_PATHS[1], payload: PAYLOADS[1]}),
        base({group: "smoke", receive: RECEIVE_PATHS[2], send: SEND_PATHS[1]}),
        base({group: "smoke", receive: RECEIVE_PATHS[1], payload: PAYLOADS[4], binaryType: "arraybuffer"}),
        base({group: "smoke", payload: PAYLOADS[6]}),
        base({group: "smoke", receive: RECEIVE_PATHS[1], server: SERVER_BEHAVIORS[1]}),
        base({group: "smoke", receive: RECEIVE_PATHS[1], server: SERVER_BEHAVIORS[6]}),
        base({group: "smoke", server: SERVER_BEHAVIORS[5]}),
        base({group: "smoke", receive: RECEIVE_PATHS[5], payload: PAYLOADS[1]}),
        base({group: "smoke", shape: "single"}),
        base({group: "smoke", receive: RECEIVE_PATHS[4], server: SERVER_BEHAVIORS[0]}),
        base({group: "smoke", receive: RECEIVE_PATHS[3]}),
    ];
}

// ─────────────────────────────────────────────────────────────
// case 生成
// ─────────────────────────────────────────────────────────────

/** 稳定 id：维度键拼接 */
export function caseIdOf(spec) {
    return [
        spec.group,
        spec.receive.key,
        spec.send.key,
        spec.payload.key,
        spec.binaryType,
        spec.server.key,
        spec.shape,
        spec.protocol.key,
        "v" + spec.volume,
    ].join("-")
        .replace(/[^a-z0-9-]/gi, "-")
        .toLowerCase();
}

/** 由维度机械推导的期望 */
function expectOf(spec) {
    const pageWillOpen = spec.server.key !== "rejectHandshake";
    return {
        connection: {
            protocol: spec.protocol.selected,
        },
        page: {
            open: pageWillOpen,
            closeCode: spec.server.key === "closeAfterReply" ? 4001
                : spec.server.key === "abortAfterReply" ? 1006
                : null,
        },
        dimensions: {
            receive: spec.receive.key,
            send: spec.send.key,
            payload: spec.payload.key,
            binaryType: spec.binaryType,
            server: spec.server.key,
            shape: spec.shape,
            protocol: spec.protocol.key,
            volume: spec.volume,
        },
    };
}

/** 组合 → case 描述（纯数据） */
function toCase(spec) {
    const id = caseIdOf(spec);
    return {
        id,
        title: `${spec.receive.title} × ${spec.send.title} × ${spec.payload.title} × ${spec.server.title}`,
        summary: `${spec.shape}；binaryType=${spec.binaryType}；协议=${spec.protocol.key}；轮次=${spec.volume}`,
        group: spec.group,
        generated: true,
        tier: "standard",
        waitMs: 2500,
        settleMs: 350,
        spec: {
            receive: spec.receive.key,
            send: spec.send.key,
            payload: spec.payload.key,
            binaryType: spec.binaryType,
            // 服务端行为必须进 spec：`--changed` 与覆盖矩阵都按它索引
            server: spec.server.key,
            shape: spec.shape,
            protocol: spec.protocol.key,
            volume: spec.volume,
        },
        script: spec.server.script,
        expect: expectOf(spec),
    };
}

/**
 * 读硬案例
 *
 * 硬案例是 `.mjs`，默认导出一个 case 描述：
 * - 必须有 `id`
 * - `spec` 与生成案例同构；`hardExpect` 可以追加额外断言
 * - 可选 `pageCode`：在 runner 之后执行的自定义页面代码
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
            waitMs: 3000,
            settleMs: 500,
            ...def,
            hard: true,
            source: `cases/hard/${file}`,
        });
    }
    return cases;
}

/** 组合的维度签名：用于 smoke 反查 */
function signatureOf(spec) {
    return [spec.receive.key, spec.send.key, spec.payload.key, spec.binaryType, spec.server.key, spec.shape, spec.protocol.key, spec.volume].join("|");
}

/** case 描述里的 spec → 维度签名 */
function signatureOfSpec(spec) {
    return [spec.receive, spec.send, spec.payload, spec.binaryType, spec.server, spec.shape, spec.protocol, spec.volume].join("|");
}

/** 合并生成案例与硬案例，产出 catalog */
function buildCatalog(plan, hardCases, tierName) {
    const cases = {};
    const tiers = {smoke: [], standard: []};
    const hardIds = [];

    for (const spec of plan) {
        const entry = toCase(spec);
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
        // 硬案例自身也参与 standard 档；full 档同样包含
        hardIds.push(hard.id);
    }
    // smoke 档按「维度签名」反查标准档里已存在的 case：
    // 冒烟组合本身不单独生成，避免同一组合出现两个 id
    for (const spec of buildSmokePlan()) {
        const signature = signatureOf(spec);
        const matched = Object.values(cases).find(entry => entry.generated && signatureOfSpec(entry.spec) === signature);
        if (matched) {
            tiers.smoke.push(matched.id);
        }
    }
    tiers.smoke = [...new Set(tiers.smoke)];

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

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────

async function main() {
    const countOnly = process.argv.includes("--count");
    const withFull = process.argv.includes("--full");

    const hardCases = await loadHardCases();
    const standardPlan = buildStandardPlan();
    const fullPlan = buildFullPlan();

    const standardCatalog = buildCatalog(standardPlan, hardCases, "standard");
    const fullCatalog = buildCatalog(fullPlan, hardCases, "full");

    if (countOnly) {
        console.log(JSON.stringify({
            standard: standardCatalog.total,
            full: fullCatalog.total,
            smoke: standardCatalog.tiers.smoke.length,
            hard: hardCases.length,
        }, null, 2));
        return;
    }

    fs.mkdirSync(CASES_DIR, {recursive: true});
    fs.writeFileSync(CATALOG, JSON.stringify(standardCatalog, null, 2));
    fs.writeFileSync(MANIFEST, renderManifest(standardCatalog, fullCatalog));

    if (withFull) {
        fs.writeFileSync(FULL_CATALOG, JSON.stringify(fullCatalog));
        console.log(`full 目录：${fullCatalog.total} 条（${path.relative(ROOT, FULL_CATALOG)}）`);
    }

    console.log(`standard：${standardCatalog.total} 条（smoke ${standardCatalog.tiers.smoke.length} 条）`);
    console.log(`full：${fullCatalog.total} 条${withFull ? "" : "（未写出，加 --full 生成）"}`);
    console.log(`输出：${path.relative(ROOT, CATALOG)} / ${path.relative(ROOT, MANIFEST)}`);
}

function renderManifest(standardCatalog, fullCatalog) {
    const lines = [
        "# 靶场清单（自动生成，勿手改）",
        "",
        `- standard：**${standardCatalog.total}**（smoke **${standardCatalog.tiers.smoke.length}**）`,
        `- full：**${fullCatalog.total}**（按需生成，不进仓库）`,
        "",
        "## 维度",
        "",
        "| 维度 | 取值 | 为什么重要 |",
        "| --- | --- | --- |",
        `| 接收路径 | ${RECEIVE_PATHS.map(item => item.key).join(" / ")} | onmessage 与 addEventListener 走的是不同拦截路径，去重与 once 都依赖它们 |`,
        `| 发送路径 | ${SEND_PATHS.map(item => item.key).join(" / ")} | 原型调用会绕过实例包装；不合法的时机必须抛异常而不是被 hook 吞掉 |`,
        `| 载荷 | ${PAYLOADS.map(item => item.key).join(" / ")} | Blob 与 ArrayBuffer 决定 hook 能否同步拿到内容 |`,
        `| binaryType | ${BINARY_TYPES.join(" / ")} | 浏览器默认 blob；站点改 arraybuffer 时录制形态随之变化 |`,
        `| 服务端行为 | ${SERVER_BEHAVIORS.map(item => item.key).join(" / ")} | 分片、连发、强断、拒绝握手是录制语义的真正难点 |`,
        `| 连接形态 | ${CONNECTION_SHAPES.map(item => item.key).join(" / ")} | 双连接隔离、重连、构造即发 |`,
        `| 协议 | ${PROTOCOLS.map(item => item.key).join(" / ")} | 子协议协商结果必须出现在连接快照里 |`,
        `| 轮次 | ${VOLUMES.join(" / ")} | 连发时不能丢第二条 |`,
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
