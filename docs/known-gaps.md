# 已知缺口

这份清单记录**靶场实测确认**的 hook 覆盖盲区。每条都写明：
现象、原因、当前实测结论、建议的兜底手段。

原则：靶场不把「抓不到」的场景做成假通过。能抓到就断言，抓不到就记录为 gap ——
这样能力矩阵才是诚实的，Agent 也不会基于错误的前提规划逆向步骤。

---

## 1. Worker 内的 WebSocket

- **现象**：页面在 `Worker` 里 `new WebSocket(...)`，主线程的 `$ws.getConnections()` 里没有这条连接。
- **原因**：`installConstructorHook` 替换的是页面主 realm 的 `window.WebSocket`。
  Worker 有独立全局，装不到；hook bundle 也没有注入 Worker。
- **实测结论**（`hard-connection-sources`）：页面侧收发正常，hook 未记录。
- **兜底**：在 Worker 脚本里单独注入 hook，或改用 CDP 的 `Target.attachToTarget`
  对每个 worker target 单独注入。这是宿主适配问题，不是 hook 核心能力问题。
- **什么算修复**：`$ws.getConnections()` 里能出现 worker 连接，且收发被录到。

## 2. iframe（跨 realm）内的 WebSocket

- **现象**：同源 iframe 内 `new child.WebSocket(...)`，主线程 hook 看不到。
- **原因**：同 1 —— 独立 realm 有独立构造器。
- **实测结论**（`hard-connection-sources`）：iframe 内连接正常建立，主 hook 未记录。
- **兜底**：CDP 侧对 iframe 的 execution context 单独注入。
- **注意**：跨源 iframe 连 `child.WebSocket` 都读不到（浏览器访问控制），
  那个场景不属于 hook 能力范围。

## 3. hook 注入前已存在的连接

- **现象**：attach 到**已经打开**的页面时，之前创建的 socket 不会被记录。
- **原因**：构造已经发生，没有实例可拦；registry 里没有它。
- **实测结论**：靶场在 document-start 注入，无法在页面内构造这个时序，因此
  该 case 只记录结论、不做假断言。
- **兜底**：对已打开页面，CDP 的 `Target.getTargets` + 网络域抓包可以补齐历史；
  或者要求用户在页面加载前就注入（油猴 `document-start` 本身满足）。
- **什么算修复**：存在一个显式 API（例如 `$ws.attachSocket(socket)`）让用户
  把已存在的 socket 交给 hook，然后它被正常录制。

## 4. 页面从不读取的 WebSocketStream

- **现象**：`WebSocketStream` 建连、服务端下发数据，但页面从不 `readable.getReader()`，
  这时 hook 没有任何 receive 录制。
- **原因**：`readable` 是拉式流。页面不读，代理的 `transform` 就不会被调用。
  这是浏览器 API 的限制，不能靠 eager pipe 绕过 —— eager pipe 会把页面本该读到的
  数据先抢走，反而破坏页面行为。
- **实测结论**（`hard-websocket-stream`）：页面读取时收发都能录到；不读时只有连接、
  没有消息。这是原生的、可解释的限制。
- **兜底**：无。文档中必须写清「流式抓包只有在页面读取时才有 receive」。

## 5. 检测与反检测（不属于抓包能力）

以下场景真实站点会出现，但**不是**抓包能力的缺口，因此不列为本仓库的验收项：

- 页面通过 `WebSocket.toString()` 检测构造器被替换：hook 已做外观伪装，
  但这不是能保证的（任何运行时 hook 都可能被检测）。
- 页面把 `WebSocket` 从 `window` 上删掉并用自己的引用：构造器 hook 仍然有效，
  因为页面拿到的是替换后的构造器；但如果页面缓存了**注入前**的引用，则等价于缺口 3。
