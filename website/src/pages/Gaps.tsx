/**
 * 已知边界 —— 把「抓不到」的场景显式记录下来
 *
 * 版式：两列缺口卡，但每张卡用颜色标签区分类别（hook 缺口 / API 限制 / 环境约束），
 * 且「兜底」一行始终存在 —— 让读者知道每条边界对应什么行动。
 */
const GAPS = [
  {
    sev: "hook",
    tag: "hook 缺口",
    title: "Worker 内的 WebSocket",
    why: "hook 装在主 realm 的构造器上；Worker 有独立全局",
    fix: "在 Worker 脚本里单独注入，或 CDP 对每个 worker target 单独注入",
  },
  {
    sev: "hook",
    tag: "hook 缺口",
    title: "iframe（跨 realm）内的 WebSocket",
    why: "同源 iframe 仍是独立 realm，主线程 hook 看不到",
    fix: "CDP 侧对 iframe 的 execution context 单独注入",
  },
  {
    sev: "hook",
    tag: "hook 缺口",
    title: "hook 注入前已存在的连接",
    why: "构造已经发生，没有实例可拦",
    fix: "要求页面加载前注入（油猴 document-start 本身满足），或提供 attachSocket API",
  },
  {
    sev: "api",
    tag: "API 限制",
    title: "页面从不读取的 WebSocketStream",
    why: "readable 是拉式流；页面不读，代理的 transform 不会被调用",
    fix: "无。文档中必须写清「流式抓包只在页面读取时才有 receive」",
  },
  {
    sev: "env",
    tag: "环境约束",
    title: "Chrome 147+ 的 Local Network Access",
    why: "页面访问 localhost 需要显式授权，未授权时导航与 WebSocket 静默挂起",
    fix: "靶场优先使用已知可用的 Chromium 136；CHROME_PATH 可强制指定",
  },
  {
    sev: "env",
    tag: "验收设施",
    title: "CDP 单次求值返回上限",
    why: "长轮次 + 64KB 二进制时快照可达 2.6MB，超过上限且不抛异常",
    fix: "已修复：超过 512KB 时按消息分页取回，在验证器侧拼装",
  },
];

export function Gaps() {
  return (
    <section className="band" id="gaps">
      <div className="wrap">
        <div className="head reveal">
          <div className="no">06 / EDGE</div>
          <div>
            <h2>边界写在这里，而不是藏在报告里</h2>
            <p>
              一个靶场如果只展示全绿，它就没有信息量。下面每一条都是实测确认过的：
              能抓就断言，抓不到就记录为 gap —— 这样能力矩阵才是诚实的。
            </p>
          </div>
        </div>

        <div className="gaps">
          {GAPS.map(item => (
            <div className="gap reveal" key={item.title}>
              <div className="gap-head">
                <span className={`sev ${item.sev}`}>{item.tag}</span>
                <h3>{item.title}</h3>
              </div>
              <div className="why">{item.why}</div>
              <div className="fix">
                <b>兜底</b> · {item.fix}
              </div>
            </div>
          ))}
        </div>

        <div className="note reveal" style={{ marginTop: 22 }}>
          <b>为什么把这些写出来</b>：Agent 会基于文档规划逆向步骤。如果文档假装 Worker 也能抓，
          它会走一条注定失败的路径；如果文档说清楚边界，它会在正确的层级上想办法（CDP 注入、多 target）。
        </div>
      </div>
    </section>
  );
}
