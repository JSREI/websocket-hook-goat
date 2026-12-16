/**
 * 靶场自测入口
 *
 * 跑法：npm test（node test/unit/run.mjs）
 *
 * 顺序有意义：先测帧编解码（服务端地基），再测剧本与渲染，最后测生成器与断言。
 * 前面的错会让后面的测试失去意义。
 *
 * 属于：test（靶场自测）
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));

const FILES = [
    "frame.test.mjs",
    "server.test.mjs",
    "catalog.test.mjs",
];

for (const file of FILES) {
    const full = path.join(HERE, file);
    if (!fs.existsSync(full)) {
        console.error(`缺少测试文件：${full}`);
        process.exit(2);
    }
}

// node:test 会在导入时自动注册；一次性导入所有文件
for (const file of FILES) {
    await import(url.pathToFileURL(path.join(HERE, file)).href);
}
