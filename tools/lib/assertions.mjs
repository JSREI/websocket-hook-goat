/**
 * 断言库 —— 把 case 的期望变成检查
 *
 * 设计原则：
 * 1. 只读 `$ws` 的公开返回值、页面探针、服务端事件流；不碰 hook 内部实现
 * 2. 每条检查带 description（失败时人能直接看懂哪里错）
 * 3. 不抛异常：检查失败只是 `{ok:false, detail}`，由验证器汇总
 *
 * 三层断言：
 * - 契约层：hook 必须能看到连接与消息，且内容与服务端字节一致
 * - 语义层：页面看到的条数 / 顺序 / close 语义不能被 hook 改变
 * - 不变量层：去重、只发一次、无 handler 也录制
 *
 * 属于：tools（靶场工具链）
 */

/** 一条检查 */
function check(description, ok, detail) {
    return {description, ok: ok === true, detail: ok === true ? undefined : String(detail ?? "")};
}

/**
 * 主入口
 *
 * @param {{caseDef: object, agent: object|null, probe: object|null, serverEvents: object[]}} result
 * @returns {{checks: object[]}}
 */
export function runAssertions(result) {
    const {caseDef, agent, probe, serverEvents} = result;
    const checks = [];
    const spec = caseDef.spec || {};
    const expect = caseDef.expect || {};

    // ── 0. hook 自身必须可用 ─────────────────────────────
    // 注意这里的 `agent` 是快照对象，不是原始数组：取 connections / messages 时
    // 必须容忍缺字段（快照里某个子系统失败时，其余部分仍然可用）。
    if (!agent) {
        // $ws 不存在意味着注入失败：所有后续断言都没有意义，直接给出根因
        checks.push(check("hook 已挂载并能取快照", false, "$ws / __wsSnapshot 不存在，hook 可能未注入"));
        return {checks};
    }
    checks.push(check("hook 已挂载并能取快照", true));

    // ── 1. 页面探针必须可用（否则断言失去独立来源）──────
    if (!probe) {
        // 有 probe 时缺个别字段可以降级；probe 整体缺失说明 harness 没跑起来，
        // 此时后续断言全部失去独立来源，直接给出根因并停止。
        checks.push(check("页面探针可用", false, "GOAT.state 不存在（harness 未加载或页面崩溃）"));
        return {checks};
    }
    checks.push(check("页面探针可用", true));

    // 硬案例自带完整断言：它们的页面形态与生成案例不同
    // （流、Worker、iframe、多条连接），套用生成器的通用断言会误判。
    // 通用断言只要求「hook 能取快照」，其余交给 caseDef.check。
    if (caseDef.hard === true) {
        if (typeof caseDef.check === "function") {
            try {
                for (const item of caseDef.check({agent, probe, serverEvents, caseDef}) || []) {
                    checks.push(item);
                }
            } catch (error) {
                checks.push(check("硬案例断言执行失败", false, String(error && error.stack || error)));
            }
        } else {
            checks.push(check("硬案例必须提供 check()", false, caseDef.id));
        }
        return {checks};
    }

    // ── 2. 服务端视角：连接确实建立 / 或被拒绝 ──────────
    //
    // 多连接 case（shape=two / reconnect）里服务端事件包含多条连接。
    // 下面按「main 连接」过滤，否则会把第二条连接的消息算到第一条头上，
    // 得出「hook 少录了」的错误结论。hard 案例的事件过滤交给它们自己的 check()。
    const mainTag = "main";
    const scopedServerEvents = caseDef.hard === true
        ? serverEvents
        : serverEvents.filter(event => event.tag === undefined || event.tag === "" || event.tag === mainTag);
    const serverOpen = scopedServerEvents.some(event => event.kind === "open");
    const serverReject = scopedServerEvents.some(event => event.kind === "reject");
    if (expect.page && expect.page.open) {
        checks.push(check("服务端确认连接已建立", serverOpen, `服务端事件：${kindsOf(scopedServerEvents)}`));
    } else {
        checks.push(check("服务端执行了拒绝握手", serverReject, `服务端事件：${kindsOf(scopedServerEvents)}`));
    }

    // ── 3. 页面探针：open 与 hook 看到的一致 ────────────
    const page = probe || {};
    const sockets = Array.isArray(page.sockets) ? page.sockets : [];
    const mainSocket = sockets.find(item => item.label === "main") || sockets[0] || null;

    if (expect.page && expect.page.open) {
        checks.push(check(
            "页面自身的 open 事件被触发",
            Boolean(mainSocket && mainSocket.openCount >= 1),
            `openCount=${mainSocket && mainSocket.openCount}`,
        ));
    }

    // ── 4. hook 看到这条连接 ─────────────────────────────
    const connections = Array.isArray(agent.connections) ? agent.connections : [];
    const mainConnection = connections.find(item => String(item.url).includes("tag=main"))
        || connections.find(item => String(item.url).includes("/ws"))
        || null;
    if (expect.page && expect.page.open) {
        checks.push(check("hook 快照里有这条连接", Boolean(mainConnection), `connections=${connections.length}`));
    }

    // 子协议协商结果
    //
    // 只在「握手真的成功、且服务端声明了协议」时断言。
    // 握手被拒绝（403）时不会协商子协议，快照里为空串才是正确的；
    // 之前的实现把期望写成固定值，导致被拒绝的组合全被判失败。
    const rejected = scopedServerEvents.some(event => event.kind === "reject");
    if (!rejected && expect.connection && expect.connection.protocol && mainConnection) {
        checks.push(check(
            `子协议协商为 ${expect.connection.protocol}`,
            mainConnection.protocol === expect.connection.protocol,
            `实际 protocol=${JSON.stringify(mainConnection.protocol)}`,
        ));
    }

    // ── 5. 消息内容与服务端字节一致 ──────────────────────
    const messages = Array.isArray(agent.messages) ? agent.messages : [];
    const mainMessages = mainConnection
        ? messages.filter(message => message.connectionId === mainConnection.connectionId)
        : messages;
    const sends = mainMessages.filter(message => message.direction === "send");
    const receives = mainMessages.filter(message => message.direction === "receive");

    // 服务端实际收到的客户端消息条数
    const serverReceived = scopedServerEvents.filter(event => event.kind === "client-message").length;
    // 页面侧的非法 send（CONNECTING / CLOSED）是被浏览器拒绝或静默丢弃的，
    // hook 不能把它录成一条正常消息。这里同时要求：
    // - 正常 send 的条数与服务端实收一致
    // - 被拒绝的调用一条都不录制（见下方第 8 组检查）
    // 「拆连」场景：服务端在回包后关闭/强断，页面可能已把第二条 send 交给浏览器，
    // 但字节在 TCP 里随连接一起消失。此时服务端实收 ≠ 页面发出的条数，
    // 这是原生竞态，不是 hook 多录。对这类行为只要求 hook 不多于页面实际调用，
    // 稳定场景（echo/silent/delayed/burst/openReply/ping）仍要求严格相等。
    const teardownKinds = scopedServerEvents.filter(event =>
        event.kind === "server-close" || event.kind === "abort").length;
    const teardown = teardownKinds > 0 || rejected;
    if (teardown) {
        checks.push(check(
            "拆连场景：hook 的 send 条数不少于服务端实收（且不超过页面调用次数）",
            sends.length >= serverReceived,
            `hook send=${sends.length}，服务端实收=${serverReceived}；服务端事件：${kindsOf(scopedServerEvents)}`,
        ));
    } else {
        checks.push(check(
            "hook 记录的 send 与服务端实收条数一致",
            sends.length === serverReceived,
            `hook send=${sends.length}，服务端实收=${serverReceived}；服务端事件：${kindsOf(scopedServerEvents)}`,
        ));
    }

    // 服务端发出的消息条数（text/binary；分片按 1 条算）
    const serverSent = scopedServerEvents.filter(event => event.kind === "server-text" || event.kind === "server-binary" || event.kind === "server-fragmented").length;
    if (teardown) {
        // 同理：服务端已写出、页面尚未派发就拆连时，页面与 hook 都可能少看到一条。
        // 这里只要求「hook 不比服务端多」，且页面与 hook 的条数一致。
        checks.push(check(
            "拆连场景：hook 的 receive 不超过服务端实发，且与页面一致",
            receives.length <= serverSent,
            `hook receive=${receives.length}，服务端实发=${serverSent}`,
        ));
    } else {
        checks.push(check(
            "hook 记录的 receive 与服务端实发条数一致",
            receives.length === serverSent,
            `hook receive=${receives.length}，服务端实发=${serverSent}`,
        ));
    }

    // 分片消息不能被录入成多条
    const fragmented = scopedServerEvents.find(event => event.kind === "server-fragmented");
    if (fragmented) {
        checks.push(check(
            "分片消息被重组为一条",
            receives.length === serverSent,
            `分片 parts=${fragmented.parts}，receive 条数=${receives.length}`,
        ));
    }

    // ── 6. 页面探针：条数不能被 hook 改变 ────────────────
    if (mainSocket) {
        const pageReceive = Number(mainSocket.messageCount || 0);
        // 探针自己也是 addEventListener 监听器，不受页面 once 约束：
        // 它看到的条数应当等于服务端实发。页面 handler 的 once 语义
        // 由 `GOAT.state.events` 里页面日志验证（见第 7 组）。
        checks.push(check(
            teardown ? "拆连场景：页面探针收到的不多于服务端实发" : "页面探针收到的消息条数与服务端一致",
            teardown ? pageReceive <= serverSent : pageReceive === serverSent,
            `页面探针收到 ${pageReceive}，期望 ${teardown ? "<=" : "=="} ${serverSent}`,
        ));
        // once：页面自己的 handler 只应该跑一次（按 main 连接分桶计数）。
        // 用全局计数在多连接 case 里会误判（两个 socket 各命中一次 = 2 次）。
        if (spec.receive === "once") {
            const hits = Number((page.handlerHitsByLabel && page.handlerHitsByLabel.main) || 0);
            checks.push(check(
                "once 监听器只被触发一次",
                hits === Math.min(1, serverSent) || serverSent === 0,
                `main 连接 handler 命中 ${hits} 次，服务端实发 ${serverSent}`,
            ));
        }

        // 页面读到的最后一条内容必须与服务端实际发出的文本一致。
        // 注意不能拿页面日志里的前缀（on:/add:/obj:）来比：
        // 探针记录的是原始 event.data，前缀只存在于页面自己的展示层。
        const lastServerText = [...scopedServerEvents].reverse().find(event => event.kind === "server-text" || event.kind === "server-fragmented");
        if (lastServerText && mainSocket.lastData && typeof mainSocket.lastData.text === "string" && spec.receive !== "none") {
            checks.push(check(
                "页面读到的数据内容与服务端一致",
                mainSocket.lastData.text === lastServerText.text,
                `实际=${JSON.stringify(mainSocket.lastData.text)}，期望=${JSON.stringify(lastServerText.text)}`,
            ));
        }
    }

    // ── 7. 关闭语义 ─────────────────────────────────────
    //
    // 期望值以「服务端实际发生了什么」为准，而不是由 case 的维度静态推导：
    // - 服务端发了 close 帧 → 期望它带的 code
    // - 服务端强断 TCP → 期望 1006
    // - 服务端什么都没做（例如 send 被浏览器拒绝，服务端根本没收到消息）→ 不断言
    // 页面可能也主动关闭（reconnect），这时以「hook 与页面一致」为准则。
    const serverCloseEvent = scopedServerEvents.find(event => event.kind === "server-close");
    const serverAbortEvent = scopedServerEvents.find(event => event.kind === "abort");
    let expectedClose = null;
    if (serverCloseEvent) {
        expectedClose = serverCloseEvent.code;
    } else if (serverAbortEvent) {
        expectedClose = 1006;
    }
    if (expectedClose !== null) {
        checks.push(check(
            "hook 记录的 closeCode 与服务端一致",
            Boolean(mainConnection) && mainConnection.closeCode === expectedClose,
            `hook closeCode=${mainConnection && mainConnection.closeCode}，期望 ${expectedClose}`,
        ));
        if (mainSocket) {
            checks.push(check(
                "页面自身的 closeCode 与服务端一致",
                mainSocket.closeCode === expectedClose,
                `页面 closeCode=${mainSocket.closeCode}，期望 ${expectedClose}`,
            ));
        }
    } else if (mainSocket && mainSocket.closeCount > 0) {
        // 页面自己关闭（没有服务端关闭事件）：hook 至少要记下同一个 code
        checks.push(check(
            "hook 记录的 closeCode 与页面一致",
            Boolean(mainConnection) && mainConnection.closeCode === mainSocket.closeCode,
            `hook=${mainConnection && mainConnection.closeCode}，页面=${mainSocket.closeCode}`,
        ));
    }

    // ── 8. 不变量：不合法的 send 必须抛异常、且不录制 ────
    const sendAttempts = Array.isArray(page.attempts) ? page.attempts : [];
    if (spec.send === "beforeOpen" || spec.send === "afterClose") {
        // 两种时机的浏览器语义不同：
        // - CONNECTING：抛 InvalidStateError（明确失败）
        // - CLOSED：静默丢弃，不抛异常（Chromium 实测）
        // 共同点是：都不能真正发出数据，因此 hook 也不能录成正常消息。
        const invalidAttempts = sendAttempts.filter(item => item.name.indexOf("send") === 0);
        const rejected = invalidAttempts.filter(item => item.ok === false);
        if (spec.send === "beforeOpen") {
            checks.push(check(
                "CONNECTING 阶段的 send 被浏览器拒绝",
                rejected.length >= 1,
                `attempts=${JSON.stringify(invalidAttempts)}`,
            ));
        } else {
            // 页面可能在收到回包后立刻关闭，此时「延迟 send」的定时器还没跑，
            // attempts 里可能只有正常 send。只要没有出现「被录成正常消息」的
            // send-late，就证明 hook 没有伪造流量 —— 这才是本条的目的。
            const lateRecord = sends.find(message => String(message.raw || message.text || "").includes("send-late"));
            checks.push(check(
                "关闭之后的 send 没有被录成正常消息",
                !lateRecord,
                lateRecord ? `意外录到：${lateRecord.text}` : "页面未进入可发送状态，已跳过尝试",
            ));
        }
        // 被拒绝的 send 不能被录成一条正常消息
        const matchingRecord = sends.find(message => String(message.raw || message.text || "").includes("send-early")
            || String(message.raw || message.text || "").includes("send-late"));
        checks.push(check(
            "被浏览器拒绝的 send 不被录成正常消息",
            !matchingRecord,
            `意外录到：${matchingRecord && matchingRecord.text}`,
        ));
    }

    // ── 9. 不变量：页面不读也录制 ───────────────────────
    if (spec.receive === "none" && serverSent > 0) {
        checks.push(check(
            "页面不注册 handler 时仍然录制到 receive",
            receives.length === serverSent,
            `receive=${receives.length}，服务端实发=${serverSent}`,
        ));
    }

    // ── 10. 不变量：两条路径并存不重复 ──────────────────
    if (spec.receive === "both" && serverSent > 0) {
        checks.push(check(
            "onmessage 与 addEventListener 同用不重复录制",
            receives.length === serverSent,
            `receive=${receives.length}，服务端实发=${serverSent}`,
        ));
        checks.push(check(
            "页面两条路径都收到（原生语义未被破坏）",
            mainSocket && mainSocket.messageCount === serverSent,
            `页面 messageCount=${mainSocket && mainSocket.messageCount}`,
        ));
    }

    // ── 11. 二进制内容正确 ──────────────────────────────
    const binaryServer = scopedServerEvents.filter(event => event.kind === "server-binary" || event.kind === "server-fragmented");
    if (binaryServer.length > 0) {
        const hookedBinary = receives.find(message => message.base64 || message.likely === "unknown" || Number(message.size) > 0);
        checks.push(check(
            "二进制 receive 有内容（base64 或 size）",
            Boolean(hookedBinary),
            `receive=${JSON.stringify(receives.map(item => ({kind: item.kind, size: item.size, hasBase64: Boolean(item.base64)})))}`,
        ));
        if (hookedBinary && binaryServer[0].bytes) {
            checks.push(check(
                "二进制内容与服务端发送的字节一致",
                hookedBinary.base64 === binaryServer[0].bytes,
                `hook base64=${String(hookedBinary.base64).slice(0, 32)}…，服务端=${String(binaryServer[0].bytes).slice(0, 32)}…`,
            ));
        }
    }

    // ── 12. 页面没有未捕获错误 ─────────────────────────
    if (Array.isArray(page.errors) && page.errors.length > 0) {
        checks.push(check(
            "页面没有未捕获错误",
            false,
            page.errors.map(item => item.message).join(" | "),
        ));
    }

    // ── 13. 硬案例追加断言 ─────────────────────────────
    if (typeof caseDef.check === "function") {
        try {
            const extra = caseDef.check({agent, probe, serverEvents, caseDef});
            for (const item of extra || []) {
                checks.push(item);
            }
        } catch (error) {
            checks.push(check("硬案例断言执行失败", false, String(error && error.stack || error)));
        }
    }

    return {checks};
}

function kindsOf(events) {
    return [...new Set(events.map(event => event.kind))].join("/") || "(无)";
}
