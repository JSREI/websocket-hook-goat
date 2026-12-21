/**
 * 浏览器定位与 CDP 就绪等待
 *
 * 与 websocket-hook 的 `agent/cli/browser.ts` 同源，但只保留靶场需要的部分：
 * 找 Chromium、分配端口、等 page target。
 *
 * 属于：tools（靶场工具链）
 */
import fs from "node:fs";
import net from "node:net";

/**
 * 候选浏览器的优先顺序
 *
 * 为什么 136 排在 147 前面：
 * Chrome 147 引入了 Local Network Access（LNA）权限门 —— 没有任何权限时，
 * 页面发往 localhost 的文档导航与 WebSocket 会静默挂起（连 CDP 的
 * Page.navigate 都不返回）。它拦的是**页面到本机的网络访问**，
 * 而靶场的全部流量都是「页面 ↔ 本地靶场服务端」，所以 147 直接跑不起来。
 *
 * 这不是靶场代码的问题：实测同一份代码在 Chrome 136 上全绿，
 * 在 147 上连 /health 都导航不过去（`data:` / `file:` 正常）。
 * 用户机器上装的是哪个版本，就用哪个 —— 所以这里只把**已知可用**的放前面，
 * 并把 147 留作最后兜底（未来若 LNA 有可用开关或权限模型变化，它仍是候选）。
 *
 * 若需要强指定，设 `CHROME_PATH` 即可，优先级高于本列表。
 */
const CHROME_CANDIDATES = [
    "/home/cc11001100/.cache/ms-playwright/chromium-1169/chrome-linux/chrome",
    "/home/cc11001100/.cache/ms-playwright/chromium-1140/chrome-linux/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/home/cc11001100/.cache/ms-playwright/chromium-1217/chrome-linux64/chrome",
    "/home/cc11001100/.cache/ms-playwright/chromium-1217/chrome-linux/chrome",
];

export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** 找 Chromium；找不到返回 null */
export function findChrome() {
    if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
        return process.env.CHROME_PATH;
    }
    for (const candidate of CHROME_CANDIDATES) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    const playwright = `${process.env.HOME ?? ""}/.cache/ms-playwright`;
    if (fs.existsSync(playwright)) {
        for (const entry of fs.readdirSync(playwright)) {
            for (const layout of ["chrome-linux64", "chrome-linux"]) {
                const candidate = `${playwright}/${entry}/${layout}/chrome`;
                if (fs.existsSync(candidate)) {
                    return candidate;
                }
            }
        }
    }
    return null;
}

export function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const {port} = server.address();
            server.close(() => resolve(port));
        });
    });
}

/** 等 CDP 出现一个 page target */
export async function waitForTarget(debugPort) {
    for (let attempt = 0; attempt < 80; attempt++) {
        try {
            const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
            const page = list.find(item => item.type === "page" && item.webSocketDebuggerUrl);
            if (page) {
                return page;
            }
        } catch (error) {
            // 浏览器还没就绪
        }
        await sleep(200);
    }
    throw new Error(`等待 CDP 目标超时（端口 ${debugPort}）`);
}
