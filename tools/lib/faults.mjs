/**
 * 故障注入器 —— 页面侧的「坏 hook」
 *
 * 为什么要它：评测框架最大的风险不是「被测 hook 有 bug」，而是
 * **断言本身没有牙**——一个什么都放过的断言会让所有 case 全绿，
 * 而那正是「自欺」。这个注入器把 `$ws` 暴露给页面的接口换成一个
 * 带指定缺陷的版本，再让断言跑一遍：
 *
 *   - 每个缺陷都必须在断言里**至少失败一条检查**
 *   - 没有缺陷（clean）时必须**全部通过**
 *
 * 这样「断言能不能抓到 X」就变成了 CI 里可复算的事实，而不是口头承诺。
 *
 * 注入方式：在 document-start 阶段用 `Object.defineProperty` 把
 * `__wsSnapshot` 包一层，读取真实快照后按缺陷改写。被测 hook 的原始
 * 实现不被修改 —— 我们只改「断言看到的那份数据」，这正是真实世界里
 * 「hook 记错了」的样子。
 *
 * 属于：tools/lib（靶场工具链）
 */
/**
 * 注入脚本
 *
 * 注意：这段代码会被原样塞进页面，所以只能用页面里存在的全局，
 * 并且不能依赖任何构建期变量。
 *
 * @param {string} faults JSON 数组字符串，例如 ["dropSend"]
 * @param {number} messageLimit
 */
export function buildFaultScript(faults, messageLimit) {
    return `
(function () {
  "use strict";
  var FAULTS = ${JSON.stringify(faults)};
  var LIMIT = ${Number(messageLimit)};
  var original = window.__wsSnapshot;
  if (typeof original !== "function") { return; }

  function clone(value) {
    return JSON.parse(JSON.stringify(value === undefined ? null : value));
  }

  window.__wsSnapshot = function (options) {
    var opts = typeof options === "number" ? { messageLimit: options } : (options || {});
    var limit = opts.messageLimit || LIMIT;
    var snap = original({ messageLimit: limit, filter: { includeBase64: true } });
    if (!snap) { return snap; }
    var data = clone(snap);
    data.messages = data.messages || [];
    data.connections = data.connections || [];

    function directionOf(dir) { return data.messages.filter(function (m) { return m.direction === dir; }); }

    for (var i = 0; i < FAULTS.length; i++) {
      var fault = FAULTS[i];
      if (fault === "dropSend") {
        // 漏抓发送：丢掉最后一条 send
        var sends = directionOf("send");
        if (sends.length > 0) {
          data.messages = data.messages.filter(function (m) { return m !== sends[sends.length - 1]; });
        }
      } else if (fault === "dropReceive") {
        var receives = directionOf("receive");
        if (receives.length > 0) {
          data.messages = data.messages.filter(function (m) { return m !== receives[receives.length - 1]; });
        }
      } else if (fault === "splitFragments") {
        // 把分片的每一条 receive 再复制一份，模拟「按帧计数」
        var frags = data.messages.filter(function (m) { return m.direction === "receive"; });
        if (frags.length > 0) {
          var last = frags[frags.length - 1];
          data.messages.push(Object.assign({}, last, { messageId: last.messageId + "-dup" }));
        }
      } else if (fault === "fabricateRejectedSend") {
        // 伪造一条「被拒绝的 send」：关闭/拒绝连接上凭空多一条
        var conn = data.connections[0];
        data.messages.push({
          messageId: "fabricated@fault",
          localMessageId: "fabricated",
          connectionId: conn ? conn.connectionId : "conn-fault",
          url: conn ? conn.url : "",
          direction: "send",
          at: Date.now(),
          kind: "string",
          size: 14,
          text: "send-late-goat",
          raw: "send-late-goat",
          headers: {},
          modified: false,
          truncated: false,
        });
      } else if (fault === "wrongCloseCode") {
        // 关闭码记错（1006 记成 1000）
        data.connections.forEach(function (c) { if (c.closeCode === 1006) c.closeCode = 1000; });
      } else if (fault === "wrongProtocol") {
        // 子协议没刷新
        data.connections.forEach(function (c) { c.protocol = ""; });
      } else if (fault === "wrongBinaryContent") {
        // 二进制内容记错
        data.messages.forEach(function (m) {
          if (m.direction === "receive" && m.base64) { m.base64 = "Zm9yZ2Vk"; }
        });
      } else if (fault === "duplicateBoth") {
        // 两条接收路径各录一条（重复）
        var rec = directionOf("receive");
        if (rec.length > 0) {
          data.messages.push(Object.assign({}, rec[0], { messageId: rec[0].messageId + "-dup" }));
        }
      } else if (fault === "noSnapshot") {
        return null;
      } else if (fault === "wrongBinaryType") {
        data.connections.forEach(function (c) { c.binaryType = c.binaryType === "blob" ? "arraybuffer" : "blob"; });
      }
    }

    // 与真实实现保持一致的返回形状（storage 字段由 UI 适配层加）
    return data;
  };
})();
`;
}

/**
 * 缺陷清单
 *
 * 每一项都对应 `tools/lib/assertions.mjs` 里的一条检查。
 * `faults` 是注入器的参数，`expect` 是「这条缺陷应当被哪类检查抓住」，
 * 用于在报告里说明「没有抓到说明断言有洞」。
 */
export const FAULTS = [
    {
        key: "dropSend",
        title: "漏抓一条发送",
        faults: ["dropSend"],
        expect: "hook 记录的 send 与服务端实收条数一致",
        kinds: ["dropSend"],
    },
    {
        key: "dropReceive",
        title: "漏抓一条接收",
        faults: ["dropReceive"],
        expect: "hook 记录的 receive 与服务端实发条数一致",
        kinds: ["dropReceive", "all"],
    },
    {
        key: "splitFragments",
        title: "分片被拆成多条",
        faults: ["splitFragments"],
        expect: "分片消息被重组为一条",
        kinds: ["fragment"],
    },
    {
        key: "fabricateRejectedSend",
        title: "伪造被拒绝的 send",
        faults: ["fabricateRejectedSend"],
        expect: "关闭之后的 send 没有被录成正常消息",
        // afterClose 场景同时有「合法的第一条 send」和「非法的第二条」，
        // 注入伪造成分后可精确验证「非法那条不该被录」。
        kinds: ["afterClose"],
    },
    {
        key: "wrongCloseCode",
        title: "关闭码记错（1006→1000）",
        faults: ["wrongCloseCode"],
        expect: "hook 记录的 closeCode 与服务端一致",
        kinds: ["abortAfterReply", "abortOnOpen", "silentAbort300"],
    },
    {
        key: "wrongProtocol",
        title: "子协议未刷新",
        faults: ["wrongProtocol"],
        expect: "子协议协商为 …",
        kinds: ["protocol"],
    },
    {
        key: "wrongBinaryContent",
        title: "二进制内容记错",
        faults: ["wrongBinaryContent"],
        expect: "二进制内容与服务端发送的字节一致",
        kinds: ["binary"],
    },
    {
        key: "duplicateBoth",
        title: "两条路径重复录制",
        faults: ["duplicateBoth"],
        expect: "onmessage 与 addEventListener 同用不重复录制",
        kinds: ["both"],
    },
    {
        key: "wrongBinaryType",
        title: "binaryType 未跟随页面",
        faults: ["wrongBinaryType"],
        expect: "hook 记录的 binaryType 为 …",
        kinds: ["arraybuffer"],
    },
    {
        key: "noSnapshot",
        title: "hook 完全不可用",
        faults: ["noSnapshot"],
        expect: "hook 已挂载并能取快照",
        kinds: ["any"],
    },
];

/**
 * 选择「最能暴露某个缺陷」的 case
 *
 * 原则：缺陷必须能在该 case 上产生可观测的差异。例如
 * 「分片拆成多条」要求服务端真的分片；「伪造被拒绝 send」要求
 * case 本身处于 CONNECTING / CLOSED 的非法 send 场景。
 */
export function pickCasesForFault(fault, cases) {
    const available = cases.filter(item => item && item.spec);
    const byKind = {
        dropSend: () => available.filter(item => Number(item.spec.volume) >= 1 && item.spec.send === "instance"),
        // 必须是「稳定回包」场景：拆连类服务端（close/abort）会让
        // 「hook 少一条 receive」变成合法竞态，无法证明是漏抓。
        dropReceive: () => available.filter(item =>
            item.spec.server === "echo" &&
            !["closeAfterReply", "abortAfterReply", "twoMixed"].includes(item.spec.server) &&
            !["pageClose", "reconnect"].includes(item.spec.shape) &&
            item.spec.pageTrick === "none"),
        fragment: () => available.filter(item => String(item.spec.parts || "na") !== "na"),
        // beforeOpen 的 case 里，服务端必须真的会回包/建立连接，
        // 否则「send 条数」两侧都是 0，缺陷不可观测。
        // afterClose：页面先正常发一条，关闭后再发一条（非法）。
        // 这里选「服务端会回包」的形态，否则页面进不到关闭后的状态。
        afterClose: () => available.filter(item => item.spec.send === "afterClose"),
        afterClose: () => available.filter(item => item.spec.send === "afterClose"),
        abortAfterReply: () => available.filter(item => item.spec.server === "abortAfterReply"),
        abortOnOpen: () => available.filter(item => item.spec.server === "abortOnOpen"),
        silentAbort300: () => available.filter(item => item.spec.server === "silentAbort300"),
        protocol: () => available.filter(item => item.spec.protocol !== "none"),
        binary: () => available.filter(item => item.spec.binaryType === "arraybuffer" || item.spec.payload === "blob"),
        both: () => available.filter(item => item.spec.receive === "both"),
        arraybuffer: () => available.filter(item => item.spec.binaryType === "arraybuffer"),
        any: () => available,
        all: () => available.filter(item => item.spec.server === "echo"),
    };
    const picker = byKind[fault.kinds[0]] ?? byKind.any;
    const matched = picker();
    return matched.slice(0, 3);
}

/** 缺陷注入脚本（供验证器直接注入） */
export function faultScriptSource(faults, messageLimit = 200) {
    return buildFaultScript(faults, messageLimit);
}
