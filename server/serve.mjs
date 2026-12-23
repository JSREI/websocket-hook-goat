/**
 * 靶场 WebSocket 服务端 —— 零依赖，按 case 剧本驱动
 *
 * 为什么零依赖：靶场要跑在 CI 里、要能被任何语言复用、要能精确控制 RFC 帧。
 * `express` / `ws` 都不满足最后一条。这里只用 `node:http` + 自写的帧编解码。
 *
 * 路由：
 * - `GET /ws?case=<id>&tag=<tag>`   WebSocket 升级；剧本取自 case 描述
 * - `GET /harness/<file>`           页面的静态资源（harness.js / 页面脚本）
 * - `GET /case/<id>`                渲染该 case 的 harness 页面
 * - `GET /health`                   就绪探针（验证器用）
 * - `GET /__server-events`          服务端侧真实发生的收发/关闭记录（用于对照 hook 视角）
 *
 * 设计要点：
 * - 服务端把「自己做了什么」记成事件流；验证器可以拿它与 hook 的录制对照，
 *   这样断言就不只是「hook 记了几条」，还能验证「hook 记的内容与服务端一致」。
 * - 每条连接独立剧本。同一个 case 开多条连接（multi-connection 场景）互不干扰。
 *
 * 属于：server（靶场服务端）
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { Connection } from "./connection.mjs";
import { buildCase, indexOfMegaId } from "./case-space.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

/**
 * 启动靶场服务端
 *
 * @param {object} options
 * @param {number} [options.port]     0 表示随机分配
 * @param {object} [options.cases]    case 目录：id → case 描述
 * @param {string} [options.root]     静态资源根目录
 * @returns {Promise<{port: number, close: () => Promise<void>, events: object[], origin: string}>}
 */
export async function startServer(options = {}) {
    const cases = options.cases ?? {};
    const root = options.root ?? ROOT;
    /** 服务端侧事件流，验证器通过 /__server-events 读取 */
    /**
     * 服务端事件流：按 case 分桶，且有界保留
     *
     * 为什么要分桶 + 有界：
     * 早期实现是一个全局数组，`/__server-events` 每次返回「本次进程的全部事件」。
     * 在大档位下，这个响应会随运行时间线性膨胀 —— 二进制载荷的 base64
     * 更是几十 KB 一条。实测后果是：跑到几百条以后，单次拉取从毫秒级
     * 变成几十 MB，case 开始偶发超时，报告里出现「页面探针不可用」
     * 这种与 hook 无关的假失败。
     *
     * 现在：每个 case 一个桶；桶总数有上限（够覆盖并发窗口），
     * 超出的按最早插入顺序淘汰。查询走 `?case=<id>`，响应大小与历史无关。
     */
    const eventsByCase = new Map();
    const EVENT_CASE_LIMIT = 512;

    function recordEvent(event) {
        const caseId = event.caseId ?? "";
        let bucket = eventsByCase.get(caseId);
        if (!bucket) {
            bucket = [];
            eventsByCase.set(caseId, bucket);
            if (eventsByCase.size > EVENT_CASE_LIMIT) {
                const oldest = eventsByCase.keys().next().value;
                eventsByCase.delete(oldest);
            }
        }
        if (bucket.length < 4096) {
            bucket.push(event);
        }
    }
    /**
     * mega 档的 case 只在「用到的这一瞬间」构造
     *
     * 空间有几百亿条，不能预生成也不能缓存成表；但同一个 case 会被
     * 「页面渲染 + 一条或多条连接升级」重复请求，缓存少量就能省掉重复解析。
     * 缓存是纯函数结果的 memo，不会改变任何 case 的语义。
     */
    const megaCache = new Map();
    const MEGA_CACHE_LIMIT = 2048;

    function resolveCase(caseId) {
        if (cases[caseId]) {
            return cases[caseId];
        }
        // 故障核对档（--tier fault）把 case id 变成 <orig>__fault-<key>；
        // 页面与服务端必须都按「原始 id」取剧本，否则会退化成默认 echo。
        // 形式：<orig>__fault-<key> 或 <orig>__fault-<key>__<token>
        const faultMatch = /^(.+)__fault-[a-z-]+(?:__[0-9a-z]+)?$/i.exec(caseId);
        if (faultMatch && cases[faultMatch[1]]) {
            return cases[faultMatch[1]];
        }
        const index = indexOfMegaId(caseId);
        if (index === null) {
            return undefined;
        }
        if (megaCache.has(index)) {
            return megaCache.get(index);
        }
        const built = buildCase(index);
        if (!built) {
            return undefined;
        }
        if (megaCache.size >= MEGA_CACHE_LIMIT) {
            megaCache.clear();
        }
        megaCache.set(index, built);
        return built;
    }
    /**
     * 已升级的 WebSocket socket
     *
     * 必须自己记着：`upgrade` 之后 socket 仍被 `net.Server._connections`
     * 统计，`server.close()` 会一直等它们结束。测试进程结束时如果不主动
     * destroy，close 的 Promise 永不 resolve —— 实测表现为「用例全过、
     * 报告没写、退出码 0」。
     */
    const sockets = new Set();

    const server = http.createServer((request, response) => {
        const parsed = new url.URL(request.url ?? "/", "http://127.0.0.1");
        try {
            routeHttp(request, response, parsed, resolveCase, root, eventsByCase, cases);
        } catch (error) {
            response.writeHead(500, {"Content-Type": "text/plain; charset=utf-8"});
            response.end(`靶场服务端错误：${String(error && error.stack || error)}`);
        }
    });

    // 不设 maxConnections：数万 case 的执行需要并行连接
    server.on("upgrade", (request, socket) => {
        const parsed = new url.URL(request.url ?? "/", "http://127.0.0.1");
        if (parsed.pathname !== "/ws") {
            socket.destroy();
            return;
        }
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        const caseId = parsed.searchParams.get("case") ?? "";
        const tag = parsed.searchParams.get("tag") ?? "";
        const caseDef = resolveCase(caseId);
        // 故障核对档的 caseId 是 <orig>__fault-<key>；事件必须记到「原始 id」，
        // 否则验证器按原 id 查询时拿到空数组，会误判成「服务端没建立连接」。
        const faultStripped = /^(.+)__fault-[a-z-]+(?:__[0-9a-z]+)?$/i.exec(caseId);
        // 找不到 case 时仍允许连接，用默认 echo：让「页面能连上」这类基础断言始终成立
        const script = chooseScript(caseDef, tag);
        const connection = new Connection(socket, {
            script,
            // 子协议覆盖：页面声明 list、服务端选 superchat，是真实的协商结果
            protocol: caseDef && caseDef.expect && caseDef.expect.connection
                ? caseDef.expect.connection.protocol : undefined,
            path: parsed.pathname,
            onEvent: event => {
                recordEvent({
                    ...event,
                    caseId: faultStripped ? faultStripped[1] : caseId,
                    tag,
                    // 字节对象不可序列化，转成 base64 与长度
                    bytes: event.bytes ? Buffer.from(event.bytes).toString("base64") : undefined,
                    bytesLength: event.bytes ? event.bytes.length : undefined,
                });
            },
        });
        connection.upgrade(request.headers);
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port ?? 0, "127.0.0.1", () => {
            server.removeListener("error", reject);
            resolve();
        });
    });

    const port = server.address().port;

    return {
        port,
        origin: `http://127.0.0.1:${port}`,
        /** 按 case 取事件（兼容旧调用） */
        eventsOf(caseId) {
            return eventsByCase.get(caseId) ?? [];
        },
        async close() {
            // 断开两类连接：
            // 1. keep-alive HTTP（fetch 读 /__server-events 会保持连接）
            // 2. 已升级的 WebSocket（net.Server 会等它们结束）
            for (const socket of sockets) {
                try {
                    socket.destroy();
                } catch (error) {
                    // ignore
                }
            }
            sockets.clear();
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        },
    };
}

/**
 * 选剧本
 *
 * `tag` 让同一 case 的多条连接拿到不同剧本（multi-connection 场景）：
 * case 描述里 `scripts.<tag>` 优先，其次 `script`，都没有就用默认 echo。
 *
 * @param {object|undefined} caseDef
 * @param {string} tag
 */
export function chooseScript(caseDef, tag) {
    if (caseDef && caseDef.scripts && tag && caseDef.scripts[tag]) {
        return caseDef.scripts[tag];
    }
    if (caseDef && caseDef.script) {
        return caseDef.script;
    }
    return {};
}

/**
 * HTTP 路由
 *
 * 页面、探针、case 渲染都在这里；渲染结果直接内联进 HTML，
 * 保持「case 脚本就是页面自己的脚本」这一真实时序。
 */
function routeHttp(request, response, parsed, resolveCase, root, eventsByCase, cases) {
    const pathname = parsed.pathname;

    if (pathname === "/health") {
        // mega 空间的大小不在 health 里算（首次枚举组合有几十毫秒开销，
        // 而 health 是验证器的就绪探针，必须足够轻）
        sendJson(response, 200, {ok: true, cases: Object.keys(cases).length});
        return;
    }

    if (pathname === "/__server-events") {
        // ?case=<id>：只返回该 case 的事件（大档位必须用这个）
        const caseId = parsed.searchParams.get("case");
        if (caseId !== null) {
            sendJson(response, 200, {events: eventsByCase.get(caseId) ?? []});
            return;
        }
        const all = [];
        for (const bucket of eventsByCase.values()) {
            all.push(...bucket);
        }
        sendJson(response, 200, {events: all});
        return;
    }

    if (pathname === "/ws") {
        // 非升级请求落到这里：告诉调用方必须走 WebSocket
        sendJson(response, 426, {error: "需要 WebSocket 升级"});
        return;
    }

    if (pathname.startsWith("/cases/")) {
        const caseId = decodeURIComponent(pathname.slice("/cases/".length));
        const file = path.join(root, "cases", "templates", `${caseId}.js`);
        if (!fs.existsSync(file)) {
            response.writeHead(404, {"Content-Type": "text/plain; charset=utf-8"});
            response.end("找不到 case 脚本：" + caseId);
            return;
        }
        serveFile(response, file, "text/javascript; charset=utf-8");
        return;
    }

    // /warmup：验证器的「首次页面导航」预热页
    //
    // 为什么单独一个路由，而不是复用某个 case：
    // 服务端事件按 case id 分桶。预热页面如果复用真实 case 的 id，
    // 它建立的连接会把事件写进那个 case 的桶里，断言就会看到
    // 「hook send=1，服务端实收=9」这种假失败。
    // 预热页因此使用独立 id（实际不建立任何 WebSocket），只热身
    // 「导航 + document-start 注入 hook」这条路径。
    if (pathname === "/warmup") {
        response.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
        });
        response.end("<!doctype html><meta charset=\"utf-8\"><title>warmup</title><h1>warmup</h1>");
        return;
    }

    if (pathname.startsWith("/harness/")) {
        const name = pathname.slice("/harness/".length);
        const file = path.join(root, "harness", name);
        // 日志里的 404 大多是浏览器自己请求的 favicon 之类；只有 harness
        // 文件真的缺失才需要报错（那会让整个页面跑不起来）
        if (name.includes("/") || name.includes("..")) {
            response.writeHead(404, {"Content-Type": "text/plain; charset=utf-8"});
            response.end("非法路径");
            return;
        }
        if (!fs.existsSync(file)) {
            response.writeHead(404);
            response.end();
            return;
        }
        serveFile(response, file, contentTypeOf(name));
        return;
    }

    if (pathname === "/" || pathname === "/index.html") {
        const file = path.join(root, "index.html");
        if (fs.existsSync(file)) {
            serveFile(response, file, "text/html; charset=utf-8");
        } else {
            response.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
            response.end("<!doctype html><title>WebSocket Hook Goat</title><h1>靶场服务已启动</h1>");
        }
        return;
    }

    // /case/<id>：渲染该 case 的页面
    //
    // mega 档的 id 就是空间索引：`/case/mega-0000000000000001`
    if (pathname.startsWith("/case/")) {
        const caseId = decodeURIComponent(pathname.slice("/case/".length));
        const caseDef = resolveCase(caseId);
        if (!caseDef) {
            response.writeHead(404, {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store"});
            response.end("找不到 case：" + caseId);
            return;
        }
        const page = renderCasePage(caseDef.id ?? caseId, caseDef);
        response.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            // 靶场页面频繁导航，必须彻底禁用缓存，否则验证器会拿到旧页面
            "Cache-Control": "no-store",
        });
        response.end(page);
        return;
    }

    response.writeHead(404, {"Content-Type": "text/plain; charset=utf-8"});
    response.end("没有这个路由：" + pathname);
}

/** 写 JSON 并处理序列化失败 */
function sendJson(response, status, value) {
    let body;
    try {
        body = JSON.stringify(value);
    } catch (error) {
        body = JSON.stringify({error: String(error)});
    }
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    });
    response.end(body);
}

function serveFile(response, file, contentType) {
    const content = fs.readFileSync(file, "utf8");
    response.writeHead(200, {"Content-Type": contentType, "Cache-Control": "no-store"});
    response.end(content);
}

function contentTypeOf(name) {
    if (name.endsWith(".js")) {
        return "text/javascript; charset=utf-8";
    }
    if (name.endsWith(".css")) {
        return "text/css; charset=utf-8";
    }
    if (name.endsWith(".html")) {
        return "text/html; charset=utf-8";
    }
    return "text/plain; charset=utf-8";
}

/**
 * 渲染 case 页面
 *
 * 页面脚本由 case 的 `script` 字段提供（由 `tools/generate.mjs` 生成到
 * `cases/templates/<id>.js`，再在运行时以真实 `<script>` 引入）。
 *
 * 关键：case 脚本是普通外链脚本，与真实站点相同——浏览器先执行 hook
 * （由验证器在 document-start 注入），再执行页面脚本。顺序不可伪造。
 */
export function renderCasePage(caseId, caseDef) {
    const title = escapeHtml(caseDef?.title ?? caseId);
    const summary = escapeHtml(caseDef?.summary ?? "");
    // WebSocket 地址由页面按自身 origin 拼，服务端不假设自己监听的端口
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<script>
// 这两个变量必须早于任何脚本：harness 与 hook 都依赖它们理解「当前是哪个 case」
window.__GOAT_CASE_ID = ${JSON.stringify(caseId)};
window.__GOAT_CASE = ${serializeForScript(caseDef)};
window.__GOAT_WS_BASE = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
</script>
<script src="/harness/harness.js"></script>
</head>
<body>
<h1>${title}</h1>
<p id="summary">${summary}</p>
<pre id="log"></pre>
${caseDef && typeof caseDef.pageCode === "string" ? `<script>\n${caseDef.pageCode}\n</scr` + `ipt>` : ""}
<script src="/harness/runner.js"></script>
</body>
</html>`;
}

/**
 * 把 case 描述序列化进页面
 *
 * 页面只需要 `spec` / `expect` / 元信息；`check` 是服务端侧函数，
 * 不能（也不应该）进页面。`pageCode` 单独作为 <script> 注入。
 */
function serializeForScript(caseDef) {
    if (!caseDef) {
        return "null";
    }
    const {check, pageCode, ...rest} = caseDef;
    // 防止 `</script>` 截断：JSON 里的 `<` 全部转义
    return JSON.stringify(rest).replace(/</g, "\\u003c");
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}
