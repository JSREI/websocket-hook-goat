/**
 * 生成器与断言库的单元测试 —— 不需要浏览器
 *
 * 验证器跑起来之前，先把「case 目录」与「断言逻辑」测一遍：
 * - 目录的 id 唯一、smoke 是 standard 的子集、维度全覆盖
 * - 断言库对已知的好/坏输入给出正确结论
 *
 * 属于：test（靶场自测）
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import { runAssertions } from "../../tools/lib/assertions.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, "cases", "catalog.json"), "utf8"));

test("catalog：standard 目录不被 full 档污染", () => {
    // 早期 bug：跑 --tier full 会把它 copy 覆盖到 catalog.json，
    // 之后 standard 档全是未知 id。这条用例保证目录文件始终是 standard。
    assert.equal(CATALOG.tier, "standard", "cases/catalog.json 必须始终是 standard 目录");
    assert.ok(!CATALOG.tiers.standard.includes("full-onmessage-instance-text-blob-echo-single-single-v1"),
        "standard 目录里不应出现 full 档才有的 id");
});

test("catalog：id 唯一、smoke 是 standard 的子集", () => {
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
        for (const key of ["receive", "send", "payload", "binaryType", "server", "shape", "protocol", "volume"]) {
            assert.ok(entry.spec[key] !== undefined, `${entry.id} 缺 spec.${key}`);
        }
        assert.ok(entry.expect && entry.expect.page, `${entry.id} 缺 expect.page`);
        assert.ok(entry.script, `${entry.id} 缺服务端剧本`);
    }
});

test("catalog：维度覆盖 —— 每个取值至少出现一次", () => {
    const dims = {
        receive: new Set(),
        send: new Set(),
        payload: new Set(),
        binaryType: new Set(),
        server: new Set(),
        shape: new Set(),
        protocol: new Set(),
    };
    for (const entry of Object.values(CATALOG.cases)) {
        if (!entry.spec) {
            continue;
        }
        for (const key of Object.keys(dims)) {
            if (entry.spec[key] !== undefined) {
                dims[key].add(String(entry.spec[key]));
            }
        }
    }
    const required = {
        receive: ["onmessage", "addEventListener", "both", "handleEvent", "once", "none"],
        send: ["instance", "prototype", "beforeOpen", "afterClose"],
        payload: ["text", "json", "empty", "utf8cn", "arraybuffer", "uint8array", "blob", "binaryLarge"],
        binaryType: ["blob", "arraybuffer"],
        server: ["echo", "echoFragment", "burst", "silent", "delayed", "closeAfterReply", "abortAfterReply", "rejectHandshake", "ping", "openReply"],
        shape: ["single", "two", "reconnect", "immediate", "sendOnOpen", "sendOnOpenTwice"],
        protocol: ["none", "single", "list"],
    };
    for (const [key, values] of Object.entries(required)) {
        for (const value of values) {
            assert.ok(dims[key].has(value), `维度 ${key} 缺少取值 ${value}`);
        }
    }
});

test("断言库：完全正确的输入全部通过", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "chat", closeCode: null}],
            messages: [
                {connectionId: "c1", direction: "send", raw: "hello-goat", text: "hello-goat"},
                {connectionId: "c1", direction: "receive", raw: "hello-goat", text: "hello-goat"},
            ],
        },
        probe: {
            sockets: [{label: "main", openCount: 1, messageCount: 1, lastData: {kind: "string", text: "hello-goat"}, closeCode: null}],
            events: [],
            attempts: [],
            errors: [],
        },
        serverEvents: [
            {kind: "open"},
            {kind: "client-message"},
            {kind: "server-text", text: "hello-goat"},
        ],
    }, {
        spec: {receive: "onmessage", send: "instance"},
        expect: {connection: {protocol: "chat"}, page: {open: true, closeCode: null}},
    });
    const failed = result.checks.filter(check => !check.ok);
    assert.equal(failed.length, 0, JSON.stringify(failed));
});

test("断言库：hook 漏录一条 send 会被抓到", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null}],
            // 服务端实收 1 条，hook 录了 0 条
            messages: [{connectionId: "c1", direction: "receive", raw: "x", text: "x"}],
        },
        probe: {sockets: [{label: "main", openCount: 1, messageCount: 1, lastData: {kind: "string", text: "x"}}], events: [], attempts: [], errors: []},
        serverEvents: [{kind: "open"}, {kind: "client-message"}, {kind: "server-text", text: "x"}],
    }, {
        spec: {receive: "onmessage", send: "instance"},
        expect: {connection: {protocol: null}, page: {open: true, closeCode: null}},
    });
    const failed = result.checks.filter(check => !check.ok);
    assert.ok(failed.some(check => check.description.includes("send")),
        "应报告 send 条数不一致；实际失败：" + JSON.stringify(failed.map(item => item.description)));
});

test("断言库：分片消息被录成多条会被抓到", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null}],
            messages: [
                {connectionId: "c1", direction: "send", raw: "x", text: "x"},
                // 服务端只发 1 条（分片 3 帧），hook 却录了 3 条
                {connectionId: "c1", direction: "receive", raw: "p1", text: "p1"},
                {connectionId: "c1", direction: "receive", raw: "p2", text: "p2"},
                {connectionId: "c1", direction: "receive", raw: "p3", text: "p3"},
            ],
        },
        probe: {sockets: [{label: "main", openCount: 1, messageCount: 1, lastData: {kind: "string", text: "p1p2p3"}}], events: [], attempts: [], errors: []},
        serverEvents: [{kind: "open"}, {kind: "client-message"}, {kind: "server-fragmented", text: "p1p2p3", parts: 3}],
    }, {
        spec: {receive: "onmessage", send: "instance"},
        expect: {connection: {protocol: null}, page: {open: true, closeCode: null}},
    });
    const failed = result.checks.filter(check => !check.ok);
    assert.ok(failed.some(check => check.description.includes("分片")),
        "应报告分片被拆成多条；实际失败：" + JSON.stringify(failed.map(item => item.description)));
});

test("断言库：被拒绝的 send 被录成正常消息会被抓到", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: null}],
            messages: [{connectionId: "c1", direction: "send", raw: "send-early", text: "send-early"}],
        },
        probe: {
            sockets: [{label: "main", openCount: 1, messageCount: 0, lastData: null}],
            events: [],
            attempts: [{name: "send-send-early", ok: false, detail: "InvalidStateError"}],
            errors: [],
        },
        serverEvents: [{kind: "open"}],
    }, {
        spec: {receive: "onmessage", send: "beforeOpen"},
        expect: {connection: {protocol: null}, page: {open: true, closeCode: null}},
    });
    const failed = result.checks.filter(check => !check.ok);
    assert.ok(failed.some(check => check.description.includes("被浏览器拒绝")),
        "应报告伪造流量；实际失败：" + JSON.stringify(failed.map(item => item.description)));
});

test("断言库：握手拒绝时要求服务端事件里出现 reject", () => {
    const result = makeResult({
        agent: {
            connections: [{connectionId: "c1", url: "ws://127.0.0.1/ws?tag=main", protocol: "", closeCode: 1006}],
            messages: [],
        },
        probe: {sockets: [{label: "main", openCount: 0, messageCount: 0}], events: [], attempts: [], errors: []},
        serverEvents: [{kind: "reject", status: 403}, {kind: "tcp-close"}],
    }, {
        spec: {receive: "onmessage", send: "instance"},
        expect: {connection: {protocol: null}, page: {open: false, closeCode: 1006}},
    });
    const failed = result.checks.filter(check => !check.ok);
    assert.ok(!failed.some(check => check.description.includes("拒绝握手")),
        "服务端已拒绝时不应报告失败；实际：" + JSON.stringify(failed.map(item => item.description)));
});

/** 构造断言输入并执行 */
function makeResult(input, caseDef) {
    return runAssertions({...input, caseDef: {...caseDef, id: "unit-case", hard: false}});
}
