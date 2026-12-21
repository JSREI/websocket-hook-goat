/**
 * 导出站点的演示数据
 *
 * 为什么需要这一步：站点运行在浏览器里、不能读仓库的文件系统，
 * 但它又必须展示「真实存在的 case」而不是手写的假例子。
 * 这里把锚点（覆盖全部维度取值的固定索引）连同它们的服务端剧本
 * 一起序列化成 `src/data/anchors.json`，由 Vite 打包进站点。
 *
 * 数据来源与验证器完全相同：`cases/anchors.json` + `server/case-space.mjs`。
 * 因此站点上「在线跑一条 case」跑的就是验收时用的同一个剧本。
 *
 * 用法：
 *   node website/scripts/export-data.mjs
 *
 * 属于：website（官网构建）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { buildCase } from "../../server/case-space.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const ANCHORS = path.join(ROOT, "cases", "anchors.json");
const OUT = path.join(ROOT, "website", "src", "data", "anchors.json");

if (!fs.existsSync(ANCHORS)) {
  console.error(`找不到 ${path.relative(ROOT, ANCHORS)}，请先运行 npm run generate`);
  process.exit(2);
}

const anchors = JSON.parse(fs.readFileSync(ANCHORS, "utf8"));

/**
 * 站点只展示「可在线演示」的 case
 *
 * 过滤原因不是嫌多，而是有些 case 在浏览器里跑没有可观察的结果：
 * 例如握手拒绝（要模拟）、纯 ping（页面收不到 message）。
 * 这里只保留「页面能发、服务端会回、结果肉眼可见」的子集。
 */
const PLAYABLE_SERVERS = new Set([
  "echo",
  "echoFragment",
  "burst",
  "delayed",
  "openReply",
  "doubleReply",
  "replyNonce",
  "closeAfterReply",
  "echoCloseImmediate",
  "closeOnOpen",
]);

const PLAYABLE_SHAPES = new Set(["single", "sendOnOpen", "sendOnOpenTwice", "sendAfterOpen", "two", "twoMixed", "pageClose"]);

const playable = anchors.anchors
  .filter(anchor => PLAYABLE_SERVERS.has(anchor.dimensions.server) && PLAYABLE_SHAPES.has(anchor.dimensions.shape))
  .map(anchor => {
    const caseDef = buildCase(anchor.index);
    return {
      label: anchor.label,
      id: anchor.id,
      index: anchor.index,
      title: caseDef.title,
      summary: caseDef.summary,
      spec: caseDef.spec,
      script: caseDef.script,
      scripts: caseDef.scripts ?? null,
    };
  });

/**
 * 去重：同一 (shape, server, receive, payload) 的锚点只留一条
 *
 * 站点是给人看的，不需要把 197 条全部列出来；保留每个「展示维度」
 * 的第一条即可，并保留一份总数给页面显示。
 */
const seen = new Set();
const deduped = [];
for (const item of playable) {
  const key = [item.spec.shape, item.spec.server, item.spec.receive, item.spec.payload].join("|");
  if (seen.has(key)) {
    continue;
  }
  seen.add(key);
  deduped.push(item);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(
  OUT,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      sourceAnchors: anchors.count,
      playableCount: playable.length,
      cases: deduped,
    },
    null,
    2,
  ),
);

console.log(`锚点总数：${anchors.count}`);
console.log(`可在线演示：${playable.length}（去重后 ${deduped.length}）`);
console.log(`输出：${path.relative(ROOT, OUT)}`);
