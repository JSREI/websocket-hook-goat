# 靶场清单（自动生成，勿手改）

- standard：**835**（smoke **16**）
- mega：**21,381,341,850** 条（不物化；case id 即空间索引）
- mega 组合坐标：**98919**，自由坐标：**216150**
- 锚点：**197** 条（覆盖全部维度取值，用于定点回归）

## 维度

| 维度 | 取值 | 为什么重要 |
| --- | --- | --- |
| 接收路径 | onmessage / addEventListener / both / handleEvent / once / none | onmessage 与 addEventListener 走不同拦截路径，去重与 once 都依赖它们 |
| 发送路径 | instance / prototype / beforeOpen / afterClose / setTimeout / microtask / queueMicrotask / requestAnimationFrame | 原型调用绕过实例包装；异步时机不能漏；非法时机不能伪造 |
| 首轮载荷 | text / json / empty / utf8cn / arraybuffer / uint8array / blob / binaryLarge / float64array / uint32array / dataview / int8array / blobEmpty / textLong / utf8surrogate / jsonUnicode | Blob / 视图 / 64KB 决定 hook 能否同步或异步拿到内容 |
| binaryType | blob / arraybuffer | 站点改 arraybuffer 时录制形态随之变化 |
| 服务端行为 | echo / echoFragment / burst / silent / delayed / closeAfterReply / abortAfterReply / rejectHandshake / ping / openReply / fragmentBinary / pingThenClose / abortOnOpen / closeOnOpen / replyBinary / echoCloseImmediate / echoAbortImmediate / silentClose3000 / silentAbort300 / rejectHandshake401 / rejectHandshake500 / pingBurst3 / doubleReply / replyNonce | 分片、连发、强断、拒绝握手是录制语义的真正难点 |
| 连接形态 | single / two / reconnect / immediate / sendOnOpen / sendOnOpenTwice / sendAfterOpen / twoMixed / pageClose | 双连接隔离、重连、页面主动关闭、构造即发 |
| 协议 | none / single / list | 协商结果必须出现在连接快照里（list 选 superchat） |
| 轮次 | 1 / 2 / 3 / 4 / 5 / 6 / 8 / 10 / 12 / 16 / 20 / 25 / 32 / 40 / 50 / 64 | 几十条连发时不能丢、不能串位 |
| 节奏 | 0 / 1 / 5 / 15 / 40 / 100 / 250 / 500 | 0ms 同步连发与 500ms 慢发是两类竞态 |
| 每轮载荷 | text / json / empty / utf8cn / arraybuffer / blob / uint8array / binaryLarge / textLong / float64array / jsonUnicode / blobEmpty | 同一连接里混发文本与二进制 |
| 页面扰动 | none / listenerRemove / listenerReplace / closeInHandler / throwInHandler / bufferRead / binaryTypeFlip / duplicateHeavy / sendInHandler / reopenAfterClose / protoPollute / symbolKey / captureOnce / nestedDispatch / errorHookOff / jsonParseInHandler | 摘监听器、抛异常、原型污染、Symbol 事件名 |
| 分片数 | na / 2 / 3 / 4 / 5 / 6 / 8 / 9 / 12 / 16 / 20 / 32 / 64 | 2 片到 64 片，重组必须始终是一条 |

## 冒烟档

| case | 标题 |
| --- | --- |
| receive-onmessage-instance-text-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × 文本 |
| receive-addeventlistener-instance-json-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × JSON 文本 |
| receive-onmessage-instance-arraybuffer-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × ArrayBuffer |
| receive-onmessage-instance-blob-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × Blob |
| receive-none-instance-text-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × 文本 |
| receive-once-instance-text-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × 文本 |
| receive-handleevent-instance-text-blob-echo-single-none-v1-p0-mtext-tnone-fna | 单连接 × 逐条回显 × 文本 |
| server-addeventlistener-instance-text-blob-echofragment-single-none-v1-p0-mtext-tnone-f3 | 单连接 × 回显时分片 × 文本 |
| server-addeventlistener-instance-text-blob-abortafterreply-single-none-v1-p0-mtext-tnone-fna | 单连接 × 回包后强断 TCP × 文本 |
| server-addeventlistener-instance-text-blob-closeafterreply-single-none-v1-p0-mtext-tnone-fna | 单连接 × 回包后关闭 4001 × 文本 |
| server-addeventlistener-instance-text-blob-rejecthandshake-single-none-v1-p0-mtext-tnone-fna | 单连接 × 握手 403 拒绝 × 文本 |
| send-onmessage-prototype-text-blob-echo-single-none-v2-p5-mtext-tnone-fna | 单连接 × 逐条回显 × 文本 |
| send-onmessage-beforeopen-text-blob-silent-immediate-none-v1-p0-mtext-tnone-fna | 构造后立即 send × 不回包 × 文本 |
| shape-onmessage-instance-json-blob-echo-two-none-v1-p0-mtext-tnone-fna | 两条连接（同剧本） × 逐条回显 × JSON 文本 |
| burst-addeventlistener-instance-text-blob-replynonce-single-none-v25-p0-mjson-tnone-fna | 单连接 × 回包附带请求序号 × 文本 |
| trick-addeventlistener-instance-text-blob-echo-single-none-v1-p0-mtext-tthrowinhandler-fna | 单连接 × 逐条回显 × 文本 |

## 硬案例

| case | 标题 | 为什么不能用生成器表达 |
| --- | --- | --- |
| hard-agent-actions | Agent 侧能力：发包、插件改写、导出、加密分析 | 这些能力的触发者是 Agent；入口是 CDP 求值 / 页面全局 API，不是页面业务代码 |
| hard-connection-sources | 连接来源矩阵：Worker / iframe / Proxy / 注入前已存在 | 生成器只覆盖「主页面 new WebSocket」；这四类来源的可见性各不相同 |
| hard-format-codecs | 二进制编码器 / 压缩展开 / 协议结构推断 | 这几项能力没有页面维度可生成，但决定 Agent 能否读懂二进制协议 |
| hard-websocket-stream | WebSocketStream 流式收发与关闭 | WebSocketStream 没有 send/onmessage，走的是另一套 stream hook 与录制适配 |
