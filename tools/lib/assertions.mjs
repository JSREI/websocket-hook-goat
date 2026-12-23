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
 * - 不变量层：去重、只发一次、无 handler 也录制、非法 send 不伪造
 *
 * 多连接与竞态的约定：
 * - 每条连接按 tag 单独对账。页面探针登记了哪些 tag，就对哪些 tag 断言
 * - 「拆连」场景（服务端关闭/强断、页面主动关闭、handler 里关闭）只要求
 *   hook 不凭空多造、也不比页面少到不可能的程度；严格相等只用于稳定场景
 *
 * 属于：tools（靶场工具链）
 */

/** 一条检查 */
function check(description, ok, detail) {
    return {description, ok: ok === true, detail: ok === true ? undefined : String(detail ?? "")};
}

/** 服务端事件里「拆连」类事件的判定 */
function teardownOf(events) {
    return events.some(event => ["server-close", "abort", "client-close", "reject"].includes(event.kind));
}

/** 页面侧会主动关闭的 case */
function pageClosesEarly(spec) {
    return ["pageClose", "reconnect"].includes(spec.shape)
        || ["closeInHandler", "nestedDispatch"].includes(spec.pageTrick)
        || spec.send === "afterClose";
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
    if (!agent) {
        checks.push(check("hook 已挂载并能取快照", false, "$ws / __wsSnapshot 不存在，hook 可能未注入"));
        return {checks};
    }
    checks.push(check("hook 已挂载并能取快照", true));

    // ── 1. 页面探针必须可用 ─────────────────────────────
    if (!probe) {
        checks.push(check("页面探针可用", false, "GOAT.state 不存在（harness 未加载或页面崩溃）"));
        return {checks};
    }
    checks.push(check("页面探针可用", true));
    // 页面自身抛出的未捕获错误：hook 不能把页面搞挂
    // （页面扰动里「handler 抛异常」是 case 自己造的，探针会记到 marks 之外）
    const rawErrors = Array.isArray(probe.errors) ? probe.errors : [];
    const deliberateThrow = spec.pageTrick === "throwInHandler";
    if (deliberateThrow) {
        checks.push(check(
            "handler 抛异常是本 case 的预期行为（错误已隔离在页面侧）",
            true,
            rawErrors.length > 0 ? `页面记录了 ${rawErrors.length} 条错误，符合预期` : "页面未记录错误（handler 可能未被触发）",
        ));
    } else if (rawErrors.length > 0) {
        checks.push(check("页面没有未捕获错误", false, rawErrors.map(item => item.message).join(" | ")));
    }

    // 硬案例自带完整断言：页面形态与生成案例不同（流、Worker、iframe、多条连接），
    // 套用通用断言会误判。通用断言只要求 hook 能取快照。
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

    const rejected = serverEvents.some(event => event.kind === "reject");

    // ── 2. 服务端视角：连接确实建立 / 或被拒绝 ──────────
    if (expect.page && expect.page.open) {
        checks.push(check(
            "服务端确认连接已建立",
            serverEvents.some(event => event.kind === "open"),
            `服务端事件：${kindsOf(serverEvents)}`,
        ));
    } else {
        checks.push(check(
            "服务端执行了拒绝握手",
            rejected,
            `服务端事件：${kindsOf(serverEvents)}`,
        ));
    }

    // ── 3. 页面自身的 open ─────────────────────────────
    const sockets = Array.isArray(probe.sockets) ? probe.sockets : [];
    const mainSocket = sockets.find(item => item.label === "main") || null;
    if (expect.page && expect.page.open && mainSocket) {
        checks.push(check(
            "页面自身的 open 事件被触发",
            mainSocket.openCount >= 1,
            `openCount=${mainSocket.openCount}`,
        ));
    }

    // ── 4. hook 看到连接 + 子协议 ──────────────────────
    const connections = Array.isArray(agent.connections) ? agent.connections : [];
    const messages = Array.isArray(agent.messages) ? agent.messages : [];

    /** 按 tag 找 hook 里的连接 */
    function hookConnectionOf(tag) {
        return connections.find(item => String(item.url || "").includes(`tag=${encodeURIComponent(tag)}`))
            || connections.find(item => String(item.url || "").includes(`tag=${tag}`))
            || null;
    }

    const mainConnection = hookConnectionOf("main");
    if (expect.page && expect.page.open) {
        checks.push(check("hook 快照里有这条连接", Boolean(mainConnection), `connections=${connections.length}`));
        // 协议只在握手成功、且 case 声明了协议时断言
        if (!rejected && expect.connection && expect.connection.protocol && mainConnection) {
            checks.push(check(
                `子协议协商为 ${expect.connection.protocol}`,
                mainConnection.protocol === expect.connection.protocol,
                `实际 protocol=${JSON.stringify(mainConnection.protocol)}`,
            ));
        }
        // binaryType 必须跟随页面设置（文本载荷时页面也设置 blob，这里只校验二进制 case）
        const wantsBinaryType = ["arraybuffer", "blob"].includes(spec.binaryType)
            && mainConnection
            && mainConnection.binaryType !== undefined;
        if (wantsBinaryType && !["bufferRead"].includes(spec.pageTrick)) {
            // binaryTypeFlip 会主动改它，binaryType 不再稳定
            if (spec.pageTrick !== "binaryTypeFlip") {
                checks.push(check(
                    `hook 记录的 binaryType 为 ${spec.binaryType}`,
                    mainConnection.binaryType === spec.binaryType,
                    `实际=${JSON.stringify(mainConnection.binaryType)}`,
                ));
            }
        }
    }

    // ── 5. 逐 tag 对账 ────────────────────────────────
    // 页面探针登记的 socket 标签就是「本次到底开了哪几条连接」的权威来源。
    // 用它来分组，而不是假设只有 main：two / twoMixed / reconnect / 扰动
    // 都会产生额外连接。
    const tags = sockets.map(item => item.label).filter(Boolean);
    if (tags.length === 0) {
        tags.push("main");
    }

    const eventsByTag = new Map();
    for (const event of serverEvents) {
        const tag = event.tag || "main";
        if (!eventsByTag.has(tag)) {
            eventsByTag.set(tag, []);
        }
        eventsByTag.get(tag).push(event);
    }

    /** 某条连接在 hook 里的消息 */
    function hookMessagesOf(tag) {
        const connection = hookConnectionOf(tag);
        if (connection) {
            return messages.filter(item => item.connectionId === connection.connectionId);
        }
        return [];
    }

    for (const tag of tags) {
        const tagEvents = eventsByTag.get(tag) || [];
        const connection = hookConnectionOf(tag);
        const tagMessages = hookMessagesOf(tag);
        const sends = tagMessages.filter(item => item.direction === "send");
        const receives = tagMessages.filter(item => item.direction === "receive");
        const serverReceived = tagEvents.filter(event => event.kind === "client-message").length;
        const serverSent = tagEvents.filter(event => ["server-text", "server-binary", "server-fragmented"].includes(event.kind)).length;
        const tagTeardown = teardownOf(tagEvents);
        const relaxed = tagTeardown || pageClosesEarly(spec) || spec.shape === "twoMixed";

        // ① hook 必须看见这条连接（成功握手时）
        const opened = tagEvents.some(event => event.kind === "open");
        if (opened) {
            checks.push(check(
                `${tag} 连接出现在 hook 快照里`,
                Boolean(connection),
                `connections=${connections.length}，tags=${tags.join(",")}`,
            ));
        }

        // ② send 条数
        if (relaxed) {
            checks.push(check(
                `${tag}：hook 的 send 覆盖服务端实收（拆连场景允许已发出但未送达）`,
                sends.length >= serverReceived,
                `hook send=${sends.length}，服务端实收=${serverReceived}；事件：${kindsOf(tagEvents)}`,
            ));
            // 但也不能凭空多造：hook 记录的 send 不应超过页面实际发送次数太多
            const planned = Number(spec.volume) || 1;
            const extra = ["sendInHandler", "duplicateHeavy", "reopenAfterClose", "nestedDispatch"].includes(spec.pageTrick) ? planned : 0;
            checks.push(check(
                `${tag}：hook 的 send 不超过页面可能发出的条数`,
                sends.length <= planned + extra + 1,
                `hook send=${sends.length}，上限=${planned + extra + 1}`,
            ));
        } else {
            checks.push(check(
                `${tag}：hook 记录的 send 与服务端实收条数一致`,
                sends.length === serverReceived,
                `hook send=${sends.length}，服务端实收=${serverReceived}；事件：${kindsOf(tagEvents)}`,
            ));
        }

        // ③ receive 条数
        if (relaxed) {
            checks.push(check(
                `${tag}：hook 的 receive 不超过服务端实发（拆连时可能少看到）`,
                receives.length <= serverSent,
                `hook receive=${receives.length}，服务端实发=${serverSent}`,
            ));
        } else {
            checks.push(check(
                `${tag}：hook 记录的 receive 与服务端实发条数一致`,
                receives.length === serverSent,
                `hook receive=${receives.length}，服务端实发=${serverSent}；事件：${kindsOf(tagEvents)}`,
            ));
        }

        // ④ 分片：一条消息被拆成多帧，hook 仍只能记一条
        //
        // 拆连场景里服务端可能已写出、页面尚未派发就断开：此时条目数
        // 本就会少，但「少」不等于「被拆成多条」。判据因此是「不超过」，
        // 而不是严格相等 —— 后者会把原生竞态判成 hook 的错。
        const fragmented = tagEvents.find(event => event.kind === "server-fragmented");
        if (fragmented) {
            checks.push(check(
                `${tag}：分片消息被重组为一条`,
                relaxed ? receives.length <= serverSent : receives.length === serverSent,
                `分片 parts=${fragmented.parts}，receive=${receives.length}，服务端实发=${serverSent}`,
            ));
        }

        // ⑤ 页面探针：条数不能被 hook 改变
        const pageSocket = sockets.find(item => item.label === tag);
        if (pageSocket) {
            const pageReceive = Number(pageSocket.messageCount || 0);
            checks.push(check(
                `${tag}：页面探针收到的消息条数${relaxed ? "不多于" : "等于"}服务端实发`,
                relaxed ? pageReceive <= serverSent : pageReceive === serverSent,
                `页面探针收到 ${pageReceive}，服务端实发 ${serverSent}`,
            ));

            // ⑥ 最后一条内容与服务端一致（只有文本可比）
            // 页面提前关闭（reconnect / pageClose / handler 里关闭）时，
            // 「最后一条」很可能在页面关闭之后才发出 —— 页面读不读得到是原生的
            // 竞态，不是 hook 的问题。所以内容比对只用于连接保持到最后的场景。
            const earlyClose = ["reconnect", "pageClose", "twoMixed"].includes(spec.shape)
                || ["closeInHandler", "nestedDispatch"].includes(spec.pageTrick)
                || spec.send === "afterClose";
            const lastServerText = earlyClose ? null
                : [...tagEvents].reverse().find(event => event.kind === "server-text" || event.kind === "server-fragmented");
            if (lastServerText && pageSocket.lastData && typeof pageSocket.lastData.text === "string"
                && !["none", "once"].includes(spec.receive)) {
                checks.push(check(
                    `${tag}：页面读到的数据内容与服务端一致`,
                    pageSocket.lastData.text === lastServerText.text,
                    `实际=${JSON.stringify(pageSocket.lastData.text)}，期望=${JSON.stringify(lastServerText.text)}`,
                ));
            }
        }
    }

    // ── 6. once 语义：页面自己的 handler 只跑一次 ─────
    //
    // 只统计 receive=once 且没有额外注册 handler 的 case：
    // duplicateHeavy / listenerRemove 等扰动会额外注册监听器，
    // 它们命中多次是预期行为，不能拿来判 once 失效。
    if (spec.receive === "once" && !["duplicateHeavy", "listenerRemove", "listenerReplace", "captureOnce"].includes(spec.pageTrick)) {
        const hits = Number((probe.handlerHitsByLabel && probe.handlerHitsByLabel.main) || 0);
        checks.push(check(
            "once 监听器只被触发一次",
            hits <= 1,
            `main 连接 handler 命中 ${hits} 次`,
        ));
    }

    // ── 7. 关闭语义 ────────────────────────────────────
    // 期望值以「服务端实际做了什么」为准；页面主动关闭时以两者一致为准。
    const serverCloseEvent = serverEvents.find(event => event.kind === "server-close");
    const serverAbortEvent = serverEvents.find(event => event.kind === "abort");
    // 页面先发 close 帧时，服务端的 close 是「应答」（code 常为 1000），
    // 页面的 closeCode 以它自己发出去的那个为准 —— 这时不该用服务端的码去判 hook。
    const clientCloseAt = serverEvents.findIndex(event => event.kind === "client-close");
    const serverCloseAt = serverEvents.findIndex(event => event.kind === "server-close");
    const clientClosedFirst = clientCloseAt >= 0 && serverCloseAt >= 0 && clientCloseAt < serverCloseAt;
    let expectedClose = null;
    if (serverAbortEvent) {
        expectedClose = 1006;
    } else if (serverCloseEvent && !clientClosedFirst) {
        expectedClose = serverCloseEvent.code;
    }
    if (expectedClose !== null) {
        checks.push(check(
            "hook 记录的 closeCode 与服务端一致",
            Boolean(mainConnection) && mainConnection.closeCode === expectedClose,
            `hook closeCode=${mainConnection && mainConnection.closeCode}，期望 ${expectedClose}`,
        ));
        if (mainSocket && mainSocket.closeCount > 0) {
            checks.push(check(
                "页面自身的 closeCode 与服务端一致",
                mainSocket.closeCode === expectedClose,
                `页面 closeCode=${mainSocket.closeCode}，期望 ${expectedClose}`,
            ));
        }
    } else if (mainSocket && mainSocket.closeCount > 0 && spec.shape === "pageClose") {
        checks.push(check(
            "页面主动关闭后 hook 记录的 closeCode 与页面一致",
            Boolean(mainConnection) && mainConnection.closeCode === mainSocket.closeCode,
            `hook=${mainConnection && mainConnection.closeCode}，页面=${mainSocket.closeCode}`,
        ));
    }

    // ── 8. 不变量：非法 send 必须抛异常、且不录制 ──────
    const attempts = Array.isArray(probe.attempts) ? probe.attempts : [];
    if (spec.send === "beforeOpen") {
        const failed = attempts.filter(item => item.name.indexOf("send") === 0 && item.ok === false);
        checks.push(check(
            "CONNECTING 阶段的 send 被浏览器拒绝",
            failed.length >= 1,
            `attempts=${JSON.stringify(attempts.slice(0, 6))}`,
        ));
    }
    // 非法时机的 send（CONNECTING / CLOSED）一律不该进入录制。
    // 早期实现只比「hook send == 服务端实收」：两者都是 0 时也判通过，
    // 于是一个「把被拒绝的 send 也录下来」的 hook 反倒能过关。
    // 这里补一条绝对断言：这类 case 的 send 总数必须为 0。
    // 只有 beforeOpen 的场景「本来就不该有任何 send」：
    // 页面在 CONNECTING 阶段发的那一条被浏览器拒绝，服务端永远收不到。
    // afterClose 不同：页面会先正常发一条（合法），关闭后再发第二条（非法），
    // 所以它的断言是「非法的那条不能出现」，由下面的 send-late 检查负责。
    // ── 8. 不变量：非法时机的 send 不得被录制 ──────────────
    //
    // 两类非法时机语义不同：
    //   - CONNECTING：浏览器抛 InvalidStateError，服务端永远收不到字节
    //   - CLOSED    ：浏览器静默丢弃（Chromium 实测），同样收不到
    // 共同点是「都不该出现一条正常录制」。但 afterClose 的页面会先合法地发
    // 一条，再用 send-late 触发第二条，所以两者分开断言。
    if (spec.send === "beforeOpen") {
        const totalSend = messages.filter(item => item.direction === "send").length;
        checks.push(check(
            "CONNECTING 阶段的 send 一条都没有进入录制",
            totalSend === 0,
            `hook 录到 ${totalSend} 条 send：${JSON.stringify(messages.filter(item => item.direction === "send").map(item => item.text).slice(0, 4))}`,
        ));
    }

    // 握手被拒绝的连接：浏览器连字节都发不出去，hook 一条 send 都不该有
    if (rejected) {
        const fabricated = messages.filter(item => item.direction === "send");
        checks.push(check(
            "握手被拒绝的连接上没有任何 send 被录制",
            fabricated.length === 0,
            fabricated.length > 0 ? `意外录到 ${fabricated.length} 条：${fabricated.map(item => item.text).join(" | ")}` : "正确",
        ));
    }

    // 关闭之后的 send：只针对 afterClose（页面会先合法发一条，再发非法的一条）
    if (spec.send === "afterClose") {
        const late = messages.find(item => String(item.raw || item.text || "").includes("send-late-goat"));
        checks.push(check(
            "关闭之后的 send 没有被录成正常消息",
            !late,
            late ? `意外录到：${late.text}` : "未录到（正确）",
        ));
    }

    // ── 9. 不变量：页面不读也录制 ──────────────────────
    if (spec.receive === "none") {
        const totalSent = serverEvents.filter(event => ["server-text", "server-binary", "server-fragmented"].includes(event.kind)).length;
        if (totalSent > 0 && !teardownOf(serverEvents)) {
            const totalReceive = messages.filter(item => item.direction === "receive").length;
            checks.push(check(
                "页面不注册 handler 时仍然录制到 receive",
                totalReceive >= totalSent,
                `receive=${totalReceive}，服务端实发=${totalSent}`,
            ));
        }
    }

    // ── 10. 不变量：两条路径并存不重复 ─────────────────
    if (spec.receive === "both") {
        const totalSent = serverEvents.filter(event => ["server-text", "server-binary", "server-fragmented"].includes(event.kind)).length;
        if (totalSent > 0 && !teardownOf(serverEvents)) {
            const totalReceive = messages.filter(item => item.direction === "receive").length;
            checks.push(check(
                "onmessage 与 addEventListener 同用不重复录制",
                totalReceive === totalSent,
                `receive=${totalReceive}，服务端实发=${totalSent}`,
            ));
        }
    }

    // ── 11. 二进制内容正确 ─────────────────────────────
    //
    // 只比较「二进制 receive」——文本消息的 size 也是正数，用它当判据会把
    // 第一条文本 receive 当成二进制，得出「hook base64 为空」的错误结论。
    // 注意：空文本分片的 `text` 是空字符串，不能用 `!event.text` 判断（那是二进制）
    const binaryServer = serverEvents.filter(event => event.kind === "server-binary"
        || (event.kind === "server-fragmented" && event.text === null));
    if (binaryServer.length > 0) {
        const binaryReceives = messages.filter(item => item.direction === "receive"
            && String(item.kind) !== "string");
        const expected = String(binaryServer[0].bytes ?? "");
        const actual = String(binaryReceives[0]?.base64 ?? "");
        checks.push(check(
            "二进制 receive 有内容（base64 或 size）",
            binaryReceives.length > 0,
            `二进制 receive=${binaryReceives.length}，全部 receive=${JSON.stringify(messages.filter(item => item.direction === "receive").map(item => ({kind: item.kind, size: item.size, hasBase64: Boolean(item.base64)})))}`,
        ));
        // 空载荷（空 Blob / 空 ArrayBuffer）没有字节可比：此时只要求「类型对」
        if (expected.length > 0) {
            const hooked = binaryReceives[0];
            if (hooked) {
                // 大载荷的 base64 可能被截断，此时只校验前缀
                const ok = hooked.base64Truncated ? expected.startsWith(actual) : actual === expected;
                checks.push(check(
                    "二进制内容与服务端发送的字节一致",
                    ok,
                    `hook base64=${actual.slice(0, 32)}…，服务端=${expected.slice(0, 32)}…`,
                ));
            }
        }
    }

    // ── 12. 硬案例追加断言 ─────────────────────────────
    if (typeof caseDef.check === "function") {
        try {
            for (const item of caseDef.check({agent, probe, serverEvents, caseDef}) || []) {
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
