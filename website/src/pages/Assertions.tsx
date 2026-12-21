/**
 * 三层断言 —— 站点的核心说服部分
 *
 * 这一节回答「凭什么信」：不是比 hook 自己和自己，而是三方对齐。
 * 用一张三列对照表 + 一条 case 的走查，把「眼睛」讲清楚。
 */
import { Typography, Row, Col, Timeline, Alert } from "antd";
import { CloudServerOutlined, FundOutlined, ApiOutlined } from "@ant-design/icons";

const EYES = [
  {
    icon: <CloudServerOutlined />,
    title: "服务端事件流",
    who: "服务端实际收发了什么",
    why: "独立于 hook 与页面。它是「事实」这一层，不经过任何被测代码。",
    how: "连接、消息、关闭、强断都记成事件，验证器按 ?case=<id> 逐条拉取。",
  },
  {
    icon: <FundOutlined />,
    title: "页面探针",
    who: "页面自己的监听器看到了什么",
    why: "只用标准 addEventListener，完全绕开 hook。它证明页面没被搞坏。",
    how: "GOAT.state 记录每个 socket 的 open / message / close 计数与最后一条内容。",
  },
  {
    icon: <ApiOutlined />,
    title: "$ws 快照",
    who: "hook 声称自己看到了什么",
    why: "这是被测对象。它必须和前两层对得上，而不是自说自话。",
    how: "__wsSnapshot 返回连接与消息；大快照按消息分页取回，避免 CDP 传输上限。",
  },
];

export function Assertions() {
  return (
    <section className="section" id="assertions">
      <Typography.Title level={2} className="section-title">
        三层独立的眼睛
      </Typography.Title>
      <Typography.Paragraph className="section-lead">
        只对齐其中两层都会自欺：只对 hook 与页面，页面可能压根没收到，两边都是 0 也算「一致」；
        只对 hook 与服务端，handler 被 hook 搞坏了、条数却对得上。
        三方同时对齐，才能同时验证「抓到了」与「没破坏页面」。
      </Typography.Paragraph>

      <Row gutter={[18, 18]}>
        {EYES.map((eye, index) => (
          <Col xs={24} lg={8} key={eye.title}>
            <div className="card" style={{ height: "100%" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                <span
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    display: "grid",
                    placeItems: "center",
                    background: "rgba(34,211,238,.14)",
                    color: "var(--accent)",
                  }}
                >
                  {eye.icon}
                </span>
                <Typography.Text strong>{index + 1}. {eye.title}</Typography.Text>
              </div>
              <div style={{ color: "var(--text)", marginBottom: 6 }}>{eye.who}</div>
              <div className="muted" style={{ fontSize: 14, marginBottom: 8 }}>{eye.why}</div>
              <div className="muted" style={{ fontSize: 13, borderTop: "1px dashed var(--border)", paddingTop: 8 }}>
                {eye.how}
              </div>
            </div>
          </Col>
        ))}
      </Row>

      <Row gutter={[18, 18]} style={{ marginTop: 24 }}>
        <Col xs={24} lg={14}>
          <div className="card">
            <Typography.Text strong>一条 case 的完整走查</Typography.Text>
            <Timeline
              style={{ marginTop: 16, marginBottom: 0 }}
              items={[
                {
                  color: "var(--accent)",
                  children: (
                    <span>
                      验证器 <code>Page.addScriptToEvaluateOnNewDocument</code> 注入 hook ——
                      这是唯一能保证「hook 早于页面脚本」的时序。
                    </span>
                  ),
                },
                {
                  color: "var(--accent)",
                  children: (
                    <span>
                      页面脚本按 spec 打开连接、发送、注册接收路径；服务端按剧本执行
                      （echo / 分片 / 连发 / 延迟 / 关闭 / 强断）。
                    </span>
                  ),
                },
                {
                  color: "var(--accent)",
                  children: (
                    <span>
                      等页面标记完成 → 取 <code>$ws</code> 快照、页面探针、服务端事件流。
                    </span>
                  ),
                },
                {
                  color: "var(--ok)",
                  children: (
                    <span>
                      断言逐项对齐：条数、内容字节、closeCode、子协议、去重、非法 send 不伪造。
                    </span>
                  ),
                },
                {
                  color: "var(--ok)",
                  children: <span>失败时报告带「期望 / 实际」与完整维度签名，可直接按 id 重放。</span>,
                },
              ]}
            />
          </div>
        </Col>
        <Col xs={24} lg={10}>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Typography.Text strong>典型断言（都只看公开契约）</Typography.Text>
            {[
              "hook 记录的 send 与服务端实收条数一致",
              "分片消息被重组为一条",
              "页面读到的数据内容与服务端一致",
              "onmessage 与 addEventListener 同用不重复录制",
              "被浏览器拒绝的 send 不被录成正常消息",
              "子协议协商为 superchat（声明与协商不同时以服务端为准）",
            ].map(text => (
              <div key={text} style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <span style={{ color: "var(--ok)", lineHeight: "24px" }}>✓</span>
                <span className="muted" style={{ fontSize: 14 }}>{text}</span>
              </div>
            ))}
            <Alert
              type="info"
              showIcon
              style={{ marginTop: 4 }}
              message="拆连场景允许「已发出未送达」"
              description="服务端回包后立即关闭/强断时，页面发出的字节可能随 TCP 一起消失。断言只要求 hook 不多造、也不比页面少到不可能，而不是机械地要求相等。"
            />
          </div>
        </Col>
      </Row>
    </section>
  );
}
