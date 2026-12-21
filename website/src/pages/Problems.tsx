/**
 * 「为什么需要一个独立靶场」—— 把痛点写成对 hook 的四个灵魂拷问
 *
 * 每个问题都配「真实站点长什么样」和「朴素做法会漏在哪里」，
 * 让读者先认同问题存在，再接受后面的验收机制。
 */
import { Card, Row, Col, Typography, Space } from "antd";
import {
  DisconnectOutlined,
  PartitionOutlined,
  ClockCircleOutlined,
  EyeInvisibleOutlined,
} from "@ant-design/icons";

const PROBLEMS = [
  {
    icon: <PartitionOutlined />,
    title: "分片帧被记成多条",
    site: "服务端把一条 64KB 消息拆成 3 个帧下发",
    naive: "按帧计数 → 一条消息变成 3 条，下游解析全错",
    proof: "靶场用自写帧编码器真的拆帧，断言要求「重组为一条」",
  },
  {
    icon: <DisconnectOutlined />,
    title: "强断（1006）没有 close 帧",
    site: "服务端直接销毁 TCP，浏览器只报 error + close",
    naive: "只监听 close 帧 → 记录里没有这次异常断开",
    proof: "服务端 socket.destroy()，断言核对 hook 与页面的 1006 语义",
  },
  {
    icon: <ClockCircleOutlined />,
    title: "关闭之后还「发」了消息",
    site: "页面在 CLOSED 状态调用 send，浏览器静默丢弃",
    naive: "包装 send 就无条件录制 → 伪造出从未发出的流量",
    proof: "断言要求「被拒绝的 send 一条都不能被录成正常消息」",
  },
  {
    icon: <EyeInvisibleOutlined />,
    title: "页面不读消息就抓不到",
    site: "有的页面根本没有 onmessage，只做心跳",
    naive: "靠页面 handler 触发录制 → 没有任何录制",
    proof: "receive=none 的 case 要求「页面不注册 handler 也要录制」",
  },
];

export function Problems() {
  return (
    <section className="section" id="problems">
      <Typography.Title level={2} className="section-title">
        hook 到底难在哪
      </Typography.Title>
      <Typography.Paragraph className="section-lead">
        这些问题在真实站点里每天都在发生。它们不是「hook 写得不够全」，
        而是<strong>需要被专门制造出来</strong>才能验证——这就是靶场存在的理由。
      </Typography.Paragraph>

      <Row gutter={[18, 18]}>
        {PROBLEMS.map(item => (
          <Col xs={24} lg={12} key={item.title}>
            <Card
              className="card"
              bordered={false}
              style={{ height: "100%" }}
              title={
                <span style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 17 }}>
                  <span style={{ color: "var(--accent)", fontSize: 20 }}>{item.icon}</span>
                  {item.title}
                </span>
              }
            >
              <Space direction="vertical" size={10} style={{ width: "100%" }}>
                <div>
                  <span className="pill">真实站点</span>
                  <div className="muted" style={{ marginTop: 4 }}>{item.site}</div>
                </div>
                <div>
                  <span className="pill" style={{ borderColor: "rgba(248,113,113,.4)", color: "var(--bad)" }}>
                    朴素做法
                  </span>
                  <div className="muted" style={{ marginTop: 4 }}>{item.naive}</div>
                </div>
                <div>
                  <span className="pill" style={{ borderColor: "rgba(52,211,153,.4)", color: "var(--ok)" }}>
                    靶场怎么验
                  </span>
                  <div style={{ marginTop: 4 }}>{item.proof}</div>
                </div>
              </Space>
            </Card>
          </Col>
        ))}
      </Row>
    </section>
  );
}

