/**
 * 验证器 —— 用真实浏览器 + 真实服务端，逐 case 验收 websocket-hook
 *
 * 设计原则：
 * 1. **只看公开契约**。断言只读 `$ws`（`__wsSnapshot`）的返回值与页面探针，
 *    不碰 hook 内部实现。
 * 2. **hook 总是 document-start 注入**。用 CDP 的
 *    `Page.addScriptToEvaluateOnNewDocument` 保证「hook 先于页面脚本」的
 *    真实时序，这就是油猴 / 插件的真实部署形态。
 * 3. **服务端视角对照**。每条 case 同时读服务端事件流，验证 hook 记下来的
 *    条数与内容与服务端实际收发的字节一致，而不是自娱自乐。
 * 4. **失败可解释**。报告里每个失败检查都带「期望 / 实际」。
 *
 * 用法：
 *   node tools/verify.mjs                     默认跑 standard 档
 *   node tools/verify.mjs --tier smoke        分钟级冒烟档
 *   node tools/verify.mjs --tier full         全量（需先 --full 生成）
 *   node tools/verify.mjs --only <id>[,<id>]  只跑指定 case
 *   node tools/verify.mjs --changed           只跑可能受当前 diff 影响的 case
 *   node tools/verify.mjs --bundle <path>     指定 hook 产物（默认 ../websocket-hook/dist/index.js）
 *   node tools/verify.mjs --concurrency 4     并行浏览器数（默认 CPU 一半）
 *   node tools/verify.mjs --shard 1/8         只跑第 1 片（full 档用）
 *
 * 属主：tools（靶场工具链）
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

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SIBLING = path.resolve(ROOT, "../websocket-hook");
const DEFAULT_BUNDLE = path.join(SIBLING, "dist/index.js");
const CATALOG = path.join(ROOT, "cases", "catalog.json");
const FULL_CATALOG = path.join(ROOT, "cases", "catalog-full.json");
const REPORTS = path.join(ROOT, "reports");

function argValue(flag, fallback = null) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function hasFlag(flag) {
    return process.argv.includes(flag);
}

/** 按档位 / --only / --shard 选 case */
function selectCases(catalog, tier, onlyArg, shardArg) {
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
        list = Object.values(catalog.cases);
    } else {
        list = (catalog.tiers?.[tier] ?? []).map(id => catalog.cases[id]).filter(Boolean);
    }
    if (shardArg) {
        const [indexText, totalText] = shardArg.split("/");
        const index = Number(indexText);
        const total = Number(totalText);
        if (!(index >= 1 && total >= 1 && index <= total)) {
            throw new Error(`--shard 需要形如 1/8：${shardArg}`);
        }
        list = list.filter((_, position) => position % total === index - 1);
    }
    return list;
}

/**
 * `--changed`：按 git diff 决定跑哪一档
 *
 * 保守策略：只要 `src/` 有改动就跑 standard（几分钟），否则跑 smoke。
 * 宁可多跑不可漏跑；真正的全量由 CI 定时任务跑 full。
 */
async function selectChanged(catalog) {
    const files = await new Promise(resolve => {
        const child = spawn("git", ["-C", SIBLING, "diff", "--name-only", "HEAD"], {encoding: "utf8"});
        let output = "";
        child.stdout.on("data", chunk => {
            output += chunk;
        });
        child.on("close", () => resolve(output.split("\n").map(line => line.trim()).filter(Boolean)));
    });
    const tier = files.some(file => file.startsWith("src/")) ? "standard" : "smoke";
    return selectCases(catalog, tier, null, null).map(entry => ({...entry, changedTier: tier}));
}

/**
 * 浏览器池 —— 每个 worker 一个浏览器进程
 *
 * 为什么每个 worker 独立：case 之间必须彻底隔离。同一个浏览器里
 * 前面 case 的 socket / 录制会污染后面的统计，`stats()` 断言就无法成立。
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

    /** 拿一个空闲 worker；没有就排队 */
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

/**
 * 在 worker 上执行一条 case
 *
 * 每个 case 一个独立 target：导航 → 等 `__GOAT_DONE` → 取快照 → 拉服务端事件。
 */
async function runCase(worker, caseDef, context) {
    const cdp = worker.cdp;
    const {targetId} = await cdp.call("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await cdp.call("Target.attachToTarget", {targetId, flatten: true});

    const call = (method, params = {}) => cdp.call(method, params, sessionId);
    const evaluate = async expression => {
        const response = await call("Runtime.evaluate", {
            expression,
            returnByValue: true,
            awaitPromise: true,
        });
        if (response.exceptionDetails) {
            return undefined;
        }
        // CdpClient.call 返回的已经是 message.result，取其 result.value
        return response.result?.value;
    };

    try {
        await call("Page.enable");
        await call("Runtime.enable");
        // hook 必须早于页面脚本；这是唯一能保证该时序的 CDP 调用
        await call("Page.addScriptToEvaluateOnNewDocument", {source: context.bundle});
        await call("Page.navigate", {url: `${context.origin}/case/${encodeURIComponent(caseDef.id)}`});

        // 轮询 `__GOAT_DONE`：页面脚本发完消息、标记完成后再取快照。
        // 间隔 200ms 而不是 50ms：每次 evaluate 都是一次跨进程往返，
        // 高频轮询会让页面主线程与 CDP 管道互相饿死（实测首个 case 要 29s）。
        const deadline = Date.now() + Number(caseDef.waitMs ?? 2500);
        while (Date.now() < deadline) {
            if ((await evaluate("window.__GOAT_DONE === true")) === true) {
                break;
            }
            await sleep(200);
        }
        // 给异步回填（Blob 内容、延迟动作）一点时间
        await sleep(Number(caseDef.settleMs ?? 350));

        const snapshot = await evaluate("window.__wsSnapshot ? JSON.stringify(window.__wsSnapshot({messageLimit: 500})) : null");
        const probe = await evaluate("window.GOAT ? JSON.stringify(window.GOAT.state) : null");
        const serverEvents = await fetchServerEvents(context.origin, caseDef.id);

        return {
            caseDef,
            agent: parseJson(snapshot),
            probe: parseJson(probe),
            serverEvents,
        };
    } finally {
        try {
            await cdp.call("Target.closeTarget", {targetId});
        } catch (error) {
            // ignore
        }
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

/**
 * 预热一个 worker
 *
 * 只导航到 /health 并等页面就绪；不注入 hook，避免预热页污染后续统计。
 * 失败不影响用例执行（预热只是性能优化）。
 */
async function warmUp(worker, origin) {
    try {
        const {targetId} = await worker.cdp.call("Target.createTarget", {url: "about:blank"});
        const {sessionId} = await worker.cdp.call("Target.attachToTarget", {targetId, flatten: true});
        await worker.cdp.call("Page.enable", {}, sessionId);
        await worker.cdp.call("Page.navigate", {url: `${origin}/health`}, sessionId);
        await sleep(400);
        await worker.cdp.call("Target.closeTarget", {targetId});
    } catch (error) {
        // ignore
    }
}

/**
 * 重新挂上硬案例的断言函数
 *
 * catalog.json 是纯数据，函数会被 JSON.stringify 丢掉；
 * 硬案例的 `check()` 只能从 `cases/hard/*.mjs` 重新加载并按 id 合并。
 * 这样目录仍是可 diff 的数据，而断言是真正的代码。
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

/** 拉某个 case 的服务端事件 */
async function fetchServerEvents(origin, caseId) {
    try {
        const response = await fetch(`${origin}/__server-events`);
        const payload = await response.json();
        return (payload.events ?? []).filter(event => event.caseId === caseId);
    } catch (error) {
        return [];
    }
}

async function main() {
    const tier = argValue("--tier", "standard");
    const only = argValue("--only");
    const shard = argValue("--shard");
    const bundlePath = argValue("--bundle", DEFAULT_BUNDLE);
    const concurrency = Number(argValue("--concurrency", Math.max(1, Math.floor((os.cpus()?.length ?? 2) / 2)))) || 1;

    if (!fs.existsSync(bundlePath)) {
        console.error(`找不到 hook 产物：${bundlePath}\n请先在 websocket-hook 仓库运行 npm run build，或用 --bundle 指定。`);
        return 2;
    }
    if (!fs.existsSync(CATALOG)) {
        console.error("找不到 cases/catalog.json，请先运行 npm run generate");
        return 2;
    }
    // full 档用单独的目录（十几万条，不进仓库）。
    //
    // 关键：**只读，不回写 catalog.json**。早期实现把 full 目录 copy 覆盖到
    // catalog.json，跑完一次 full 就把 standard 目录永久污染 —— 之后跑
    // standard 会拿到 full 的 id，报出大量「未知 case」。这里按 tier 决定读哪个文件。
    const catalogPath = tier === "full" && fs.existsSync(FULL_CATALOG) ? FULL_CATALOG : CATALOG;
    if (tier === "full" && !fs.existsSync(FULL_CATALOG)) {
        console.error("找不到 cases/catalog-full.json，请先运行 node tools/generate.mjs --full");
        return 2;
    }
    const chrome = findChrome();
    if (!chrome) {
        console.error("找不到 Chromium，安装 chromium 或设置 CHROME_PATH");
        return 2;
    }

    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    // 硬案例的 pageCode / check 是代码，不是数据：从源文件重新挂上
    await attachHardChecks(catalog.cases);
    if (catalog.version !== 1) {
        console.error(`catalog 版本不匹配：${catalog.version}，请重新生成`);
        return 2;
    }

    let selected;
    if (hasFlag("--changed")) {
        selected = await selectChanged(catalog);
    } else {
        selected = selectCases(catalog, tier, only, shard);
    }
    if (selected.length === 0) {
        console.error("没有选中任何 case");
        return 2;
    }

    const bundle = fs.readFileSync(bundlePath, "utf8");
    const server = await startServer({port: 0, cases: catalog.cases});
    activeServer = server;
    const pool = await new BrowserPool(chrome, concurrency).start();
    activePool = pool;
    // 预热：新建渲染器进程的首次导航要 20s+（字体/GPU 冷启动），
    // 先访问一个轻量页面，把这份开销挪出 case 计时之外。
    await Promise.all(pool.workers.map(worker => warmUp(worker, server.origin)));
    console.log(`靶场服务：${server.origin}`);
    console.log(`hook 产物：${bundlePath} (${bundle.length} bytes)`);
    console.log(`档位：${only ? "自定义" : tier}${shard ? `（分片 ${shard}）` : ""}，共 ${selected.length} 个，并发 ${concurrency}`);

    const startedAt = Date.now();
    let completed = 0;
    const results = [];

    const tasks = selected.map(caseDef => () => pool.run(async worker => {
        const startedCaseAt = Date.now();
        const result = await runCase(worker, caseDef, {
            origin: server.origin,
            bundle,
        });
        const assertions = runAssertions(result);
        const failures = assertions.checks.filter(item => !item.ok);
        const record = {
            id: caseDef.id,
            title: caseDef.title,
            group: caseDef.group,
            tier: caseDef.tier,
            hard: Boolean(caseDef.hard),
            // spec 必须进报告：能力矩阵按维度归组，不能只靠 case id 反推
            spec: caseDef.spec ?? null,
            ok: failures.length === 0,
            checks: assertions.checks,
            failures: failures.length,
            durationMs: Date.now() - startedCaseAt,
        };
        results.push(record);
        completed++;
        const icon = record.ok ? "✓" : "✗";
        const failedText = record.ok ? "" : ` — ${failures.map(item => item.description).join("；")}`;
        console.log(`  ${icon} [${String(completed).padStart(4)}/${selected.length}] ${caseDef.id} (${record.durationMs}ms)${failedText}`);
        return record;
    }));

    await Promise.all(tasks.map(task => task()));

    await pool.stop();
    await server.close();
    activePool = null;
    activeServer = null;

    const passed = results.filter(record => record.ok).length;
    const failed = results.length - passed;
    const durationMs = Date.now() - startedAt;

    fs.mkdirSync(REPORTS, {recursive: true});
    const report = {
        version: 1,
        generatedAt: new Date().toISOString(),
        tier,
        shard,
        bundle: bundlePath,
        total: results.length,
        passed,
        failed,
        durationMs,
        cases: results.sort((a, b) => (a.id < b.id ? -1 : 1)),
    };
    fs.writeFileSync(path.join(REPORTS, "verify-report.json"), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(REPORTS, "verify-report.md"), renderMarkdown(report));

    console.log(`\n通过 ${passed}，失败 ${failed}，用时 ${(durationMs / 1000).toFixed(1)}s`);
    console.log("报告：reports/verify-report.json / reports/verify-report.md");
    // 返回退出码而不是 process.exit()：同步 exit 会跳过 finally，
    // 报告的 flush 与 BrowserPool 的清理都会丢。这里让进程自然退出。
    return failed === 0 ? 0 : 1;
}

function renderMarkdown(report) {
    const lines = [
        "# 靶场验收报告",
        "",
        `- 档位：${report.tier}${report.shard ? `（分片 ${report.shard}）` : ""}`,
        `- hook 产物：\`${report.bundle}\``,
        `- 总数：${report.total}，通过：${report.passed}，失败：${report.failed}`,
        `- 用时：${(report.durationMs / 1000).toFixed(1)}s`,
        `- 生成时间：${report.generatedAt}`,
        "",
        "| case | 结论 | 失败检查 |",
        "| --- | --- | --- |",
    ];
    for (const item of report.cases) {
        const failures = item.checks.filter(item => !item.ok).map(item => item.description).join("；");
        lines.push(`| ${item.id} | ${item.ok ? "✓" : "✗"} | ${failures} |`);
    }
    return lines.join("\n") + "\n";
}

/**
 * 进程级清理：浏览器与靶场服务端必须无条件回收
 *
 * 中途抛异常（例如 worker 崩了）时如果直接退出，会留下 Chromium 子进程
 * 与监听端口；下次执行撞端口、机器越跑越卡。
 */
let activePool = null;
let activeServer = null;

/**
 * 进程级清理钩子
 *
 * 不用 `process.exit()`：它在同步阶段终止进程，后续的 finally / 报告 flush
 * 都会丢（实测 smoke 全过但 reports 目录为空）。改为设置 exitCode + 显式
 * 收尾，让 Node 自然退出。
 */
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
        // 正常路径下 main 内部已经关掉；这里兜底异常路径
        activePool = null;
        activeServer = null;
    });
