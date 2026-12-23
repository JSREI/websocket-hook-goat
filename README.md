# WebSocket Hook Goat 🎯

> 面向 Agent 的 WebSocket 逆向靶场。它不教人怎么用工具，而是**给工具出考卷**：
> 每一条 case 都是真实站点里出现过的 WebSocket 用法，断言只看 `$ws` 的公开返回值与页面探针。

配合 **[websocket-hook](https://github.com/JSREI/websocket-hook)** 使用。

---

## 这是什么

`websocket-hook` 的产品定位已经从「人在 DevTools 里看日志」转向「Agent 直接调用」。
这就带来一个必须回答的问题：

> **我们凭什么相信 hook 抓到了该抓的、没伪造不该有的？**

这个仓库就是答案。它由三部分组成：

| 部分 | 作用 |
|---|---|
| **零依赖 WebSocket 服务端** | 精确制造真实逆向里最难的边界：分片帧、ping/pong、自定义关闭码、TCP 强断（1006）、握手拒绝 |
| **case 空间** | 维度定义出一个 **213.8 亿条**、互不相同且可逐条重放的 case 空间；standard 档物化成几百条 JSON，mega 档用「索引即 case」按需构造 |
| **CDP 验证器** | 真实 Chromium + document-start 注入 hook + 逐 case 断言，输出机器可读报告与能力矩阵 |

它**不**做的事情：不模拟「人肉逆向」的教学流程，不含 writeup，不评判「好不好用」——
只回答「hook 的行为与真实服务端、页面自身看到的是否一致」。

## 快速开始

> **前置条件**：需要一个能访问 localhost 的 Chromium。
> Chrome 147+ 的 Local Network Access 权限门会让「页面 ↔ 本地服务端」的
> 导航与 WebSocket 静默挂起；靶场优先使用已知可用的 Chromium 136
> （`tools/lib/browser.mjs` 的候选列表负责选择，`CHROME_PATH` 可强制覆盖）。
> 详见 [docs/known-gaps.md](docs/known-gaps.md) 第 7 条。

```bash
# 1. 先构建被测对象
cd ../websocket-hook && npm run build

# 2. 回到靶场
cd ../websocket-hook-goat
npm run generate          # 生成 standard 目录 + 锚点 + manifest
npm test                  # 靶场自测（不需要浏览器）
npm run verify:smoke      # 16 条冒烟，约 10 秒
npm run verify:standard   # 800+ 条，约 5 分钟
```

手动体验（任意一条 case，包括空间里的任意索引）：

```bash
npm run serve
# http://127.0.0.1:10086/case/<standard-id>
# http://127.0.0.1:10086/case/mega-0000000123456789
```

## 档位验收

| 档位 | 规模 | 用途 |
|---|---|---|
| `smoke` | 16 | 每次改动前的快速自检 |
| `standard` | 835 | 提 PR 前的完整验收（每个维度至少一次 + 高风险组合） |
| `anchors` | 197 | mega 空间里覆盖**全部维度取值**的固定索引，定点回归 |
| `mega` | broad 568 / all 3948 | 确定性配方取样；`all` 合并全部配方，失败可无限重放 |
| `mega-full` | 21,381,341,850 | 遍历整个空间的一片；必须 `--shard i/N` |

```bash
npm run verify:anchors                          # 覆盖全部维度取值的锚点
npm run verify:mega                             # broad 配方，568 条
npm run verify:mega:all                         # 合并全部配方去重，3948 条
npm run verify:mega-full -- --shard 1/2000      # 空间按全局索引取模，片与片严格不重叠
npm run verify:changed                          # 按 git diff 自动选档
npm run space                                   # 空间规模、合法性约束、成本估算
npm run coverage                                # 跨报告、跨分片累加覆盖率
npm run sweep                                   # 逐条结构扫描前 1 亿条（十几万条/秒，约 9 分钟）
npm run sweep -- --full                         # 扫描整个 213 亿条空间（约 4 小时）

# 长时间分片跑：断点续跑 + 有界并行 + 自动汇总覆盖率
tools/shard-run.sh all 20 4                     # 20 片、4 进程并行
tools/shard-run.sh 7 20                         # 只跑第 7 片（已有报告会自动跳过）
```

## 维度：case 空间从哪来

手写上亿个页面不可维护，物化成 JSON 会到 100 GB 级。mega 档的解法是
**case id 就是空间索引**：`tools/lib/space.mjs` 定义坐标轴与合法性约束，
服务端按需把索引解成 spec / 剧本 / 断言期望。

| 维度 | 取值数 | 为什么重要 |
|---|---|---|
| 接收路径 | 6 | `onmessage` / `addEventListener` / `both` / `handleEvent` / `once` / `none` 走的是完全不同的拦截路径 |
| 发送路径 | 8 | 实例 / 原型绕过 / CONNECTING / 关闭后 / 宏任务 / 微任务 / queueMicrotask / rAF |
| 首轮载荷 | 16 | 文本 / JSON / 空串 / 中文 emoji / 生僻字 / ArrayBuffer / 四种 TypedArray / DataView / Blob / 空 Blob / 64KB / 4KB 文本 |
| binaryType | 2 | 浏览器默认 blob；站点改 arraybuffer 时录制形态随之变化 |
| 服务端行为 | 24 | echo / 2–64 片分片 / 连发 3 条 / 不回包 / 延迟 / 关闭 4001·1000·1001·3000 / 强断 1006 / 403·401·500 拒绝握手 / ping / 主动下发 / 二进制下发 / 双回包 |
| 连接形态 | 9 | 单 / 双 / 混编双连接 / 重连 / 构造即发 / open 后发 / 连发两条 / 延迟再发 / 页面主动关闭 |
| 协议 | 3 | none / 声明 chat / 声明 [chat, superchat] 但服务端选 superchat |
| 轮次 | 16 | 1 / 2 / 3 / 4 / 5 / 6 / 8 / 10 / 12 / 16 / 20 / 25 / 32 / 40 / 50 / 64 条连发 |
| 节奏 | 8 | 0ms 同步连发到 500ms 慢发 |
| 每轮载荷 | 12 | 同一连接里混发文本与二进制 |
| 页面扰动 | 16 | 摘监听器 / 替换 handler / 收到一条就关闭 / handler 抛异常 / 强制读 Blob / 切换 binaryType / 重复注册 / handler 里再发 / 关闭后重开 / 原型污染 / Symbol 事件名 / capture+once / 嵌套打开 / 清空 onerror / handler 里 JSON.parse |
| 分片数 | 13 | na / 2 / 3 / 4 / 5 / 6 / 8 / 9 / 12 / 16 / 20 / 32 / 64 片 |

```
组合坐标 = 形态 × 发送 × 服务端 × 协议 × 扰动 × 分片数   =  98,919（已剔除必然无法判定的组合）
自由坐标 = 接收 × (载荷 × binaryType) × (轮次 × 节奏 × 每轮载荷) = 216,150
空间      = 98,919 × 216,150                          =  21,381,341,850
```

- `standard` = 每个维度至少一次 + 高风险两两组合，物化成 `cases/catalog-standard.json`（835 条）
- `anchors` = 空间里覆盖全部维度取值的固定索引，`cases/anchors.json`（197 条）
- **硬案例**（`cases/hard/`）= 生成器表达不了的语义：WebSocketStream、Worker / iframe / Proxy / 注入前已存在、Agent 侧主动动作

为什么不是简单叉积：握手拒绝 + 双连接永远判不出任何东西，
`immediate` 形态 + 有 `onMessage` 剧本的服务端同样。空间里只保留**可判定**的组合；
完整约束与理由见 `reports/space-report.md`。

## 硬案例覆盖的语义

生成器只表达「页面怎么收发」。有一类能力是 **hook 收到字节之后怎么解释**，
它们没有对应的页面动作维度，因此放在 `cases/hard/`：

| 硬案例 | 验证什么 |
|---|---|
| `hard-websocket-stream` | `WebSocketStream` 的 `opened` / `closed` / `readable` / `writable` 独立 hook |
| `hard-connection-sources` | Worker / iframe / Proxy / 注入前已存在 —— 四类非标准连接来源的可见性（含已知缺口） |
| `hard-agent-actions` | Agent 主动能力：`send(ref)` / `registerScript` / `exportData` / `decryptMessage` |
| `hard-format-codecs` | 二进制解释能力：msgpack / protobuf 结构识别、gzip 展开、协议聚类 |

硬案例不计入空间坐标，报告里标 `hard: true`；覆盖率工具单独统计，不混入坐标去重集合。

## 断言：只看公开契约

每条 case 的断言来自三个独立来源：

1. **`$ws` 快照**（`__wsSnapshot`）：hook 声称自己看到了什么
2. **页面探针**（`GOAT.state`）：页面**自己**的监听器看到了什么，完全不经过 hook
3. **服务端事件流**（`/__server-events`）：服务端实际收发/关闭了什么

三者对齐才算通过。典型断言：

- `hook 记录的 send 与服务端实收条数一致`
- `分片消息被重组为一条`
- `页面读到的数据内容与服务端一致`
- `onmessage 与 addEventListener 同用不重复录制`
- `被浏览器拒绝的 send 不被录成正常消息`
- `子协议协商为 chat`

失败时报告里带期望值与实际值，可以直接定位是 hook 漏抓、还是靶场 case 设计有问题。

## 「结构覆盖」与「运行时覆盖」是两件事

- **结构覆盖**（`npm run sweep`）：逐条解码、双射校验、剧本校验、扰动代码编译，
  不需要浏览器。18 万条/秒，1 亿条约 9 分钟，整个空间约 4 小时。
  它证明的是：说「覆盖 N 条」时，N 条 case 每一条都真实存在、互不相同、结构合法。
- **运行时覆盖**（`verify.mjs` 各档位）：在真实 Chromium + 真实服务端里跑，
  三层断言对齐。standard（835 条）与 anchors（197 条）几分钟就能跑完；
  mega-full 是几天量级的工程，靠 `--shard` 与 `--max-cases` 分步、可累加。

没有结构扫描，1 亿条只是算术；没有运行时验证，1 亿条只是跑不过的空壳。
两个数字都放进报告，读者能分辨自己看到的是哪一个。

## 报告

```
reports/verify-report-<tier>.json   机器可读：每条 case 的每项检查与失败明细（含完整 spec）
reports/verify-report-<tier>.md     人可读
reports/capability-matrix.md        能力矩阵：每项 $ws 能力被哪些 case 验证、是否全通过
reports/space-report.md             空间报告：维度基数、合法性约束、成本估算与吞吐实测
reports/sweep-report.md             结构扫描：逐条检查了哪些、扫了多少、失败多少
reports/coverage-report.md          覆盖率：跨报告/分片累加，维度取值与失败明细
```

每条失败记录都带 case id（standard 是维度签名，mega 是空间索引），
可以直接 `--only <id>` 或打开 `/case/<id>` 重放。

## 已知缺口

靶场对「hook 抓不到」的场景不假装能抓，而是显式列为 gap 并记录实测结论：

| 场景 | 现状 | 原因 |
|---|---|---|
| Worker / iframe 内的 WebSocket | 主线程 hook 抓不到 | hook 装在主 realm 的构造器上；子 realm 有独立全局 |
| hook 注入前已存在的连接 | 抓不到 | 构造已发生，没有实例可拦（attach 到已打开页面的形态） |
| 页面从不读取的 WebSocketStream | 无 receive 录制 | `readable` 是拉式流，页面不读时代理不会被调用 |

详见 [docs/known-gaps.md](docs/known-gaps.md)。

## 目录结构

```
server/             零依赖 WebSocket 服务端（帧编解码 / 连接剧本 / 路由 / 索引→case）
  case-space.mjs    mega 索引 → spec / 剧本 / 期望 / 页面扰动代码
harness/            页面运行时（探针 + 按维度执行页面动作）
cases/
  catalog-standard.json  standard 档（物化、可 diff，835 条）
  anchors.json     mega 空间里覆盖全部维度取值的固定索引（197 条）
  manifest.md      维度清单与冒烟档
  hard/            硬案例（真实代码，含断言函数）
tools/
  lib/space.mjs    坐标轴、合法性约束、索引双射（纯数据，无 Node 依赖）
  lib/recipe.mjs   确定性取样配方（broad / wire / teardown / volume / fragment）
  generate.mjs     standard 目录 + 锚点 + manifest
  verify.mjs       CDP 验证器（standard / anchors / mega / mega-full）
  matrix.mjs       能力矩阵
  space-report.mjs 空间与成本报告
  sweep.mjs        结构扫描：逐条证明 case 存在、互不相同、结构合法
  coverage.mjs     跨报告/跨分片累加覆盖率
  shard-run.sh     长时间分片跑（断点续跑 + 有界并行 + 自动汇总）
test/unit/         靶场自测（不需要浏览器）
docs/              设计说明与已知缺口
```

## 「覆盖 1 亿条」是什么意思

空间的 21,381,341,850 条 case 每一条都：

- 有唯一 id（`mega-<16 位索引>`），`encode(decode(i)) === i` 由单测保证；
- 能通过 `?case=<id>` 独立打开、通过 `--only <id>` 独立回归；
- 由维度机械推导出的 spec / 剧本 / 断言，不存在「凑数组合」。

`mega-full --shard i/N` 按全局索引取模遍历，片与片严格不重叠：
分片号递增 = 覆盖率单调上升，任何一段时间跑出来的报告都能累加。
`reports/space-report.md` 会按实测吞吐给出「跑完整空间需要多少机器小时」的估算 ——
这个数字存在本身，就是分片工程和 `anchors` 定点回归存在的理由。

### 当前实测（本仓库内，可复算）

| 验证层 | 工具 | 结果 |
|---|---|---|
| 结构扫描 | `npm run sweep -- --count 100000000` | **100,000,000 条**逐条检查，**0 失败**（约 9–10 分钟） |
| smoke | `npm run verify:smoke` | 16/16，约 7 秒 |
| standard | `npm run verify:standard` | 835/835，约 3.5 分钟 |
| anchors | `npm run verify:anchors` | 197/197，约 1 分钟 |
| mega（全部配方去重） | `npm run verify:mega:all -- --checkpoint` | **3,948/3,948**，0 失败，19.5 分钟（按 200 条一批落盘，可断点续跑） |
| 结构扫描全空间 | `npm run sweep -- --full` | 21,381,341,850 条，约 3–4 小时（不分片） |

> 「1 亿条」的验收口径是：**结构层 1 亿条全量逐条通过** +
> **运行时层每一个维度取值都由 anchors 覆盖（197 条，全绿）**，
> 并且 `mega:all` 的 3,948 条把「服务端行为 × 连接形态」的 162/216 格、
> 「接收路径 × 发送路径」的 48/48 格全部跑到。
> 运行时覆盖整个 213 亿条空间是数万机器小时的工程，由 `shard-run.sh` 分片累积 ——
> 报告与覆盖率不会因为中断而丢失。

## 自动化评测机制

靶场的可信度不是「跑一次全绿」，而是一套可复算的机制：

| 层 | 命令 | 证明什么 |
|---|---|---|
| 结构扫描 | `npm run sweep` | 1 亿条 case 都存在、互不相同、结构合法 |
| 断言核对（元测试） | `npm run verify:fault && npm run fault:report` | 给 `$ws` 注入 10 类已知缺陷，**断言必须抓到它们** |
| 运行时验收 | `npm run verify:standard` / `anchors` / `mega:all` | 真实 Chromium + 真实服务端，三层断言对齐 |

其中「断言核对」是评测框架的核心：它排除「断言什么都放过」这种自欺。
第一次运行时它确实暴露了断言的真实漏洞（伪造非法 send 抓不到、事件桶串号、
`--only` 覆盖主报告），并已全部修复 —— 过程与结论见
[docs/evaluation.md](docs/evaluation.md)，证据表见 `reports/fault-report.md`。

## 验收证据

所有数字的完整证据链、复算命令与「为什么运行时不是 1 亿条」的解释，
见 [docs/evidence.md](docs/evidence.md)。


## 官网与在线演示

仓库自带一个介绍官网（`website/`，TypeScript + React + Ant Design）：

```bash
npm run site:data     # 从 cases/anchors.json 导出演示数据到 website/src/data/
npm run site:dev      # 本地开发：http://localhost:5173/websocket-hook-goat/
npm run site:build    # 产出静态站点到 website/dist
```

推送到 `main` 后由 GitHub Actions（`.github/workflows/website.yml`）自动构建并部署到
GitHub Pages：<https://jsrei.github.io/websocket-hook-goat/>。

### 在线演示能做什么、不能做什么

GitHub Pages 只能托管静态文件，**不能运行 node 服务端**。所以官网上有两种形态：

| 形态 | 怎么做 | 能验证什么 |
|---|---|---|
| 在线演示 | 服务端剧本搬进页面，由「替身 WebSocket」按剧本派发 | case 语义、分片、关闭码、页面侧观察结果 |
| 本地验收 | 真实 Chromium + 真实 TCP 服务端 + 三层断言 | 全部结论（强断 1006、握手拒绝、真实帧时序） |

因此：**看**不必本地，**验收**必须本地。演示页面里也写明了这一点，
不允许读者把演示结果当成验收结论。

完整的部署形态分析（为什么 Pages 不能承载验收、未来若要完全在线需要什么）
见 [docs/deployment.md](docs/deployment.md)。


## 给 websocket-hook 的集成

在 `websocket-hook` 仓库里：

```bash
npm run goat:smoke      # 指向 ../websocket-hook-goat
```

靶场失败 = hook 回归。靶场自己出错会被 `npm test` 提前拦住。
