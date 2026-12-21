/**
 * Hero —— 一句话说清「这是什么、解决什么问题」
 *
 * 这里刻意给出三个可复算的数字（空间规模、结构扫描、运行时通过率），
 * 因为读者对「能力靶场」的第一反应通常是「你凭什么说它可信」。
 */
import { Button, Space, Typography, Statistic, Row, Col, Tag } from "antd";
import { GithubOutlined, PlayCircleOutlined, BookOutlined } from "@ant-design/icons";

const REPO_URL = "https://github.com/JSREI/websocket-hook-goat";

export function Hero() {
  return (
    <section className="section" style={{ paddingTop: 84, paddingBottom: 48 }}>
      <Space direction="vertical" size={18} style={{ width: "100%" }}>
        <div className="tag-row">
          <span className="pill">面向 Agent</span>
          <span className="pill">WebSocket 逆向</span>
          <span className="pill">可机器验收</span>
        </div>

        <Typography.Title
          level={1}
          style={{ margin: 0, fontSize: "clamp(34px, 5vw, 56px)", lineHeight: 1.15, letterSpacing: "-0.03em" }}
        >
          WebSocket Hook Goat
          <span style={{ color: "var(--accent)" }}> 🎯</span>
        </Typography.Title>

        <Typography.Paragraph style={{ fontSize: 19, maxWidth: 780, margin: 0, color: "var(--text-dim)" }}>
          一个<strong style={{ color: "var(--text)" }}>给工具出考卷</strong>的靶场：不教你
          怎么用 hook，而是用真实浏览器、真实服务端和三层独立断言，
          回答那个最要命的问题——
        </Typography.Paragraph>

        <div
          className="card"
          style={{
            maxWidth: 820,
            borderLeft: "3px solid var(--accent)",
            fontSize: 17,
            lineHeight: 1.8,
          }}
        >
          我们凭什么相信 hook <strong>抓到了该抓的</strong>、<strong>没伪造不该有的</strong>，
          并且<strong>没有把页面本身搞坏</strong>？
        </div>

        <Space size={12} wrap>
          <Button type="primary" size="large" icon={<PlayCircleOutlined />} href="#playground">
            先看在线演示
          </Button>
          <Button size="large" icon={<GithubOutlined />} href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub 仓库
          </Button>
          <Button size="large" icon={<BookOutlined />} href="#run" type="link">
            本地跑完整验收
          </Button>
        </Space>

        <Row gutter={[16, 16]} style={{ marginTop: 18 }}>
          {[
            { title: "可复现 case 空间", value: 21381341850, suffix: "条", color: "var(--accent)" },
            { title: "结构扫描（1 亿条）", value: 100000000, suffix: "0 失败", color: "var(--ok)" },
            { title: "运行时验收", value: 4996, suffix: "0 失败", color: "var(--ok)" },
            { title: "维度交叉覆盖", value: 48, suffix: "/48 格", color: "var(--accent-2)" },
          ].map(item => (
            <Col xs={24} sm={12} lg={6} key={item.title}>
              <div className="card" style={{ padding: 18, height: "100%" }}>
                <Statistic
                  title={<span className="muted" style={{ fontSize: 13 }}>{item.title}</span>}
                  value={item.value}
                  valueStyle={{ color: item.color, fontWeight: 700, fontSize: 26 }}
                  suffix={<span style={{ fontSize: 13, color: "var(--text-dim)" }}>{item.suffix}</span>}
                />
              </div>
            </Col>
          ))}
        </Row>

        <div className="tag-row" style={{ marginTop: 4 }}>
          <Tag color="cyan">真实 Chromium + document-start 注入</Tag>
          <Tag color="gold">零依赖 WebSocket 服务端</Tag>
          <Tag color="green">分片 / 强断 / 握手拒绝 / 自定义关闭码</Tag>
        </div>
      </Space>
    </section>
  );
}
