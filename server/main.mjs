/**
 * 靶场服务端入口 —— 手动调试用
 *
 * 用法：
 *   node server/main.mjs [--port 10086]
 *
 * 验证器（tools/verify.mjs）自己也会拉起服务端，这个入口是给人用的：
 * 浏览器打开
 *   http://127.0.0.1:10086/case/<standard-case-id>   物化目录里的 case
 *   http://127.0.0.1:10086/case/mega-<16 位数字>    空间里的任意一条 case
 * 就能手动体验。
 *
 * 属于：server（靶场服务端）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { startServer } from "./serve.mjs";
import { SPACE_SIZE, formatCount } from "./case-space.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CATALOG = path.join(ROOT, "cases", "catalog-standard.json");
const ANCHORS = path.join(ROOT, "cases", "anchors.json");

function argValue(flag, fallback = null) {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const port = Number(argValue("--port", "10086"));

if (!fs.existsSync(CATALOG)) {
    console.error(`找不到 ${path.relative(ROOT, CATALOG)}，请先运行 npm run generate`);
    process.exit(2);
}

const catalog = JSON.parse(fs.readFileSync(CATALOG, "utf8"));
const cases = catalog.cases;
const server = await startServer({port, cases});
console.log(`靶场已启动：${server.origin}`);
console.log(`standard case：${Object.keys(cases).length} 条（smoke ${catalog.tiers.smoke.length} 条）`);
console.log(`mega 空间：${formatCount(SPACE_SIZE)} 条（case id 即索引，按需构造）`);
for (const id of Object.keys(cases).slice(0, 6)) {
    console.log(`  ${server.origin}/case/${id}  —  ${cases[id].title ?? id}`);
}
if (Object.keys(cases).length > 6) {
    console.log(`  … 其余 ${Object.keys(cases).length - 6} 个`);
}
if (fs.existsSync(ANCHORS)) {
    const anchors = JSON.parse(fs.readFileSync(ANCHORS, "utf8"));
    const first = anchors.anchors[0];
    if (first) {
        console.log(`mega 示例：${server.origin}/case/${first.id}  —  ${first.title}`);
    }
}
console.log("Ctrl+C 退出");
