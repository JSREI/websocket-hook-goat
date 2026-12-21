/**
 * 已知边界 —— 把「抓不到」的场景显式记录下来
 *
 * 靶场的可信度来自这个原则：不把抓不到的场景做成假通过。
 * 这一节同时区分「hook 的缺口」和「宿主环境的限制」。
 */
import { Typography, Row, Col, Tag, Alert } from "antd";

const GAPS = [
  {
    tag: "hook 缺口",
    color: "volcano",
    title: "Worker 内的 WebSocket",
    why: "hook 装在主 realm 的构造器上；Worker 有独立全局",
    fix: "在 Worker 脚本里单独注入，或 CDP 对每个 worker target 单独注入",
  },
  {
    tag: "hook 缺口",
    color: "volcano",
    title: "iframe（跨 realm）内的 WebSocket",
    why: "同源 iframe 仍是独立 realm，主线程 hook 看不到",
    fix: "CDP 侧对 iframe 的 execution context 单独注入",
  },
  {
    tag: "hook 缺口",
    color: "volcano",
    title: "hook 注入前已存在的连接",
    why: "构造已经发生，没有实例可拦",
    fix: "要求页面加载前注入（油猴 document-start 本身满足），或提供 attachSocket API",
  },
  {
    tag: "API 限制",
    color: "gold",
    title: "页面从不读取的 WebSocketStream",
    why: "readable 是拉式流；页面不读，代理的 transform 不会被调用",
    fix: "无。文档中必须写清「流式抓包只在页面读取时才有 receive」",
  },
  {
    tag: "环境约束",
    color: "blue",
    title: "Chrome 147+ 的 Local Network Access",
    why: "页面访问 localhost 需要显式授权，未授权时导航与 WebSocket 静默挂起",
    fix: "靶场优先使用已知可用的 Chromium 136；CHROME_PATH 可强制指定",
  },
  {
    tag: "验收设施",
    color: "purple",
    title: "CDP 单次求值返回上限",
    why: "长轮次 + 64KB 二进制时快照可达 2.6MB，超过上限且不抛异常",
    fix: "已修复：超过 512KB 时按消息分页取回，在验证器侧拼装",
  },
];

export function Gaps() {
  return (
    <section className="section" id="gaps">
      <Typography.Title level={2} className="section-title">
        边界写在这里，而不是藏在报告里
      </Typography.Title>
      <Typography.Paragraph className="section-lead">
        一个靶场如果只展示全绿，它就没有信息量。下面每一条都是实测确认过的：
        能抓就断言，抓不到就记录为 gap —— 这样能力矩阵才是诚实的。
      </Typography.Paragraph>

      <Row gutter={[16, 16]}>
        {GAPS.map(item => (
          <Col xs={24} lg={12} key={item.title}>
            <div className="card" style={{ height: "100%" }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 8 }}>
                <Tag color={item.color}>{item.tag}</Tag>
                <Typography.Text strong>{item.title}</Typography.Text>
              </div>
              <div className="muted" style={{ fontSize: 14, marginBottom: 8 }}>{item.why}</div>
              <div style={{ fontSize: 13, borderTop: "1px dashed var(--border)", paddingTop: 8 }}>
                <span style={{ color: "var(--accent)" }}>兜底：</span>
                <span className="muted">{item.fix}</span>
              </div>
            </div>
          </Col>
        ))}
      </Row>

      <Alert
        style={{ marginTop: 20 }}
        type="info"
        showIcon
        message="为什么把这些写出来"
        description="Agent 会基于你的文档规划逆向步骤。如果文档假装 Worker 也能抓，它会走一条注定失败的路径；如果文档说清楚边界，它会在正确的层级上想办法（CDP 注入、多 target）。"
      />
    </section>
  );
}
