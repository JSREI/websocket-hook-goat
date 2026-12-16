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
| **声明式 case 目录** | 维度交叉积生成几百条 standard、近三万条 full；每条都是纯数据，可 diff、可被任何语言复刻 |
| **CDP 验证器** | 真实 Chromium + document-start 注入 hook + 逐 case 断言，输出机器可读报告与能力矩阵 |

它**不**做的事情：不模拟「人肉逆向」的教学流程，不含 writeup，不评判「好不好用」——
只回答「hook 的行为与真实服务端、页面自身看到的是否一致」。

## 快速开始

```bash
# 1. 先构建被测对象
cd ../websocket-hook && npm run build

# 2. 回到靶场
cd ../websocket-hook-goat
npm run generate          # 生成 case 目录
npm test                  # 靶场自测（不需要浏览器）
npm run verify:smoke      # 9 条冒烟，约 20 秒
npm run verify:standard   # 239 条，约 100 秒
```

手动体验：

```bash
npm run serve     # http://127.0.0.1:10086/case/<caseId>
```

## 三档验收

| 档位 | 规模 | 耗时 | 用途 |
|---|---|---|---|
| `smoke` | 10 | ~20s | 每次改动前的快速自检 |
| `standard` | 239 | ~100s | 提 PR 前的完整验收 |
| `full` | 25,963 | 按分片跑 | 定时任务 / 发版前 |

```bash
npm run verify:full -- --shard 1/8   # 把 full 切成 8 片，只跑第 1 片
npm run verify:changed               # 按 git diff 自动选档
```

## 维度：case 从哪来

手写一万个页面不可维护。WebSocket 逆向的场景天然是多维正交的：

| 维度 | 取值 | 为什么重要 |
|---|---|---|
| 接收路径 | `onmessage` / `addEventListener` / `both` / `handleEvent` / `once` / `none` | 走的是 hook 里完全不同的拦截路径 |
| 发送路径 | `instance` / `prototype` / `beforeOpen` / `afterClose` | 原型绕过、非法时机不能伪造流量 |
| 载荷 | text / json / empty / utf8+emoji / ArrayBuffer / TypedArray / Blob / 64KB | Blob 与 ArrayBuffer 决定 hook 能否同步拿到内容 |
| binaryType | `blob` / `arraybuffer` | 浏览器默认 blob，站点改它时录制形态随之变化 |
| 服务端行为 | echo / 分片 / 连发 / 不回包 / 延迟 / 关闭 4001 / 强断 1006 / 握手拒绝 / ping / 主动下发 | 录制语义的真正难点 |
| 连接形态 | 单连接 / 双连接 / 重连 / 构造即发 / open 后发 / 连发两条 | 隔离、竞态、连发不丢 |
| 协议 | none / single / list | 协商结果必须出现在连接快照里 |
| 轮次 | 1 / 2 | 连发时不能丢第二条 |

- `standard` = 每个维度至少一次 + 高风险维度两两组合（239 条）
- `full` = 接收 × 载荷 × 服务端 × binaryType × 连接形态 × 协议 × 轮次（25,963 条）
- **硬案例**（`cases/hard/`）= 生成器表达不了的语义：WebSocketStream、Worker / iframe / Proxy / 注入前已存在、Agent 侧主动动作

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

## 报告

```
reports/verify-report.json   机器可读：每条 case 的每项检查与失败明细
reports/verify-report.md     人可读
reports/capability-matrix.md 能力矩阵：每项 $ws 能力被哪些 case 验证、是否全通过
```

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
server/          零依赖 WebSocket 服务端（帧编解码 / 连接剧本 / 路由）
harness/         页面运行时（探针 + 动作执行器）
cases/
  catalog.json   生成的 case 目录（纯数据）
  hard/          硬案例（真实代码，含断言函数）
tools/
  generate.mjs   维度 → case 目录
  verify.mjs     CDP 验证器
  matrix.mjs     能力矩阵
  lib/           CDP 客户端 / 浏览器探测 / 断言库
test/unit/       靶场自测（不需要浏览器）
docs/            覆盖说明与已知缺口
```

## 给 websocket-hook 的集成

在 `websocket-hook` 仓库里：

```bash
npm run goat:smoke      # 指向 ../websocket-hook-goat
```

靶场失败 = hook 回归。靶场自己出错会被 `npm test` 提前拦住。
