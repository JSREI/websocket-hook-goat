/**
 * 靶场服务端入口 —— 手动调试用
 *
 * 用法：
 *   node server/main.mjs [--port 10086]
 *
 * 验证器（tools/verify.mjs）自己也会拉起服务端，这个入口是给人用的：
 * 浏览器打开 http://127.0.0.1:10086/case/<id> 就能手动体验。
 *
 * 属于：server（靶场服务端）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { startServer } from "./serve.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CATALOG = path.join(ROOT, "cases", "catalog.json");

function argValue(flag, fallback) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const port = Number(argValue("--port", "10086"));

if (!fs.existsSync(CATALOG)) {
    console.error("找不到 cases/catalog.json，请先运行 npm run generate");
    process.exit(2);
}

const catalog = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
const cases = catalog.cases;
const server = await startServer({port, cases});
console.log(`靶场已启动：${server.origin}`);
console.log(`case 总数：${Object.keys(cases).length}`);
for (const id of Object.keys(cases).slice(0, 8)) {
    console.log(`  ${server.origin}/case/${id}  —  ${cases[id].title ?? id}`);
}
if (Object.keys(cases).length > 8) {
    console.log(`  … 其余 ${Object.keys(cases).length - 8} 个`);
}
console.log("Ctrl+C 退出");
