/**
 * case 空间 —— 解释「213 亿条」怎么来的，以及为什么不是简单叉积
 *
 * 版式：三个数字横排在一条带边框的带子里（像一个计数器面板），
 * 下面是自绘的维度表（不用 antd Table，避免默认表格样式与站点打架）。
 */
const DIMS = [
  ["接收路径", 6, "onmessage / addEventListener / both / handleEvent / once / none"],
  ["发送路径", 8, "实例 / 原型绕过 / CONNECTING / 关闭后 / 宏任务 / 微任务 / queueMicrotask / rAF"],
  [
    "首轮载荷",
    16,
    "文本 / JSON / 空串 / 中文 emoji / 生僻字 / ArrayBuffer / 4 种 TypedArray / DataView / Blob / 空 Blob / 64KB / 4KB",
  ],
  ["binaryType", 2, "blob / arraybuffer"],
  [
    "服务端行为",
    24,
    "echo / 2–64 片分片 / 连发 3 条 / 不回包 / 延迟 / 关闭 4001·1000·1001·3000 / 强断 1006 / 403·401·500 拒绝握手 / ping / 主动下发 / 二进制下发 / 双回包",
  ],
  [
    "连接形态",
    9,
    "单 / 双 / 混编双连接 / 重连 / 构造即发 / open 后发 / 连发两条 / 延迟再发 / 页面主动关闭",
  ],
  ["协议", 3, "none / 声明 chat / 声明 [chat, superchat] 但服务端选 superchat"],
  ["轮次", 16, "1 / 2 / 3 / 4 / 5 / 6 / 8 / 10 / 12 / 16 / 20 / 25 / 32 / 40 / 50 / 64"],
  ["节奏", 8, "0ms 同步连发到 500ms 慢发"],
  ["每轮载荷", 12, "同一连接里混发文本与二进制"],
  [
    "页面扰动",
    16,
    "摘监听器 / 替换 handler / 收到一条就关闭 / handler 抛异常 / 强制读 Blob / 切换 binaryType / 重复注册 / handler 里再发 / 关闭后重开 / 原型污染 / Symbol 事件名 / capture+once / 嵌套打开 / 清空 onerror / handler 里 JSON.parse",
  ],
  ["分片数", 13, "na / 2 / 3 / 4 / 5 / 6 / 8 / 9 / 12 / 16 / 20 / 32 / 64 片"],
];

const RULES = [
  ["beforeOpen 只与 immediate 形态组合", "CONNECTING 阶段的 send 只在构造后立即调用时才发生"],
  ["afterClose 需要服务端会回包", "否则页面永远进不到「关闭后尝试发送」的状态"],
  ["握手拒绝 → 协议只能 none、形态只能单连接", "拒绝时不会协商子协议，也不会开出第二条连接"],
  ["immediate 形态的服务端不能有 onMessage 剧本", "被拒绝的 send 收不到任何字节"],
  ["分片数只出现在分片类服务端行为上", "非分片行为的「分片数」没有任何语义"],
];

export function SpaceExplorer() {
  return (
    <section className="band" id="space">
      <div className="wrap">
        <div className="head reveal">
          <div className="no">03 / SPACE</div>
          <div>
            <h2>213 亿条，不是把几个数字乘一下</h2>
            <p>
              不物化成 JSON —— 那会是 100 GB 级。mega 档的做法是<b>case id 就是空间索引</b>：
              <code>mega-0000000123456789</code>，服务端与验证器共用一个无状态解码函数，
              按需把索引解成 spec / 剧本 / 断言期望。
            </p>
          </div>
        </div>

        <div className="space-top reveal">
          <div className="space-cell">
            <div className="k">组合坐标</div>
            <div className="v">98,919</div>
            <div className="t">形态 × 发送 × 服务端 × 协议 × 扰动 × 分片数，已剔除必然无法判定的组合</div>
          </div>
          <div className="space-cell">
            <div className="k">自由坐标</div>
            <div className="v">216,150</div>
            <div className="t">接收 × (载荷 × binaryType) × (轮次 × 节奏 × 每轮载荷)</div>
          </div>
          <div className="space-cell">
            <div className="k">空间总额</div>
            <div className="v amber">21,381,341,850</div>
            <div className="t">每个坐标都是一条互不相同、可单独重放的 case</div>
          </div>
        </div>

        <div className="split">
          <div className="dims reveal">
            <div className="dims-head">
              <span>维度</span>
              <span>取值</span>
              <span>取值内容</span>
            </div>
            {DIMS.map(([name, count, values]) => (
              <div className="dims-row" key={String(name)}>
                <span className="n">{name}</span>
                <span className="c">{count}</span>
                <span className="v">{values}</span>
              </div>
            ))}
          </div>

          <div>
            <div className="rules reveal">
              <h4>为什么不是简单叉积</h4>
              <div className="dim" style={{ fontSize: 13, marginBottom: 14 }}>
                空间里只保留<b style={{ color: "var(--fg-2)" }}>可判定</b>的组合。被剔除的都是必然无法判定的：
              </div>
              {RULES.map(([rule, why]) => (
                <div className="rule" key={rule}>
                  <div className="r">{rule}</div>
                  <div className="w">{why}</div>
                </div>
              ))}
            </div>
            <div className="note reveal">
              <b>索引是双射的</b>：单测保证 <code>encode(decode(i)) === i</code>。同一个索引永远解出同一份 case，
              两条不同 case 绝不会共用一个 id —— 这是「失败可以无限次重放」的前提。
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
