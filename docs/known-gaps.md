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

## 6. 长时间运行下的宿主侧限制（不是抓包缺口，但影响验收方式）

mega 空间有 213 亿条 case。这个规模带来的限制不在 hook，而在验收设施：

- **浏览器吞吐**：实测约 300 ms/条（含 8 路并发），整个空间需要百万机器小时量级。
  因此「全量验收」只能以**分片累加**的形式存在（`--shard i/N` + `--max-cases`），
  任何一次会话都只是其中一片。这不是缺陷，是规模带来的必然形态。
- **服务端事件保留**：服务端按 case 分桶、最多保留 512 个桶。
  验证器每跑完一条立刻按 `?case=<id>` 拉取，所以不受影响；
  但人工在跑完很久之后再回头查某个 case 的事件，可能已经被淘汰。
- **确定性**：mega 的 case 是纯函数解码出来的，**同一条 id 在任何机器、任何时间
  都得到同一份 case**。这是分片结果可以累加、失败可以无限重放的前提。
  如果以后要往维度定义里加取值，只能**追加**，不能插入或重排 —— 否则
  已发布的分片报告会指向不同的 case。空间的排列顺序由单测锁死。

## 7. Chrome 147+ 的 Local Network Access 权限门（宿主环境约束）

- **现象**：在 Chrome 147 上，靶场页面**无法导航到本地服务端**——
  `Page.navigate` 请求发出后永不返回（CDP 侧表现为超时），
  页面里 `fetch` / `WebSocket` 到 `127.0.0.1` 也全部失败。
  `data:` 与 `file:` 页面本身正常。
- **原因**：Chrome 147 引入了 Local Network Access（LNA）权限模型。
  `data:` / `file:` 这类不透明来源的页面访问「本机网络」时，
  需要显式授权（`Browser.grantPermissions({permissions:['localNetworkAccess']})`），
  而没有授权时请求会静默挂起而不是立即失败。
  靶场的全部流量恰好都是「页面 ↔ 本机靶场服务端」。
- **实测结论**：同一份靶场代码在 `chromium-1169`（Chrome 136）上全绿，
  在 `chromium-1217`（Chrome 147）上连 `/health` 都导航不过去。
- **处理**：`tools/lib/browser.mjs` 的候选顺序把已知可用的 136 排在前面。
  这不是「支持旧版本」的偏好，而是**当前环境下唯一能跑验收的版本**。
- **什么算修复**：LNA 提供可编程的关闭开关，或验证器在
  `Page.addScriptToEvaluateOnNewDocument` 之前完成授权并能持久化。
  在那之前，Chrome 版本是靶场的前置条件，写进 README 的快速开始。

## 8. CDP 单次求值的返回上限（验收设施约束）

- **现象**：长轮次 + 64KB 二进制 + `includeBase64` 时，`Runtime.evaluate`
  返回的快照 JSON 可达 2.6 MB，超过 CDP 的单值上限；此时
  `result.value` 是 `undefined` 且**不抛异常**。
- **后果（已修复）**：早期验证器直接取整份快照，超限后被断言误判成
  「hook 未注入」。现在 `fetchSnapshotInPages` 在页面里先测长，
  超过 512KB 就按消息分页取回、在验证器侧拼装。
- **仍存在的边界**：单条消息自身超过上限时只能退化为「不带 base64」，
  此时二进制内容比对跳过。实测 64KB 载荷离这个边界还很远。
- **为什么写进文档**：这是「验收方自己的限制」，不是 hook 的缺陷；
  把它写清楚，Agent 看到「二进制内容未比对」时才知道自己该去做什么。
