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

const CHROME_CANDIDATES = [
    "/home/cc11001100/.cache/ms-playwright/chromium-1217/chrome-linux64/chrome",
    "/home/cc11001100/.cache/ms-playwright/chromium-1217/chrome-linux/chrome",
    "/home/cc11001100/.cache/ms-playwright/chromium-1169/chrome-linux/chrome",
    "/home/cc11001100/.cache/ms-playwright/chromium-1140/chrome-linux/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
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
