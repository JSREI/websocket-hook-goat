/**
 * 本地验收 —— 回答「必须本地启动吗？」
 *
 * 版式：左侧三行结论 + 右侧终端，下面一张自绘的档位表。
 * 结论必须最先出现，不能让读者读完整页才找到答案。
 */
const TIERS = [
  ["smoke", "16", "约 7 秒", "每次改动前的快速自检"],
  ["standard", "835", "约 3.5 分钟", "提 PR 前的完整验收"],
  ["anchors", "197", "约 1 分钟", "覆盖全部维度取值的定点回归"],
  ["mega", "568 / 3948", "约 2.7 / 19 分钟", "确定性配方取样，失败可无限重放"],
  ["mega-full", "21,381,341,850", "按分片", "遍历整个空间的一片，片与片严格不重叠"],
];

const CMD = [
  ["npm run generate", "生成 standard 目录 + 锚点 + manifest"],
  ["npm test", "39 条靶场自测（不需要浏览器）"],
  ["npm run verify:smoke", "16 条，约 7 秒"],
  ["npm run verify:standard", "835 条，约 3.5 分钟"],
  ["npm run verify:anchors", "197 条，覆盖全部维度取值"],
  ["npm run verify:mega:all", "3948 条，可断点续跑"],
  ["npm run sweep", "结构扫描 1 亿条，约 9 分钟"],
];

export function HowToRun() {
  return (
    <section className="band" id="run">
      <div className="wrap">
        <div className="head reveal">
          <div className="no">05 / RUN</div>
          <div>
            <h2>必须本地启动吗？——看不必，验收必须</h2>
            <p>
              在线演示证明了「case 语义」可理解、可交互；但三层断言需要
              <b>真实 Chromium、真实 TCP、真实分片帧</b>，这些只在本地（或 CI）复现。
            </p>
          </div>
        </div>

        <div className="split">
          <div className="reveal">
            <div className="note" style={{ marginTop: 0 }}>
              <b>验收离不开本地的三件事</b>
              <div style={{ marginTop: 8, lineHeight: 2 }}>
                · document-start 时序注入 hook，需要真实浏览器
                <br />· 强断（1006）与握手拒绝，需要真实 TCP
                <br />· 分片数量与时序，需要自写帧编码器
                <br />· 「事实层」必须是真实服务端进程，否则三层变两层
              </div>
            </div>
            <div className="note warn">
              <b>为什么演示可以放到 Pages</b>：演示只需要「剧本 + 浏览器内通道」。
              把 TCP 换成页面内模拟后，页面代码的写法与真实站点一致，足够说明 case 在考什么。
            </div>
            <div className="note">
              <b>CI 也不是 Pages</b>：<code>goat-verify.yml</code> 在 GitHub Actions 的
              Ubuntu runner 上跑真实 Chromium 与 node 服务端，用于在别人的机器上复算结论。
            </div>
          </div>

          <div className="term reveal">
            <div className="term-bar">
              <span className="term-dot" style={{ background: "#ff5f57" }} />
              <span className="term-dot" style={{ background: "#febc2e" }} />
              <span className="term-dot" style={{ background: "#28c840" }} />
              <span className="term-title">websocket-hook-goat · zsh</span>
            </div>
            <div className="term-body">
              {CMD.map(([cmd, desc]) => (
                <div key={cmd}>
                  <span className="c-prompt">$ </span>
                  <span>{cmd}</span>
                  <span className="c-dim">{"    # " + desc}</span>
                </div>
              ))}
              <div className="c-dim"> </div>
              <div>
                <span className="c-ok">通过 835，失败 0，用时 209.7s</span>
                <span className="cursor" style={{ marginLeft: 8 }} />
              </div>
            </div>
          </div>
        </div>

        <div className="tiers reveal" style={{ marginTop: 26 }}>
          <div className="tier-row head">
            <span>档位</span>
            <span>规模</span>
            <span>耗时</span>
            <span>用途</span>
          </div>
          {TIERS.map(([tier, size, time, use]) => (
            <div className="tier-row" key={tier}>
              <span className="tier-name">{tier}</span>
              <span className="tier-size">{size}</span>
              <span className="tier-time">{time}</span>
              <span className="tier-use">{use}</span>
            </div>
          ))}
        </div>

        <div className="dim reveal" style={{ fontSize: 13, marginTop: 14, fontFamily: "var(--mono)" }}>
          实测吞吐约 251 ms/条（8 路并发）。跑完整个空间约 149 万机器小时 ——
          这正是 anchors 定点回归与 shard-run.sh 分片累加存在的理由。
        </div>

        <div className="reveal" style={{ marginTop: 34 }}>
          <h3 style={{ fontSize: 17, margin: "0 0 6px", letterSpacing: "-0.01em" }}>
            靶场能不能跑在 GitHub Pages 上？
          </h3>
          <div className="dim" style={{ fontSize: 13.5, marginBottom: 14 }}>
            可以，但要分清三件事。这也是本站点自身的部署方式。
          </div>
          <div className="tiers">
            <div className="tier-row head">
              <span>用途</span>
              <span>能否在 Pages</span>
              <span>关键约束</span>
              <span>说明</span>
            </div>
            {[
              ["静态官网", "能", "无", "Vite 构建产物，Pages 直接托管"],
              ["在线演示", "能（形态不同）", "无 node 进程", "服务端剧本改在页面内执行"],
              ["完整验收", "不能", "真实 TCP / 帧时序", "三层断言的事实层必须是真实服务端"],
            ].map(([use, ok, limit, note]) => (
              <div className="tier-row" key={use}>
                <span className="tier-name">{use}</span>
                <span className="tier-size" style={{ color: ok === "不能" ? "var(--red)" : "var(--green)" }}>{ok}</span>
                <span className="tier-time">{limit}</span>
                <span className="tier-use">{note}</span>
              </div>
            ))}
          </div>
          <div className="note warn">
            <b>为什么不能把服务端也搬过去</b>：Service Worker 拦的是 fetch，拦不住 WebSocket 的升级握手；
            <code>new WebSocket()</code> 一定要求真实 TLS 端点。所以演示只能用「替身 WebSocket + 页面内剧本」，
            而不能用「假 WS 服务端」。完整论证与实测记录见仓库 <code>docs/deployment.md</code>。
          </div>
        </div>
      </div>
    </section>
  );
}
