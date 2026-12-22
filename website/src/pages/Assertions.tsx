/**
 * 三层断言 —— 站点的核心说服部分
 *
 * 视觉上把「三个独立的眼睛」做成三根柱子（顶部有色条区分层级），
 * 下面再拆成「走查」与「断言清单」，而不是再套一层卡片。
 */
import { CloudServerOutlined, FundOutlined, ApiOutlined } from "@ant-design/icons";

const EYES = [
  {
    icon: <CloudServerOutlined />,
    k: "Layer 01 · FACT",
    title: "服务端事件流",
    who: "服务端实际收发了什么",
    why: "独立于 hook 与页面。它是「事实」这一层，不经过任何被测代码。",
    impl: "GET /__server-events?case=<id>",
  },
  {
    icon: <FundOutlined />,
    k: "Layer 02 · ORACLE",
    title: "页面探针",
    who: "页面自己的监听器看到了什么",
    why: "只用标准 addEventListener，完全绕开 hook —— 它证明页面没被搞坏。",
    impl: "GOAT.state.sockets[]",
  },
  {
    icon: <ApiOutlined />,
    k: "Layer 03 · SUBJECT",
    title: "$ws 快照",
    who: "hook 声称自己看到了什么",
    why: "这是被测对象。它必须和前两层对得上，而不是自说自话。",
    impl: "__wsSnapshot({ messageLimit })",
  },
];

const CHECKS = [
  "hook 记录的 send 与服务端实收条数一致",
  "分片消息被重组为一条",
  "页面读到的数据内容与服务端一致",
  "onmessage 与 addEventListener 同用不重复录制",
  "被浏览器拒绝的 send 不被录成正常消息",
  "子协议协商为 superchat（以服务端选择为准）",
];

const WALK = [
  ["> inject", "Page.addScriptToEvaluateOnNewDocument(hook)  ← 唯一能保证 hook 先于页面"],
  ["> page  ", "页面脚本按 spec 打开连接、发送、注册接收路径"],
  ["> server", "服务端按剧本执行：echo / 分片 / 连发 / 延迟 / 关闭 / 强断"],
  ["> wait  ", "等页面标记 __GOAT_DONE，再取三方数据"],
  ["> assert", "逐项对齐条数、字节、closeCode、子协议、去重、非法 send"],
  ["✓ result", "失败时报告带「期望 / 实际」与完整维度签名，可按 id 重放"],
];

export function Assertions() {
  return (
    <section className="band" id="assertions">
      <div className="wrap">
        <div className="head reveal">
          <div className="no">02 / PROOF</div>
          <div>
            <h2>三层独立的眼睛，少一层就会自欺</h2>
            <p>
              只对 hook 与页面：页面可能压根没收到，两边都是 0 也算「一致」。
              只对 hook 与服务端：handler 被 hook 搞坏了、条数却对得上。
              <b>三方同时对齐</b>，才能同时验证「抓到了」与「没破坏页面」。
            </p>
          </div>
        </div>

        <div className="layers">
          {EYES.map(eye => (
            <div className="layer reveal" key={eye.title}>
              <div className="layer-k">{eye.k}</div>
              <h3>
                <span style={{ color: "var(--cyan)", marginRight: 8 }}>{eye.icon}</span>
                {eye.title}
              </h3>
              <div className="who">{eye.who}</div>
              <p>{eye.why}</p>
              <div className="impl">{eye.impl}</div>
            </div>
          ))}
        </div>

        <div className="split">
          <div className="walk reveal">
            {WALK.map(([tag, text]) => (
              <div key={tag}>
                <span className={tag.startsWith("✓") ? "c-ok" : "c-prompt"}>{tag.padEnd(10)}</span>
                <span className="c-dim">{text}</span>
              </div>
            ))}
          </div>

          <div>
            <div className="checks reveal">
              <h4>典型断言（只看公开契约）</h4>
              <ul style={{ margin: 0, padding: 0 }}>
                {CHECKS.map(text => (
                  <li key={text}>
                    <span className="ok">✓</span>
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="note warn reveal">
              <b>拆连场景允许「已发出未送达」</b>：服务端回包后立即关闭/强断时，
              页面发出的字节可能随 TCP 一起消失。断言只要求 hook 不多造、也不比页面少到不可能，
              而不是机械地要求相等。
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
