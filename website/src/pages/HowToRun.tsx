/**
 * 本地验收 —— 回答「必须本地启动吗？」
 *
 * 直接回答：验收必须本地，演示不必。
 * 这一节把「是什么档位、跑多久、产出什么」摊开，让读者能自己复算。
 */
import { Typography, Row, Col, Table, Tag, Alert, Space } from "antd";
import { CheckCircleOutlined } from "@ant-design/icons";

const TIERS = [
  { tier: "smoke", size: "16", time: "约 7 秒", use: "每次改动前的快速自检" },
  { tier: "standard", size: "835", time: "约 3.5 分钟", use: "提 PR 前的完整验收" },
  { tier: "anchors", size: "197", time: "约 1 分钟", use: "覆盖全部维度取值的定点回归" },
  { tier: "mega", size: "568 / 3948", time: "约 2.7 / 19 分钟", use: "确定性配方取样，失败可无限重放" },
  { tier: "mega-full", size: "21,381,341,850", time: "按分片", use: "遍历整个空间的一片，片与片严格不重叠" },
];

const COMMANDS = [
  "npm run generate        # 生成 standard 目录 + 锚点 + manifest",
  "npm test                # 39 条靶场自测（不需要浏览器）",
  "npm run verify:smoke    # 16 条，约 7 秒",
  "npm run verify:standard # 835 条，约 3.5 分钟",
  "npm run verify:anchors  # 197 条（覆盖全部维度取值）",
  "npm run verify:mega:all # 3948 条，可断点续跑",
  "npm run sweep           # 结构扫描 1 亿条，约 9 分钟",
  "npm run coverage        # 跨报告 / 跨分片累加覆盖率",
];

export function HowToRun() {
  return (
    <section className="section" id="run">
      <Typography.Title level={2} className="section-title">
        必须本地启动吗？
      </Typography.Title>
      <Typography.Paragraph className="section-lead">
        分两种用途：<strong>看</strong>不必本地，<strong>验收</strong>必须本地。
        在线演示证明了「case 语义」是可理解、可交互的；但三层断言需要
        真实 Chromium、真实 TCP、真实分片帧，这些只在本地复现。
      </Typography.Paragraph>

      <Row gutter={[18, 18]}>
        <Col xs={24} lg={10}>
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            message="为什么验收离不开本地"
            description={
              <Space direction="vertical" size={6} style={{ marginTop: 6 }}>
                <span>· 需要真实浏览器以 document-start 时序注入 hook</span>
                <span>· 需要真实 TCP 才能制造强断（1006）与握手拒绝</span>
                <span>· 需要自写帧编码器才能精确控制分片数量与时序</span>
                <span>· 需要服务端事件流作为「事实层」与 hook 对账</span>
              </Space>
            }
            style={{ marginBottom: 18 }}
          />
          <Alert
            type="info"
            showIcon
            message="为什么演示可以放到 Pages"
            description="演示只需要「剧本 + 浏览器通道」。把 TCP 换成 BroadcastChannel 后，页面代码的写法与真实站点一致，足够说明 case 在考什么。"
          />
        </Col>
        <Col xs={24} lg={14}>
          <div className="card">
            <Typography.Text strong>一条命令就能看到结果</Typography.Text>
            <pre
              style={{
                marginTop: 12,
                marginBottom: 0,
                fontSize: 13,
                lineHeight: 1.9,
                overflowX: "auto",
                background: "#070d19",
                border: "1px solid var(--border)",
                borderRadius: 10,
                padding: 14,
              }}
            >
              {COMMANDS.join("\n")}
            </pre>
          </div>
        </Col>
      </Row>

      <div className="card" style={{ marginTop: 18 }}>
        <Typography.Text strong>档位与成本</Typography.Text>
        <Table
          size="small"
          pagination={false}
          style={{ marginTop: 10 }}
          dataSource={TIERS}
          rowKey="tier"
          columns={[
            { title: "档位", dataIndex: "tier", width: 120, render: (t: string) => <Tag color="cyan">{t}</Tag> },
            { title: "规模", dataIndex: "size", width: 160 },
            { title: "耗时", dataIndex: "time", width: 140 },
            { title: "用途", dataIndex: "use" },
          ]}
        />
        <div className="muted" style={{ fontSize: 13, marginTop: 12 }}>
          实测吞吐约 251 ms/条（8 路并发）。跑完整个空间约 149 万机器小时——
          这不是放弃的理由，正是 <code>anchors</code> 定点回归与 <code>shard-run.sh</code>
          分片累加存在的理由。
        </div>
      </div>
    </section>
  );
}
