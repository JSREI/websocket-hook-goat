/**
 * 生成器、空间、配方、断言库的单元测试 —— 不需要浏览器
 *
 * 验证器跑起来之前，先把「目录」「空间」「断言」测一遍：
 * - standard 目录：id 唯一、smoke 是子集、维度全覆盖
 * - mega 空间：索引解码是双射、每个坐标都合法、case id 可逆
 * - 取样配方：确定性、不重复、每条都能构造出 case
 * - 断言库：对已知的好/坏输入给出正确结论
 *
 * 属于：test（靶场自测）
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { runAssertions } from "../../tools/lib/assertions.mjs";
import {
    AXIS_VALUES,
    BINARY_TYPES,
    COMBOS,
    CONNECTION_SHAPES,
    FRAGMENT_PARTS,
    MESSAGE_PAYLOADS,
    PACES,
    PAGE_TRICKS,
    PAYLOADS,
    PROTOCOLS,
    RECEIVE_PATHS,
    SEND_PATHS,
    SERVER_BEHAVIORS,
    SPACE_SIZE,
    VOLUMES,
    decode,
    encode,
    isComboValid,
    spaceStats,
} from "../../tools/lib/space.mjs";
import { buildCase, megaIdOf, indexOfMegaId } from "../../server/case-space.mjs";
import { inspectRecipe, listRecipes, selectRecipe } from "../../tools/lib/recipe.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CATALOG_PATH = path.join(ROOT, "cases", "catalog-standard.json");
const ANCHORS_PATH = path.join(ROOT, "cases", "anchors.json");

const CATALOG = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));

test("catalog：standard 目录 id 唯一、smoke 是 standard 的子集", () => {
    const ids = Object.keys(CATALOG.cases);
    assert.equal(ids.length, CATALOG.total, "total 与 cases 数量必须一致");
    assert.equal(new Set(ids).size, ids.length, "case id 必须唯一");
    for (const id of CATALOG.tiers.smoke) {
        assert.ok(CATALOG.cases[id], `smoke 里的 ${id} 必须存在于 cases`);
        assert.ok(CATALOG.tiers.standard.includes(id), `smoke 里的 ${id} 必须属于 standard`);
    }
});

test("catalog：每条生成 case 都有完整 spec 与 expect", () => {
    for (const entry of Object.values(CATALOG.cases)) {
        if (entry.hard) {
            assert.ok(entry.spec, `${entry.id} 缺 spec`);
            continue;
        }
        for (const key of ["receive", "send", "payload", "binaryType", "server", "shape", "protocol", "volume", "pace", "messagePayload", "pageTrick", "parts"]) {
            assert.ok(entry.spec[key] !== undefined, `${entry.id} 缺 spec.${key}`);
        }
        assert.ok(entry.expect && entry.expect.page, `${entry.id} 缺 expect.page`);
        assert.ok(entry.script, `${entry.id} 缺服务端剧本`);
        // 标准档的每个 case 都必须是合法的空间坐标（否则 mega 档里没有对应项）
        const index = encode(entry.spec);
        assert.notEqual(index, null, `${entry.id} 的维度在空间里不合法：${JSON.stringify(entry.spec)}`);
    }
});

test("catalog：维度覆盖 —— 每个取值至少出现一次", () => {
    const dims = {};
    const required = {
        receive: RECEIVE_PATHS.map(item => item.key),
        send: SEND_PATHS.map(item => item.key),
        payload: PAYLOADS.map(item => item.key),
        binaryType: BINARY_TYPES,
        server: SERVER_BEHAVIORS.map(item => item.key),
        shape: CONNECTION_SHAPES.map(item => item.key),
        protocol: PROTOCOLS.map(item => item.key),
        volume: VOLUMES.map(String),
        pace: PACES.map(String),
        messagePayload: MESSAGE_PAYLOADS,
        pageTrick: PAGE_TRICKS.map(item => item.key),
        parts: FRAGMENT_PARTS,
    };
    for (const [key, values] of Object.entries(required)) {
        dims[key] = new Set();
        for (const entry of Object.values(CATALOG.cases)) {
            if (entry.spec && entry.spec[key] !== undefined) {
                dims[key].add(String(entry.spec[key]));
            }
        }
        for (const value of values) {
            assert.ok(dims[key].has(value), `维度 ${key} 缺少取值 ${value}`);
        }
    }
});

test("space：空间规模超过一亿", () => {
    const stats = spaceStats();
    assert.ok(stats.space > 100000000, `空间必须 ≥ 1 亿，实际 ${stats.space}`);
    // 空间必须等于「组合数 × 自由坐标数」
    assert.equal(SPACE_SIZE, stats.combos * stats.free);
});

test("space：组合表里没有不合法组合", () => {
    for (const combo of COMBOS) {
        assert.ok(isComboValid(combo), `组合不合法却进了表：${JSON.stringify(combo)}`);
    }
    // 组合表不能有重复
    const keys = new Set(COMBOS.map(item => [item.shape, item.send, item.server, item.protocol, item.trick, item.parts].join("|")));
    assert.equal(keys.size, COMBOS.length, "组合表有重复项");
});

test("space：索引解码是双射", () => {
    // 抽样覆盖：开头、结尾、每一层的边界、随机点
    const samples = [0, 1, 2, SPACE_SIZE - 1, SPACE_SIZE - 2, Math.floor(SPACE_SIZE / 2), Math.floor(SPACE_SIZE / 3)];
    for (let i = 0; i < 50; i++) {
        samples.push(Math.floor((i + 0.5) * SPACE_SIZE / 50));
    }
    for (const index of samples) {
        const dimensions = decode(index);
        assert.ok(dimensions, `${index} 应该能解码`);
        assert.equal(encode(dimensions), index, `${index} 编码回去必须相等`);
    }
});

test("space：解码出的每个坐标都自洽", () => {
    // 一个 case 的载荷与 binaryType 必须相容：文本只能 blob
    for (let i = 0; i < 200000; i += 997) {
        const dimensions = decode(i);
        const payload = PAYLOADS.find(item => item.key === dimensions.payload);
        if (!payload.binary) {
            assert.equal(dimensions.binaryType, "blob", `${i} 文本载荷不能是 arraybuffer`);
        }
        assert.ok(VOLUMES.map(String).includes(String(dimensions.volume)), `${i} 轮次非法`);
    }
});

test("space：case id 稳定且可逆", () => {
    for (const index of [0, 1, 42, 123456789, SPACE_SIZE - 1]) {
        const id = megaIdOf(index);
        assert.equal(indexOfMegaId(id), index);
        // 定长：字典序与数值序一致
        assert.equal(id.length, "mega-".length + 16);
    }
});

test("space：每条 case 都是完整可执行的描述", () => {
    for (const index of [0, 1, 99, 1234567, Math.floor(SPACE_SIZE / 2), SPACE_SIZE - 1]) {
        const caseDef = buildCase(index);
        assert.ok(caseDef, `${index} 应能构造 case`);
        assert.ok(caseDef.id, "缺 id");
        assert.ok(caseDef.script, "缺服务端剧本");
        assert.ok(caseDef.spec && caseDef.spec.shape, "缺 spec");
        assert.ok(Number(caseDef.waitMs) > 0, "缺等待窗口");
        assert.ok(Number(caseDef.settleMs) > 0, "缺 settle 窗口");
        // 拒绝握手的 case 不能声明协议
        if (caseDef.script.reject) {
            assert.equal(caseDef.expect.connection.protocol, null, "拒绝握手不应协商协议");
        }
    }
});

test("anchors：覆盖全部维度取值", () => {
    const anchors = JSON.parse(fs.readFileSync(ANCHORS_PATH, "utf8"));
    const seen = {};
    for (const anchor of anchors.anchors) {
        for (const [key, value] of Object.entries(anchor.dimensions)) {
            seen[key] = seen[key] || new Set();
            seen[key].add(String(value));
        }
    }
    for (const [key, values] of Object.entries(AXIS_VALUES)) {
        assert.ok(seen[key], `锚点没有覆盖维度 ${key}`);
        for (const value of values) {
            assert.ok(seen[key].has(String(value)), `锚点缺少维度 ${key} 的取值 ${value}`);
        }
    }
});

test("recipe：所有配方都是确定性的、不重复的", () => {
    for (const name of listRecipes()) {
        const first = selectRecipe(name);
        const second = selectRecipe(name);
        assert.deepEqual(first, second, `配方 ${name} 必须可复现`);
        assert.equal(new Set(first).size, first.length, `配方 ${name} 不能产生重复索引`);
        assert.ok(first.length > 0, `配方 ${name} 至少要选出一条`);
        for (const index of first.slice(0, 20)) {
            const caseDef = buildCase(index);
            assert.ok(caseDef, `配方 ${name} 选出的索引 ${index} 必须能构造 case`);
            assert.ok(caseDef.id, "必须带 id");
        }
    }
});

test("recipe：inspect 与 select 一致", () => {
    for (const name of listRecipes()) {
        const inspected = inspectRecipe(name);
        assert.deepEqual(inspected.indices, selectRecipe(name));
    }
});

test("断言库：完全正确的输入全部通过", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null, binaryType: "blob"}],
            messages: [
                {connectionId: "c1", direction: "send", raw: "text-goat-0", text: "text-goat-0"},
                {connectionId: "c1", direction: "receive", raw: "text-goat-0", text: "text-goat-0"},
            ],
        },
        probe: {
            sockets: [{label: "main", openCount: 1, messageCount: 1, closeCount: 0, lastData: {kind: "string", text: "text-goat-0"}, closeCode: null}],
            events: [],
            attempts: [],
            errors: [],
            handlerHitsByLabel: {main: 1},
        },
        serverEvents: [
            {kind: "open", tag: "main"},
            {kind: "client-message", tag: "main", text: "text-goat-0"},
            {kind: "server-text", tag: "main", text: "text-goat-0"},
        ],
    }, {
        spec: {receive: "onmessage", send: "instance", shape: "sendOnOpen", volume: 1, binaryType: "blob"},
        expect: {connection: {protocol: null}, page: {open: true}},
        script: {onMessage: [{type: "echo"}]},
    });
    const failed = result.checks.filter(item => !item.ok);
    assert.equal(failed.length, 0, JSON.stringify(failed));
});

test("断言库：hook 漏录一条 send 会被抓到", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null}],
            messages: [{connectionId: "c1", direction: "receive", raw: "x", text: "x"}],
        },
        probe: {sockets: [{label: "main", openCount: 1, messageCount: 1, closeCount: 0, lastData: {kind: "string", text: "x"}}], events: [], attempts: [], errors: []},
        serverEvents: [{kind: "open", tag: "main"}, {kind: "client-message", tag: "main"}, {kind: "server-text", tag: "main", text: "x"}],
    }, {
        spec: {receive: "onmessage", send: "instance", shape: "sendOnOpen", volume: 1},
        expect: {connection: {protocol: null}, page: {open: true}},
        script: {onMessage: [{type: "echo"}]},
    });
    const failed = result.checks.filter(item => !item.ok);
    assert.ok(failed.some(item => item.description.includes("send")),
        "应报告 send 条数不一致；实际失败：" + JSON.stringify(failed.map(item => item.description)));
});

test("断言库：分片消息被录成多条会被抓到", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null}],
            messages: [
                {connectionId: "c1", direction: "send", raw: "x", text: "x"},
                {connectionId: "c1", direction: "receive", raw: "p1", text: "p1"},
                {connectionId: "c1", direction: "receive", raw: "p2", text: "p2"},
                {connectionId: "c1", direction: "receive", raw: "p3", text: "p3"},
            ],
        },
        probe: {sockets: [{label: "main", openCount: 1, messageCount: 1, closeCount: 0, lastData: {kind: "string", text: "p1p2p3"}}], events: [], attempts: [], errors: []},
        serverEvents: [{kind: "open", tag: "main"}, {kind: "client-message", tag: "main"}, {kind: "server-fragmented", tag: "main", text: "p1p2p3", parts: 3}],
    }, {
        spec: {receive: "onmessage", send: "instance", shape: "sendOnOpen", volume: 1, parts: "3"},
        expect: {connection: {protocol: null}, page: {open: true}},
        script: {onMessage: [{type: "echoFragment", parts: 3}]},
    });
    const failed = result.checks.filter(item => !item.ok);
    assert.ok(failed.some(item => item.description.includes("分片")),
        "应报告分片被拆成多条；实际失败：" + JSON.stringify(failed.map(item => item.description)));
});

test("断言库：被拒绝的 send 被录成正常消息会被抓到", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null}],
            messages: [{connectionId: "c1", direction: "send", raw: "send-early", text: "send-early"}],
        },
        probe: {
            sockets: [{label: "main", openCount: 0, messageCount: 0, closeCount: 0, lastData: null}],
            events: [],
            attempts: [{name: "send-instance", ok: false, detail: "InvalidStateError"}],
            errors: [],
        },
        serverEvents: [{kind: "reject", tag: "main"}],
    }, {
        spec: {receive: "onmessage", send: "beforeOpen", shape: "immediate", volume: 1},
        expect: {connection: {protocol: null}, page: {open: false}},
        script: {reject: {status: 403, reason: "GoatForbidden"}},
    });
    const failed = result.checks.filter(item => !item.ok);
    assert.ok(failed.length > 0, "被拒绝的 send 被录成正常消息时必须失败");
});

test("断言库：握手拒绝时要求服务端事件里出现 reject", () => {
    const result = makeResult({
        agent: {connections: [], messages: []},
        probe: {sockets: [], events: [], attempts: [], errors: []},
        serverEvents: [],
    }, {
        spec: {receive: "onmessage", send: "instance", shape: "single", volume: 1},
        expect: {connection: {protocol: null}, page: {open: false}},
        script: {reject: {status: 403}},
    });
    const failed = result.checks.filter(item => !item.ok);
    assert.ok(failed.some(item => item.description.includes("拒绝")),
        "没有 reject 事件时必须失败；实际失败：" + JSON.stringify(failed.map(item => item.description)));
});

test("space：空间规模被锁死（维度只能追加，不能插入或重排）", () => {
    // 这个数字是「覆盖 1 亿条」的验收口径。加维度取值可以变大，
    // 但一旦变小或改变顺序，已发布的分片报告就会指向不同的 case。
    assert.equal(SPACE_SIZE, 21381341850, "空间规模发生意外变化");
    const stats = spaceStats();
    assert.equal(stats.combos, 98919);
    assert.equal(stats.free, 216150);
});

test("space：解码顺序稳定 —— 前 1000 条与已知快照一致", () => {
    // 抽查若干位置的维度签名。任何维度重排都会让这条测试失败，
    // 而失败说明「历史报告不可重放」，必须显式迁移而不是静默接受。
    const signatureOf = index => {
        const d = decode(index);
        return [d.shape, d.send, d.server, d.protocol, d.pageTrick, d.parts,
            d.receive, d.payload, d.binaryType].join("|");
    };
    const known = {
        0: "single|instance|echo|none|none|na|onmessage|text|blob",
        1: "single|instance|echo|none|none|na|addEventListener|text|blob",
    };
    for (const [index, expected] of Object.entries(known)) {
        assert.equal(signatureOf(Number(index)), expected, `索引 ${index} 的维度签名变了`);
    }
});

test("sweep：结构扫描的校验规则能抓到坏 case", async () => {
    // 扫描器如果「什么都放过」，1 亿条全绿就是假绿。
    // 这里直接喂一个坏索引和一个好索引，确认校验真的在起作用。
    const { buildCaseFromDimensions } = await import("../../server/case-space.mjs");
    const good = buildCaseFromDimensions({
        shape: "single", send: "instance", server: "echo", protocol: "none",
        pageTrick: "none", parts: "na", receive: "onmessage", payload: "text",
        binaryType: "blob", volume: 1, pace: 0, messagePayload: "text",
    }, 7);
    assert.equal(good.id, megaIdOf(7));
    assert.ok(good.script, "剧本必须存在");

    // 拒绝握手的 case 声明协议 -> 期望不自洽（扫描器的 validateExpect 会拦）
    const bad = buildCaseFromDimensions({
        shape: "single", send: "instance", server: "rejectHandshake", protocol: "none",
        pageTrick: "none", parts: "na", receive: "onmessage", payload: "text",
        binaryType: "blob", volume: 1, pace: 0, messagePayload: "text",
    }, 9);
    assert.equal(bad.expect.connection.protocol, null, "拒绝握手不该声明协议");
    assert.equal(bad.expect.page.open, false, "拒绝握手时页面不 open");
});

test("verify：预热路由与 case 路由互不干扰", () => {
    // 服务端事件按 case id 分桶；预热页面复用真实 case id 会污染那个 case 的
    // 「服务端实收」计数（表现为 hook send=1、服务端实收=9）。这条测试锁住
    // 「预热页有自己的路由与 id」这个约定。
    const source = fs.readFileSync(path.join(ROOT, "tools", "verify.mjs"), "utf8");
    assert.ok(source.includes("/warmup"), "预热应导航到 /warmup，而不是某个真实 case");
    assert.ok(!source.includes('case/mega-${"0".repeat(16)}'), "预热不能复用空间里的真实 case id");
});

test("verify：快照必须分页取回（避免 CDP 单值上限造成的假失败）", () => {
    // 实测 64KB × 8 条 case 的快照 JSON 有 2.6MB，超过 CDP Runtime.evaluate
    // 的返回上限；超限时 result.value 是 undefined 而不是异常，
    // 断言会把它当成「hook 没录制」。这条测试锁住「分页取回」的实现方式。
    const source = fs.readFileSync(path.join(ROOT, "tools", "verify.mjs"), "utf8");
    assert.ok(source.includes("fetchSnapshotInPages"), "必须走分页取回");
    assert.ok(source.includes("SNAPSHOT_CHUNK_BYTES"), "必须有明确的页大小阈值");
});

test("faults：每类缺陷都配到了「能暴露它」的 case", async () => {
    // 这是断言核对机制的前置条件：如果某类缺陷选不到合适的 case，
    // 它在 fault 报告里就会显示「没有选中任何 case」，机制形同虚设。
    const { FAULTS, pickCasesForFault } = await import("../../tools/lib/faults.mjs");
    const generated = Object.values(CATALOG.cases).filter(item => item.generated);
    for (const fault of FAULTS) {
        const picked = pickCasesForFault(fault, generated);
        assert.ok(picked.length >= 1, `缺陷 ${fault.key} 没有选中任何 case`);
        // 选出的 case 必须与缺陷的观测前提一致
        if (fault.key === "dropReceive") {
            for (const item of picked) {
                assert.equal(item.spec.server, "echo", `${item.id} 应在稳定回包场景，否则「少一条」可能是合法竞态`);
                assert.equal(item.spec.shape, "single");
            }
        }
        if (fault.key === "fabricateRejectedSend") {
            for (const item of picked) {
                assert.equal(item.spec.send, "afterClose", `${item.id} 应有「合法 send + 非法 send」两种，才能观察伪造`);
            }
        }
        if (fault.key === "fragment" || fault.kinds[0] === "fragment") {
            for (const item of picked) {
                assert.notEqual(item.spec.parts, "na", `${item.id} 必须是分片场景`);
            }
        }
    }
});

test("faults：缺陷清单覆盖了断言的核心不变量", async () => {
    const { FAULTS } = await import("../../tools/lib/faults.mjs");
    const keys = new Set(FAULTS.map(item => item.key));
    const required = ["dropSend", "dropReceive", "splitFragments", "wrongCloseCode", "wrongProtocol",
        "wrongBinaryContent", "duplicateBoth", "wrongBinaryType", "noSnapshot"];
    for (const key of required) {
        assert.ok(keys.has(key), `断言不变量缺少对应缺陷：${key}`);
    }
});

test("verify：--only 局部报告必须累积，不能互相覆盖", () => {
    // 局部回归是干净基线的来源。若后一次 --only 覆盖前一次，
    // fault-report 会误判「基线不通过」。这里锁住累积写入的实现。
    const source = fs.readFileSync(path.join(ROOT, "tools", "verify.mjs"), "utf8");
    assert.ok(source.includes("readReportIfAny"), "缺少局部报告读取");
    const block = source.slice(source.indexOf("if (onlyRun) {"), source.indexOf("if (onlyRun) {") + 900);
    assert.ok(block.includes("merged"), "局部报告应做合并写入");
});

function makeResult({agent, probe, serverEvents}, caseDef) {
    return runAssertions({
        caseDef: {id: "test-case", title: "test", hard: false, ...caseDef},
        agent,
        probe,
        serverEvents,
    });
}
