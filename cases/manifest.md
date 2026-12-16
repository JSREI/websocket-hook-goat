# 靶场清单（自动生成，勿手改）

- standard：**239**（smoke **10**）
- full：**16171**（按需生成，不进仓库）

## 维度

| 维度 | 取值 | 为什么重要 |
| --- | --- | --- |
| 接收路径 | onmessage / addEventListener / both / handleEvent / once / none | onmessage 与 addEventListener 走的是不同拦截路径，去重与 once 都依赖它们 |
| 发送路径 | instance / prototype / beforeOpen / afterClose | 原型调用会绕过实例包装；不合法的时机必须抛异常而不是被 hook 吞掉 |
| 载荷 | text / json / empty / utf8cn / arraybuffer / uint8array / blob / binaryLarge | Blob 与 ArrayBuffer 决定 hook 能否同步拿到内容 |
| binaryType | blob / arraybuffer | 浏览器默认 blob；站点改 arraybuffer 时录制形态随之变化 |
| 服务端行为 | echo / echoFragment / burst / silent / delayed / closeAfterReply / abortAfterReply / rejectHandshake / ping / openReply | 分片、连发、强断、拒绝握手是录制语义的真正难点 |
| 连接形态 | single / two / reconnect / immediate / sendOnOpen / sendOnOpenTwice | 双连接隔离、重连、构造即发 |
| 协议 | none / single / list | 子协议协商结果必须出现在连接快照里 |
| 轮次 | 1 / 2 | 连发时不能丢第二条 |

## 冒烟档

| case | 标题 |
| --- | --- |
| receive-onmessage-instance-text-blob-echo-sendonopen-none-v1 | onmessage 属性 × socket.send × 文本 × 逐条回显 |
| receive-addeventlistener-instance-json-blob-echo-sendonopen-none-v1 | addEventListener × socket.send × JSON 文本 × 逐条回显 |
| receive-addeventlistener-instance-arraybuffer-arraybuffer-echo-sendonopen-none-v1 | addEventListener × socket.send × ArrayBuffer × 逐条回显 |
| receive-onmessage-instance-blob-blob-echo-sendonopen-none-v1 | onmessage 属性 × socket.send × Blob × 逐条回显 |
| server-addeventlistener-instance-text-blob-echofragment-sendonopen-none-v1 | addEventListener × socket.send × 文本 × 回显时分 3 片 |
| server-addeventlistener-instance-text-blob-abortafterreply-sendonopen-none-v1 | addEventListener × socket.send × 文本 × 回包后强断 TCP |
| edge-onmessage-instance-text-blob-closeafterreply-sendonopen-none-v1 | onmessage 属性 × socket.send × 文本 × 回包后关闭 4001 |
| receive-none-instance-json-blob-echo-sendonopen-none-v1 | 页面不注册 handler × socket.send × JSON 文本 × 逐条回显 |
| receive-once-instance-text-blob-echo-sendonopen-none-v1 | addEventListener + once × socket.send × 文本 × 逐条回显 |
| receive-handleevent-instance-text-blob-echo-sendonopen-none-v1 | EventListenerObject（handleEvent） × socket.send × 文本 × 逐条回显 |

## 硬案例

| case | 标题 | 为什么不能用生成器表达 |
| --- | --- | --- |
| hard-agent-actions | Agent 侧能力：发包、插件改写、导出、加密分析 | 这些能力的触发者是 Agent；入口是 CDP 求值 / 页面全局 API，不是页面业务代码 |
| hard-connection-sources | 连接来源矩阵：Worker / iframe / Proxy / 注入前已存在 | 生成器只覆盖「主页面 new WebSocket」；这四类来源的可见性各不相同 |
| hard-websocket-stream | WebSocketStream 流式收发与关闭 | WebSocketStream 没有 send/onmessage，走的是另一套 stream hook 与录制适配 |
