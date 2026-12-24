/**
 * 验证器 —— 用真实浏览器 + 真实服务端，逐 case 验收 websocket-hook
 *
 * 设计原则：
 * 1. **只看公开契约**。断言只读 `$ws`（`__wsSnapshot`）的返回值、页面探针、
 *    服务端事件流，不碰 hook 内部实现。
 * 2. **hook 总是 document-start 注入**。用 CDP 的
 *    `Page.addScriptToEvaluateOnNewDocument` 保证「hook 先于页面脚本」的
 *    真实时序，这就是油猴 / 插件的真实部署形态。
 * 3. **服务端视角对照**。每条 case 同时读服务端事件流，验证 hook 记下来的
 *    条数与内容与服务端实际收发的字节一致，而不是自娱自乐。
 * 4. **失败可解释**。报告里每个失败检查都带「期望 / 实际」，并附带完整
 *    维度签名 —— 失败 case 可以按 id 直接重放。
 *
 * 档位：
 *   standard  物化目录（几百条）
 *   anchors   mega 空间里覆盖全部维度取值的精选索引（几百条）
 *   mega      按「确定性配方」从空间里抽样（上千条）
 *   mega-full 空间里的每一层每一片 —— 用 `--shard` 分片跑完整个空间
 *
 * 用法：
 *   node tools/verify.mjs                     默认 standard
 *   node tools/verify.mjs --tier smoke
 *   node tools/verify.mjs --tier anchors
 *   node tools/verify.mjs --tier mega --recipe broad --per-axis 4
 *   node tools/verify.mjs --tier mega --shard 1/2000
 *   node tools/verify.mjs --tier mega-full --shard 17/50000
 *   node tools/verify.mjs --only <id>[,<id>]
 *   node tools/verify.mjs --bundle <path> --concurrency 8
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn } from "node:child_process";

import { CdpClient } from "./lib/cdp.mjs";
import { runAssertions } from "./lib/assertions.mjs";
import { findChrome, freePort, sleep, waitForTarget } from "./lib/browser.mjs";
import { startServer } from "../server/serve.mjs";
import { buildCase, megaIdOf } from "../server/case-space.mjs";
import { SPACE_SIZE, spaceStats } from "./lib/space.mjs";
import { listRecipes, selectRecipe } from "./lib/recipe.mjs";
import { FAULTS, faultScriptSource, pickCasesForFault } from "./lib/faults.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SIBLING = path.resolve(ROOT, "../websocket-hook");
const DEFAULT_BUNDLE = path.join(SIBLING, "dist/index.js");
const CATALOG = path.join(ROOT, "cases", "catalog-standard.json");
const ANCHOR_FILE = path.join(ROOT, "cases", "anchors.json");
const REPORTS = path.join(ROOT, "reports");

function argValue(flag, fallback = null) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function hasFlag(flag) {
    return process.argv.includes(flag);
}

/** 分片：只保留 position % total === index - 1 的元素 */
function shardList(list, shardArg) {
    if (!shardArg) {
        return list;
    }
    const [indexText, totalText] = shardArg.split("/");
    const index = Number(indexText);
    const total = Number(totalText);
    if (!(Number.isInteger(index) && Number.isInteger(total) && index >= 1 && total >= 1 && index <= total)) {
        throw new Error(`--shard 需要形如 1/8：${shardArg}`);
    }
    return list.filter((_, position) => position % total === index - 1);
}

/** 固定档位目录里的 case */
function loadCatalogCases(tier, onlyArg, shardArg) {
    if (!fs.existsSync(CATALOG)) {
        throw new Error("找不到 cases/catalog-standard.json，请先运行 npm run generate");
    }
    const catalog = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
    if (catalog.version !== 1) {
        throw new Error(`catalog 版本不匹配：${catalog.version}`);
    }
    let list;
    if (onlyArg) {
        list = onlyArg.split(",").map(item => item.trim()).filter(Boolean).map(id => {
            const entry = catalog.cases[id];
            if (!entry) {
                throw new Error(`未知 case：${id}`);
            }
            return entry;
        });
    } else if (tier === "full") {
        // 兼容旧档位名：standard 目录的全部内容
        list = catalog.tiers.standard.map(id => catalog.cases[id]).filter(Boolean);
    } else {
        list = (catalog.tiers?.[tier] ?? []).map(id => catalog.cases[id]).filter(Boolean);
    }
    return shardList(list, shardArg);
}

/** 锚点档：mega 空间里覆盖全部维度取值的固定索引 */
function loadAnchorCases(onlyArg, shardArg) {
    if (!fs.existsSync(ANCHOR_FILE)) {
        throw new Error("找不到 cases/anchors.json，请先运行 npm run generate");
    }
    const anchors = JSON.parse(fs.readFileSync(ANCHOR_FILE, "utf8"));
    let list = anchors.anchors.map(anchor => buildCase(anchor.index)).filter(Boolean);
    if (onlyArg) {
        const ids = new Set(onlyArg.split(",").map(item => item.trim()));
        list = list.filter(item => ids.has(item.id));
        if (list.length === 0) {
            throw new Error(`锚点里没有这些 case：${onlyArg}`);
        }
    }
    return shardList(list, shardArg);
}

/**
 * mega 档：按确定性配方取样
 *
 * 「配方」是 `tools/lib/recipe.mjs` 里的一组规则：按层、按维度、按高风险
 * 组合各分配名额。它**不是随机数**——同一个配方永远得到同一批索引，
 * 所以报告里的失败可以无限次重放。
 */
function loadMegaCases(options, shardArg) {
    const recipe = options.recipe ?? "broad";
    const perAxis = Number(options.perAxis ?? 2);
    const indices = selectRecipe(recipe, {perAxis});
    let list = indices.map(index => buildCase(index)).filter(Boolean);
    if (options.only) {
        const ids = new Set(options.only.split(",").map(item => item.trim()));
        list = list.filter(item => ids.has(item.id));
    }
    return shardList(list, shardArg);
}

/**
 * mega-full：遍历整个空间的一「片」
 *
 * 空间有几百亿条，一次跑完是不可能的；分片让「跑完整个空间」成为
 * 可累积的工程动作：`--shard i/N` 按全局索引取模，片与片严格不重叠。
 * 这里不构造 case 列表（会占满内存），而是给一个按需生成 case 的迭代器。
 */
function* megaFullIterator(shardArg) {
    if (!shardArg) {
        throw new Error("mega-full 必须带 --shard i/N：空间有几亿到几百亿条，不能一次遍历");
    }
    const [indexText, totalText] = shardArg.split("/");
    const index = Number(indexText);
    const total = Number(totalText);
    if (!(Number.isInteger(index) && Number.isInteger(total) && index >= 1 && total >= 1 && index <= total)) {
        throw new Error(`--shard 需要形如 1/8：${shardArg}`);
    }
    for (let position = index - 1; position < SPACE_SIZE; position += total) {
        yield buildCase(position);
    }
}

/**
 * 浏览器池 —— 每个 worker 一个浏览器进程
 *
 * 为什么每个 worker 独立：case 之间必须彻底隔离。同一个浏览器里
 * 前面 case 的 socket / 录制会污染后面的统计。
 */
class BrowserPool {
    constructor(chrome, concurrency) {
        this.chrome = chrome;
        this.concurrency = concurrency;
        this.workers = [];
        this.waiters = [];
    }

    async start() {
        for (let i = 0; i < this.concurrency; i++) {
            this.workers.push(await this.spawnWorker());
        }
        return this;
    }

    async spawnWorker() {
        const debugPort = await freePort();
        const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-goat-chrome-"));
        const child = spawn(this.chrome, [
            "--headless=new",
            `--remote-debugging-port=${debugPort}`,
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--no-first-run",
            "--no-default-browser-check",
            `--user-data-dir=${userDataDir}`,
            "about:blank",
        ], {stdio: "ignore", detached: true});
        const target = await waitForTarget(debugPort);
        const cdp = await CdpClient.connect(target.webSocketDebuggerUrl);
        return {child, cdp, debugPort, userDataDir, busy: false};
    }

    async acquire() {
        const idle = this.workers.find(worker => !worker.busy);
        if (idle) {
            idle.busy = true;
            return idle;
        }
        await new Promise(resolve => this.waiters.push(resolve));
        return this.acquire();
    }

    release(worker) {
        worker.busy = false;
        const waiter = this.waiters.shift();
        if (waiter) {
            waiter();
        }
    }

    async run(task) {
        const worker = await this.acquire();
        try {
            return await task(worker);
        } finally {
            this.release(worker);
        }
    }

    async stop() {
        for (const worker of this.workers) {
            try {
                worker.cdp.close();
            } catch (error) {
                // ignore
            }
            try {
                process.kill(-worker.child.pid, "SIGKILL");
            } catch (error) {
                try {
                    worker.child.kill("SIGKILL");
                } catch (inner) {
                    // ignore
                }
            }
            try {
                fs.rmSync(worker.userDataDir, {recursive: true, force: true});
            } catch (error) {
                // ignore
            }
        }
        this.workers = [];
    }
}

/** 在 worker 上执行一条 case：导航 → 等 `__GOAT_DONE` → 取三方数据 */
async function runCase(worker, caseDef, context) {
    const cdp = worker.cdp;
    const {targetId} = await cdp.call("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await cdp.call("Target.attachToTarget", {targetId, flatten: true});

    /**
     * 带超时的 CDP 调用
     *
     * 浏览器崩溃 / 渲染器卡死时，CDP 的 Promise 可能永远不 resolve。
     * 一条 case 挂住会把整个 worker 拖死（表现为分片跑到某条就再也不动）。
     * 超时后 reject，上层按「本 case 失败」处理，worker 可以继续跑下一条。
     */
    const call = (method, params = {}, timeoutMs = 15000) => Promise.race([
        cdp.call(method, params, sessionId),
        new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error(`CDP 调用超时：${method}`)), timeoutMs);
            if (timer.unref) {
                timer.unref();
            }
        }),
    ]);
    // 快照求值可能遇到大对象（分页后单页仍有几百 KB），默认 15s 偏紧；
    // 这里给求值单独放宽到 30s，其它 CDP 调用保持 15s。
    const evaluate = async expression => {
        const response = await call("Runtime.evaluate", {
            expression,
            returnByValue: true,
            awaitPromise: true,
        }, 30000);
        if (response.exceptionDetails) {
            if (process.env.GOAT_DEBUG) {
                console.log(`[debug] evaluate 抛异常：${String(expression).slice(0, 60)} → ${JSON.stringify(response.exceptionDetails).slice(0, 300)}`);
            }
            return undefined;
        }
        // 大对象（长轮次 case 的几百条消息、含 base64）可能超过 CDP 的返回上限
        // （实测 ~1MB 左右），此时 result.value 会是 undefined 而不是异常。
        // 这类 case 的判定必须依赖脚本内部的「完成标记」，否则会把
        // 「传输被截断」误判成「hook 没录制」。
        const value = response.result?.value;
        if (value === undefined && process.env.GOAT_DEBUG) {
            console.log(`[debug] evaluate 返回 undefined（可能超出传输上限）：${String(expression).slice(0, 60)}`);
        }
        return value;
    };

    try {
        await call("Page.enable");
        await call("Runtime.enable");
        // hook 必须早于页面脚本；这是唯一能保证该时序的 CDP 调用
        await call("Page.addScriptToEvaluateOnNewDocument", {source: context.bundle});
        // 故障注入：在 hook 之后、页面脚本之前包一层假快照。
        // 它验证的是「断言有没有牙」——断言必须能抓到这些缺陷。
        if (context.faultScript) {
            await call("Page.addScriptToEvaluateOnNewDocument", {source: context.faultScript});
        }
        await call("Page.navigate", {
            url: `${context.origin}/case/${encodeURIComponent(caseDef.runId ?? caseDef.id)}`,
        });

        // 轮询 `__GOAT_DONE`：页面脚本发完消息、标记完成后再取快照。
        // 间隔 100ms 而不是 50ms：每次 evaluate 都是一次跨进程往返，
        // 高频轮询会让页面主线程与 CDP 管道互相饿死。
        // 每条 case 都有硬超时：某个 target 卡死（渲染器无响应、CDP 丢包）
        // 不能让整个分片停在一条 case 上。超时后照样取快照并判失败，
        // 这样报告里能看到「是哪条 case 把靶场拖住了」。
        const deadline = Date.now() + Math.max(1500, Number(caseDef.waitMs ?? 2500));
        let done = false;
        while (Date.now() < deadline) {
            if ((await evaluate("window.__GOAT_DONE === true")) === true) {
                done = true;
                break;
            }
            await sleep(100);
        }
        if (!done && process.env.GOAT_DEBUG) {
            console.log(`[debug] ${caseDef.id} 等待 __GOAT_DONE 超时（${deadline - (Date.now())}ms 已过）`);
        }
        // 给异步回填（Blob 内容、延迟动作）一点时间
        await sleep(Number(caseDef.settleMs ?? 350));

        // 快照必须分批取回：单次 Runtime.evaluate 的返回有大小上限（实测约 1MB），
        // 超限时 result.value 变成 undefined 且**不报错** —— 断言会把
        // 「传输被截断」误判成「hook 没录制」。64KB × 8 条的 case 快照就有 2.6MB。
        //
        // 做法：在页面里先把快照测长，超过阈值就按消息分页；每页单独求值、
        // 在验证器侧拼装。这样无论轮次多长、载荷多大都不会被截断。
        const messageLimit = Math.max(80, Math.min(1500, (Number(caseDef.spec?.volume) || 1) * 6 + 40));
        const snapshot = await fetchSnapshotInPages(evaluate, messageLimit);
        const probe = await evaluate("window.GOAT ? JSON.stringify(window.GOAT.state) : null");
        if (process.env.GOAT_DEBUG && snapshot === undefined) {
            console.log(`[debug] ${caseDef.id} 快照取回为空（volume=${caseDef.spec && caseDef.spec.volume}）——可能是 CDP 传输上限或页面未就绪`);
        }
        // 故障核对档的 id 是 <orig>__fault-<key>，服务端按原始 id 记事件
        const baseId = String(caseDef.id).replace(/__fault-[a-z-]+(?:__[0-9a-z]+)?$/i, "");
        const serverEvents = await fetchServerEvents(context.origin, baseId);
        if (process.env.GOAT_DEBUG) {
            console.log(`[debug] ${caseDef.id} 服务端事件=${serverEvents.length}，probe=${probe ? "有" : "无"}`);
        }

        return {
            caseDef,
            agent: parseJson(snapshot),
            probe: parseJson(probe),
            serverEvents,
        };
    } catch (error) {
        // CDP 超时 / 浏览器崩溃：本 case 判失败，但不让 worker 与分片一起死
        if (process.env.GOAT_DEBUG) {
            console.log(`[debug] ${caseDef.id} CDP 异常：${String(error && error.message || error)}`);
        }
        return {
            caseDef,
            agent: null,
            probe: null,
            serverEvents: [],
            cdpError: String(error && error.message || error),
        };
    } finally {
        // closeTarget 用原始 client 调用：worker 已经卡死时不该再等 15 秒
        try {
            await Promise.race([
                cdp.call("Target.closeTarget", {targetId}),
                sleep(2000),
            ]);
        } catch (error) {
            // ignore
        }
    }
}

/** 读一份已有报告；不存在或损坏时返回 null（局部报告累积用） */
function readReportIfAny(file) {
    try {
        if (!fs.existsSync(file)) {
            return null;
        }
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        return null;
    }
}

function parseJson(text) {
    if (typeof text !== "string" || text.length === 0) {
        return null;
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        return null;
    }
}

/** 预热一个 worker：把渲染器冷启动的开销挪出 case 计时 */
async function warmUp(worker, origin) {
    // 每一步都带超时：CDP 通道在浏览器卡死时不 resolve，
    // 预热阶段的 Promise.all 会永远挂住（表现是「服务端就绪」之后就没了）
    const callWithTimeout = (method, params = {}, sessionId = undefined, ms = 8000) => Promise.race([
        worker.cdp.call(method, params, sessionId),
        sleep(ms).then(() => {
            throw new Error(`预热 CDP 超时：${method}`);
        }),
    ]);
    try {
        const {targetId} = await callWithTimeout("Target.createTarget", {url: "about:blank"});
        const {sessionId} = await callWithTimeout("Target.attachToTarget", {targetId, flatten: true});
        await callWithTimeout("Page.enable", {}, sessionId);
        await callWithTimeout("Page.navigate", {url: `${origin}/health`}, sessionId);
        await sleep(400);
        await callWithTimeout("Target.closeTarget", {targetId});
    } catch (error) {
        if (process.env.GOAT_DEBUG) {
            console.log(`[debug] 预热失败（不阻塞后续用例）：${String(error && error.message || error)}`);
        }
    }
}

/**
 * 首次页面导航预热
 *
 * \`warmUp\` 只访问 /health；真正的 case 页面要经过
 * \`Page.addScriptToEvaluateOnNewDocument\`（注入 hook）+ 页面脚本执行，
 * 这条路径在第一次走时更慢。这里用一个已有的 case 页面把它跑一遍，
 * 但不取快照、不判断言 —— 预热页面的产物不会进任何报告。
 */
async function warmUpPage(worker, origin, bundle) {
    const callWithTimeout = (method, params = {}, sessionId = undefined, ms = 20000) => Promise.race([
        worker.cdp.call(method, params, sessionId),
        sleep(ms).then(() => {
            throw new Error(`页面预热 CDP 超时：${method}`);
        }),
    ]);
    try {
        const {targetId} = await callWithTimeout("Target.createTarget", {url: "about:blank"});
        const {sessionId} = await callWithTimeout("Target.attachToTarget", {targetId, flatten: true});
        await callWithTimeout("Page.enable", {}, sessionId);
        await callWithTimeout("Runtime.enable", {}, sessionId);
        await callWithTimeout("Page.addScriptToEvaluateOnNewDocument", {source: bundle}, sessionId);
        await callWithTimeout("Page.navigate", {
            url: `${origin}/warmup`,
        }, sessionId);
        await sleep(500);
        await callWithTimeout("Target.closeTarget", {targetId});
    } catch (error) {
        if (process.env.GOAT_DEBUG) {
            console.log(`[debug] 页面预热失败（不阻塞后续用例）：${String(error && error.message || error)}`);
        }
    }
}

/**
 * 重新挂上硬案例的断言函数
 *
 * catalog 是纯数据，函数会被 JSON.stringify 丢掉；硬案例的 `check()`
 * 只能从 `cases/hard/*.mjs` 重新加载并按 id 合并。
 */
async function attachHardChecks(cases) {
    const hardDir = path.join(ROOT, "cases", "hard");
    if (!fs.existsSync(hardDir)) {
        return cases;
    }
    for (const file of fs.readdirSync(hardDir)) {
        if (!file.endsWith(".mjs") || file.startsWith("_")) {
            continue;
        }
        try {
            const module = await import(url.pathToFileURL(path.join(hardDir, file)).href);
            const def = module.default;
            if (def && def.id && cases[def.id]) {
                cases[def.id].check = def.check;
                cases[def.id].pageCode = def.pageCode;
            }
        } catch (error) {
            console.error(`加载硬案例 ${file} 失败：${String(error)}`);
        }
    }
    return cases;
}


/**
 * 分页取回快照
 *
 * CDP 的 Runtime.evaluate 单次返回值有上限（实测 ~1MB）。直接把整个快照
 * JSON 化再传回，在「长轮次 + 64KB 二进制 + includeBase64」时会被截断，
 * 且截断表现为 `undefined` 而不是异常 —— 这是靶场自己制造假失败的最大来源。
 *
 * 分页策略：
 * 1. 页内先算 JSON 长度；不超过 CHUNK 就一次取回
 * 2. 否则按「快照里的消息条数」切片：每次只带一段消息 + 同一份连接/统计
 * 3. 验证器侧把 messages 拼起来，connections / stats 以第一页为准
 */
const SNAPSHOT_CHUNK_BYTES = 512 * 1024;

async function fetchSnapshotInPages(evaluate, messageLimit) {
    const probe = await evaluate(`(() => {
        if (!window.__wsSnapshot) { return null; }
        const snap = window.__wsSnapshot({messageLimit: ${messageLimit}, filter: {includeBase64: true}});
        return JSON.stringify({messages: (snap.messages || []).length, size: JSON.stringify(snap).length});
    })()`);
    if (probe === undefined) {
        return undefined;
    }
    if (probe === null) {
        return null;
    }
    let meta;
    try {
        meta = JSON.parse(probe);
    } catch (error) {
        return undefined;
    }
    if (meta.size <= SNAPSHOT_CHUNK_BYTES) {
        return await evaluate(`window.__wsSnapshot ? JSON.stringify(window.__wsSnapshot({messageLimit: ${messageLimit}, filter: {includeBase64: true}})) : null`);
    }
    // 分页：每页只取一段消息，避免单页超过传输上限
    const total = meta.messages;
    const pages = Math.ceil(meta.size / SNAPSHOT_CHUNK_BYTES);
    const perPage = Math.max(1, Math.ceil(total / pages));
    const merged = {messages: []};
    let first = null;
    for (let offset = 0; offset < total; offset += perPage) {
        const text = await evaluate(`(() => {
            const snap = window.__wsSnapshot({messageLimit: ${messageLimit}, filter: {includeBase64: true}});
            if (!snap) { return null; }
            // 只切消息；连接 / 统计在每个分页里都重复带，取第一页即可
            const slice = {...snap, messages: (snap.messages || []).slice(${offset}, ${offset + perPage})};
            return JSON.stringify(slice);
        })()`);
        if (typeof text !== "string") {
            // 单页仍然超限：退化为「不带 base64」，至少保留结构
            const fallback = await evaluate(`(() => {
                const snap = window.__wsSnapshot({messageLimit: ${messageLimit}, filter: {includeBase64: false}});
                if (!snap) { return null; }
                return JSON.stringify({...snap, messages: (snap.messages || []).slice(${offset}, ${offset + perPage})});
            })()`);
            if (typeof fallback !== "string") {
                return undefined;
            }
            const parsedFallback = JSON.parse(fallback);
            if (first === null) {
                first = parsedFallback;
            }
            merged.messages.push(...(parsedFallback.messages || []));
            continue;
        }
        const parsed = JSON.parse(text);
        if (first === null) {
            first = parsed;
        }
        merged.messages.push(...(parsed.messages || []));
    }
    return JSON.stringify({...first, messages: merged.messages});
}

/**
 * 拉某个 case 的服务端事件
 *
 * 必须带 `?case=`：不带时服务端会返回整场运行的事件，大档位下响应
 * 会膨胀到几十 MB，导致 case 偶发超时（表现是「页面探针不可用」这种假失败）。
 */
async function fetchServerEvents(origin, caseId) {
    try {
        const response = await fetch(`${origin}/__server-events?case=${encodeURIComponent(caseId)}`);
        const payload = await response.json();
        return (payload.events ?? []).filter(event => event.caseId === caseId);
    } catch (error) {
        return [];
    }
}

/**
 * `--changed`：按 git diff 决定跑哪一档
 *
 * 保守策略：只要被测仓库的 `src/` 有改动就跑 standard，否则跑 smoke。
 */
async function selectChangedTier() {
    const files = await new Promise(resolve => {
        const child = spawn("git", ["-C", SIBLING, "diff", "--name-only", "HEAD"], {encoding: "utf8"});
        let output = "";
        child.stdout.on("data", chunk => {
            output += chunk;
        });
        child.on("close", () => resolve(output.split("\n").map(line => line.trim()).filter(Boolean)));
        child.on("error", () => resolve([]));
    });
    return files.some(file => file.startsWith("src/")) ? "standard" : "smoke";
}

/**
 * 报告文件名按档位 + 分片 + 本次页码范围区分
 *
 * 为什么带页码：mega-full 的一片有几万条、要跑很久，实际执行时会被
 * `--max-cases` 拆成多个小步（每步写自己的报告）。不带页码时后一步会
 * 覆盖前一步，覆盖率就永远停在最后一步。
 */
function reportNames(tier, shard, extra = "") {
    const shardSuffix = shard ? `-shard-${String(shard).replace("/", "of")}` : "";
    const extraSuffix = extra ? `-${extra}` : "";
    return {
        json: `verify-report-${tier}${shardSuffix}${extraSuffix}.json`,
        markdown: `verify-report-${tier}${shardSuffix}${extraSuffix}.md`,
    };
}

async function main() {
    let tier = argValue("--tier", "standard");
    const only = argValue("--only");
    const shard = argValue("--shard");
    const bundlePath = argValue("--bundle", DEFAULT_BUNDLE);
    const concurrency = Number(argValue("--concurrency", Math.max(1, Math.floor((os.cpus()?.length ?? 2) / 2)))) || 1;

    if (hasFlag("--changed")) {
        tier = await selectChangedTier();
    }
    // --debug 与 GOAT_DEBUG=1 等价：方便 CI / 其它调用方不设环境变量
    if (hasFlag("--debug")) {
        process.env.GOAT_DEBUG = "1";
    }
    if (!fs.existsSync(bundlePath)) {
        console.error(`找不到 hook 产物：${bundlePath}\n请先在 websocket-hook 仓库运行 npm run build，或用 --bundle 指定。`);
        return 2;
    }
    const chrome = findChrome();
    if (!chrome) {
        console.error("找不到 Chromium，安装 chromium 或设置 CHROME_PATH");
        return 2;
    }

    // 选 case：标准档读目录，锚点/配方档按索引构造，mega-full 走迭代器
    let selected;
    let iterator = null;
    if (["smoke", "standard", "full"].includes(tier)) {
        selected = loadCatalogCases(tier, only, shard);
    } else if (tier === "anchors") {
        selected = loadAnchorCases(only, shard);
    } else if (tier === "mega") {
        const recipeName = argValue("--recipe", "broad");
        // --recipe all：合并全部配方并去重。单个配方只打一个关注面，
        // 合并后才是「在有限时间内把每类难点都碰一遍」的完整取样。
        if (recipeName === "all") {
            const indices = new Set();
            for (const name of listRecipes()) {
                for (const index of selectRecipe(name)) {
                    indices.add(index);
                }
            }
            selected = [...indices].sort((a, b) => a - b).map(index => buildCase(index)).filter(Boolean);
            if (only) {
                const ids = new Set(only.split(",").map(item => item.trim()));
                selected = selected.filter(item => ids.has(item.id));
            }
            selected = shardList(selected, shard);
        } else {
            selected = loadMegaCases({recipe: recipeName, perAxis: argValue("--per-axis", "2"), only}, shard);
        }
    } else if (tier === "fault") {
        // 断言核对：给每个已定义缺陷配 1–3 条最能暴露它的 case。
        // 期望：全部失败；若某条「没失败」，说明断言有洞。
        const standard = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
        const cases = Object.values(standard.cases).filter(item => item.generated);
        selected = [];
        const seen = new Set();
        for (const fault of FAULTS) {
            for (const item of pickCasesForFault(fault, cases)) {
                // 同一个 (case, fault) 只跑一次；这个集合跨缺陷去重，
                // 避免两个缺陷选到同一条 case 时互相污染服务端事件桶。
                const key = `${item.id}#${fault.key}`;
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                selected.push({
                    ...item,
                    id: `${item.id}__fault-${fault.key}`,
                    // 页面用这个 id 连服务端；带上随机后缀，保证每次运行的
                    // 事件桶互不重叠（同一 case 在标准档与故障档之间也不串）。
                    runId: `${item.id}__fault-${fault.key}__${String(Date.now()).slice(-6)}`,
                    fault,
                    group: "fault",
                    tier: "fault",
                });
            }
        }
    } else if (tier === "mega-full") {
        iterator = megaFullIterator(shard);
        selected = null;
    } else {
        console.error(`未知档位：${tier}`);
        return 2;
    }

    if (selected && selected.length === 0) {
        console.error("没有选中任何 case");
        return 2;
    }

    const stats = spaceStats();
    console.log(`mega 空间：${stats.spaceText} 条（组合 ${stats.combos} × 自由 ${stats.free}）；本次档位：${tier}${shard ? `（分片 ${shard}）` : ""}`);

    if (process.env.GOAT_DEBUG) {
        console.log("[debug] 阶段：读到 bundle 前");
    }
    const bundle = fs.readFileSync(bundlePath, "utf8");
    // 服务端必须能按 id 解析 case：
    // - standard / smoke / full 档来自目录文件
    // - anchors / mega / mega-full 档的 id 由 case-space 按索引构造
    //   （目录里不存在这些 id，传给服务端的目录留空即可）
    let serverCases = {};
    if (["smoke", "standard", "full", "fault"].includes(tier)) {
        const catalog = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
        serverCases = catalog.cases;
    }
    if (process.env.GOAT_DEBUG) {
        console.log("[debug] 阶段：启动服务端");
    }
    const server = await startServer({port: 0, cases: serverCases});
    if (process.env.GOAT_DEBUG) {
        console.log("[debug] 阶段：服务端就绪", server.origin);
    }
    activeServer = server;
    if (process.env.GOAT_DEBUG) {
        console.log("[debug] 阶段：启动浏览器池");
    }
    const pool = await new BrowserPool(chrome, concurrency).start();
    if (process.env.GOAT_DEBUG) {
        console.log("[debug] 阶段：浏览器池就绪");
    }
    activePool = pool;
    await Promise.all(pool.workers.map(worker => warmUp(worker, server.origin)));
    // 冷启动不只发生在「新建 target」上，也发生在「首次导航到 http 页面」上：
    // 实测前几条 case 会各花 15 秒撞上 CDP 的导航超时，之后才稳定在 1.5 秒。
    // 这里先用真实 case 页面把这条路径走一遍（每个 worker 一次），
    // 让第一批 case 从一开始就落在稳态耗时上。
    await Promise.all(pool.workers.map(worker => warmUpPage(worker, server.origin, bundle)));
    if (process.env.GOAT_DEBUG) {
        console.log("[debug] 阶段：首次页面导航预热完成");
    }
    console.log(`靶场服务：${server.origin}`);
    console.log(`hook 产物：${bundlePath} (${bundle.length} bytes)`);

    const startedAt = Date.now();
    let completed = 0;
    const results = [];
    const total = selected ? selected.length : "?";
    console.log(`共 ${total} 个，并发 ${concurrency}`);

    // 标准档要把硬案例的 check/pageCode 重新挂上；
    // mega 档的 case 是现场构造的，不经过目录 JSON，函数天然还在
    if (selected && selected.some(item => item.hard)) {
        await attachHardChecks(Object.fromEntries(selected.map(item => [item.id, item])));
    }

    /**
     * 中间报告：把当前已完成的部分先落盘
     *
     * mega-full 一片有几万条、跑几天。只在末尾写报告意味着任何中断
     * （Ctrl+C、容器重启、OOM）都要从头再来。checkpoint 写的文件名带
     * 已完成条数，覆盖率工具会按 case 去重合并，所以多次 checkpoint 不会互相覆盖。
     */
    function writeCheckpoint() {
        try {
            const json = reportNames(tier, shard, `ck${String(results.length).padStart(8, "0")}`);
            fs.mkdirSync(REPORTS, {recursive: true});
            fs.writeFileSync(path.join(REPORTS, json.json), JSON.stringify({
                version: 1,
                generatedAt: new Date().toISOString(),
                tier,
                shard,
                checkpoint: true,
                total: results.length,
                passed: results.filter(item => item.ok).length,
                failed: results.filter(item => !item.ok).length,
                cases: results,
            }));
        } catch (error) {
            // 写盘失败不能打断验收本身
            console.error(`[checkpoint] 写入失败：${String(error)}`);
        }
    }

    async function runOne(caseDef) {
        return pool.run(async worker => {
            const startedCaseAt = Date.now();
            const faultScript = caseDef.fault
                ? faultScriptSource(caseDef.fault.faults, 400)
                : null;
            const result = await runCase(worker, caseDef, {origin: server.origin, bundle, faultScript});
            const assertions = runAssertions(result);
            const failures = assertions.checks.filter(item => !item.ok);
            const record = {
                id: caseDef.id,
                title: caseDef.title,
                group: caseDef.group,
                tier: caseDef.tier,
                hard: Boolean(caseDef.hard),
                spec: caseDef.spec ?? null,
                fault: caseDef.fault ? caseDef.fault.key : null,
                ok: failures.length === 0,
                checks: assertions.checks,
                failures: failures.length,
                durationMs: Date.now() - startedCaseAt,
            };
            results.push(record);
            completed++;
            const icon = record.ok ? "✓" : "✗";
            const failedText = record.ok ? "" : ` — ${failures.map(item => item.description).join("；")}`;
            // 大档位的控制台只打失败，避免几十万行刷屏；失败行带上完整 spec
            if (!record.ok || completed <= 50 || completed % 500 === 0) {
                console.log(`  ${icon} [${completed}/${total}] ${caseDef.id} (${record.durationMs}ms)${failedText}`);
            }
            return record;
        });
    }

    if (selected) {
        // 列表档位也有几千条：--checkpoint 时按 200 条一批并发跑，
        // 批次之间落盘，中断后已经跑完的部分不会丢。
        if (hasFlag("--checkpoint")) {
            const batchSize = Math.max(concurrency, 200);
            for (let start = 0; start < selected.length; start += batchSize) {
                const batch = selected.slice(start, start + batchSize);
                await Promise.all(batch.map(caseDef => runOne(caseDef)));
                writeCheckpoint();
                console.log(`  … 已完成 ${Math.min(start + batchSize, selected.length)}/${selected.length}（checkpoint 已写入）`);
            }
        } else {
            await Promise.all(selected.map(caseDef => runOne(caseDef)));
        }
    } else {
        // mega-full：有界并发地消费迭代器，不把空间读进内存。
        // `--max-cases` 让一个分片可以拆成「页面 × 每页条数」的小步跑，
        // 否则一片动辄几万条、几天才结束，中断就前功尽弃（报告只在末尾写）。
        const inFlight = new Set();
        const queueSize = Math.max(concurrency * 2, 8);
        const maxCases = Number(argValue("--max-cases", "0")) || Infinity;
        let consumed = 0;
        for await (const caseDef of iterator) {
            if (consumed >= maxCases) {
                break;
            }
            consumed++;
            // 每个任务完成后从在途集合里摘掉自己：空间有几百亿条 case，
            // 在途集合必须是有界的
            const task = runOne(caseDef);
            const tracked = task.finally(() => inFlight.delete(tracked));
            inFlight.add(tracked);
            if (inFlight.size >= queueSize) {
                await Promise.race(inFlight);
            }
            // 分片跑动辄几小时；中途收到 SIGTERM（Ctrl+C / 容器停止）时
            // 必须把已经跑完的部分写进报告，否则重跑要回到起点。
            if (hasFlag("--checkpoint") && consumed % 200 === 0) {
                writeCheckpoint();
            }
        }
        await Promise.all(inFlight);
    }

    await pool.stop();
    await server.close();
    activePool = null;
    activeServer = null;

    const passed = results.filter(record => record.ok).length;
    const failed = results.length - passed;
    const durationMs = Date.now() - startedAt;

    const report = {
        version: 1,
        generatedAt: new Date().toISOString(),
        tier,
        shard,
        bundle: bundlePath,
        space: stats.space,
        total: results.length,
        passed,
        failed,
        durationMs,
        cases: results.sort((a, b) => (a.id < b.id ? -1 : 1)),
    };
    // mega-full 用首个/末个 case id 作为页码范围标记，保证多步报告不互相覆盖
    const pages = results.length > 0
        ? `${String(results[0].id).replace("mega-", "")}-${String(results[results.length - 1].id).replace("mega-", "")}`
        : "";
    // --only 是「局部回归」，不能覆盖整份档位报告：
    // 下游的 fault-report / coverage / matrix 都依赖完整报告做基线。
    // 因此 --only 写一份独立的局部报告，档位报告只在全量运行时写。
    const onlyRun = Boolean(only);
    const extra = tier === "mega-full" ? pages : (onlyRun ? "only" : "");
    const names = reportNames(tier, shard, extra);
    // --only 的局部报告要**累积**：连续多次局部回归应合并成一份，
    // 否则后一次会把前一次跑过的 case 抹掉，干净基线判断就失去依据。
    if (onlyRun) {
        const existing = readReportIfAny(path.join(REPORTS, names.json));
        if (existing) {
            const merged = new Map();
            for (const item of existing.cases ?? []) {
                merged.set(item.id, item);
            }
            for (const item of results) {
                merged.set(item.id, item);
            }
            report.cases = [...merged.values()];
            report.total = report.cases.length;
            report.passed = report.cases.filter(item => item.ok).length;
            report.failed = report.total - report.passed;
        }
    }
    fs.mkdirSync(REPORTS, {recursive: true});
    fs.writeFileSync(path.join(REPORTS, names.json), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(REPORTS, names.markdown), renderMarkdown(report));

    console.log(`\n通过 ${passed}，失败 ${failed}，用时 ${(durationMs / 1000).toFixed(1)}s`);
    console.log(`报告：reports/${names.json} / reports/${names.markdown}`);
    return failed === 0 ? 0 : 1;
}

function renderMarkdown(report) {
    const lines = [
        "# 靶场验收报告",
        "",
        `- 档位：${report.tier}${report.shard ? `（分片 ${report.shard}）` : ""}`,
        `- hook 产物：\`${report.bundle}\``,
        `- mega 空间：${report.space ? String(report.space) : "-"}`,
        `- 本次执行：${report.total}，通过：${report.passed}，失败：${report.failed}`,
        `- 用时：${(report.durationMs / 1000).toFixed(1)}s`,
        `- 生成时间：${report.generatedAt}`,
        "",
        "| case | 结论 | 失败检查 |",
        "| --- | --- | --- |",
    ];
    for (const item of report.cases) {
        const failures = item.checks.filter(entry => !entry.ok).map(entry => entry.description).join("；");
        lines.push(`| ${item.id} | ${item.ok ? "✓" : "✗"} | ${failures} |`);
    }
    return lines.join("\n") + "\n";
}

let activePool = null;
let activeServer = null;

main()
    .then(code => {
        process.exitCode = code;
    })
    .catch(async error => {
        console.error(error);
        try {
            await activePool?.stop();
        } catch (inner) {
            // ignore
        }
        try {
            await activeServer?.close();
        } catch (inner) {
            // ignore
        }
        process.exitCode = 2;
    })
    .finally(() => {
        activePool = null;
        activeServer = null;
    });
