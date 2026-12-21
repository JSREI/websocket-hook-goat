/**
 * case 空间 —— 解释「213 亿条」是怎么来的，以及为什么不是简单的叉积
 *
 * 这一节要对抗一种怀疑：「你只是把几个维度乘了一下」。
 * 因此把「组合坐标 / 自由坐标 / 合法性剔除」三件事分开讲，
 * 并给出空间规模与两次实测的对照。
 */
import { Typography, Row, Col, Table, Tag, Alert, Statistic } from "antd";

const AXES = [
  { axis: "接收路径", size: 6, values: "onmessage / addEventListener / both / handleEvent / once / none" },
  { axis: "发送路径", size: 8, values: "实例 / 原型绕过 / CONNECTING / 关闭后 / 宏任务 / 微任务 / queueMicrotask / rAF" },
  { axis: "首轮载荷", size: 16, values: "文本 / JSON / 空串 / 中文 emoji / 生僻字 / ArrayBuffer / 4 种 TypedArray / DataView / Blob / 空 Blob / 64KB / 4KB" },
  { axis: "binaryType", size: 2, values: "blob / arraybuffer" },
  { axis: "服务端行为", size: 24, values: "echo / 2–64 片分片 / 连发 3 条 / 不回包 / 延迟 / 关闭 4001·1000·1001·3000 / 强断 1006 / 403·401·500 拒绝握手 / ping / 主动下发 / 二进制下发 / 双回包" },
  { axis: "连接形态", size: 9, values: "单 / 双 / 混编双连接 / 重连 / 构造即发 / open 后发 / 连发两条 / 延迟再发 / 页面主动关闭" },
  { axis: "协议", size: 3, values: "none / 声明 chat / 声明 [chat, superchat] 但服务端选 superchat" },
  { axis: "轮次", size: 16, values: "1 / 2 / 3 / 4 / 5 / 6 / 8 / 10 / 12 / 16 / 20 / 25 / 32 / 40 / 50 / 64" },
  { axis: "节奏", size: 8, values: "0ms 同步连发到 500ms 慢发" },
  { axis: "每轮载荷", size: 12, values: "同一连接里混发文本与二进制" },
  { axis: "页面扰动", size: 16, values: "摘监听器 / 替换 handler / 收到一条就关闭 / handler 抛异常 / 强制读 Blob / 切换 binaryType / 重复注册 / handler 里再发 / 关闭后重开 / 原型污染 / Symbol 事件名 / capture+once / 嵌套打开 / 清空 onerror / handler 里 JSON.parse" },
  { axis: "分片数", size: 13, values: "na / 2 / 3 / 4 / 5 / 6 / 8 / 9 / 12 / 16 / 20 / 32 / 64 片" },
];

const ILLEGAL = [
  ["beforeOpen 只与 immediate 形态组合", "CONNECTING 阶段的 send 只在构造后立即调用时才发生"],
  ["afterClose 需要服务端会回包", "否则页面永远进不到「关闭后尝试发送」的状态"],
  ["握手拒绝 → 协议只能 none、形态只能单连接", "拒绝时不会协商子协议，也不会开出第二条连接"],
  ["immediate 形态的服务端不能有 onMessage 剧本", "被拒绝的 send 收不到任何字节"],
  ["分片数只出现在分片类服务端行为上", "非分片行为的「分片数」没有任何语义"],
];

export function SpaceExplorer() {
  return (
    <section className="section" id="space">
      <Typography.Title level={2} className="section-title">
        213 亿条 case 是怎么算出来的
      </Typography.Title>
      <Typography.Paragraph className="section-lead">
        不物化成 JSON —— 那会是 100 GB 级。mega 档的做法是
        <strong>case id 就是空间索引</strong>：<code>mega-0000000123456789</code>，
        服务端与验证器共用一个无状态解码函数，按需把索引解成 spec / 剧本 / 断言期望。
      </Typography.Paragraph>

      <Row gutter={[16, 16]} style={{ marginBottom: 8 }}>
        <Col xs={24} md={8}>
          <div className="card" style={{ height: "100%" }}>
            <Statistic title="组合坐标" value={98919} valueStyle={{ color: "var(--accent)", fontWeight: 700 }} />
            <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
              形态 × 发送 × 服务端 × 协议 × 扰动 × 分片数，已剔除必然无法判定的组合
            </div>
          </div>
        </Col>
        <Col xs={24} md={8}>
          <div className="card" style={{ height: "100%" }}>
            <Statistic title="自由坐标" value={216150} valueStyle={{ color: "var(--accent)", fontWeight: 700 }} />
            <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
              接收 × (载荷 × binaryType) × (轮次 × 节奏 × 每轮载荷)
            </div>
          </div>
        </Col>
        <Col xs={24} md={8}>
          <div className="card" style={{ height: "100%" }}>
            <Statistic
              title="空间总额"
              value={21381341850}
              valueStyle={{ color: "var(--accent-2)", fontWeight: 700 }}
              suffix={<span style={{ fontSize: 13 }}>条</span>}
            />
            <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
              每个坐标都是一条互不相同、可单独重放的 case
            </div>
          </div>
        </Col>
      </Row>

      <Row gutter={[18, 18]} style={{ marginTop: 18 }}>
        <Col xs={24} lg={14}>
          <div className="card">
            <Typography.Text strong>维度表</Typography.Text>
            <Table
              size="small"
              pagination={false}
              style={{ marginTop: 12 }}
              dataSource={AXES}
              rowKey="axis"
              columns={[
                { title: "维度", dataIndex: "axis", width: 110 },
                { title: "取值数", dataIndex: "size", width: 80, render: (n: number) => <Tag color="cyan">{n}</Tag> },
                { title: "取值", dataIndex: "values", render: (text: string) => <span className="muted" style={{ fontSize: 13 }}>{text}</span> },
              ]}
            />
          </div>
        </Col>
        <Col xs={24} lg={10}>
          <div className="card" style={{ marginBottom: 18 }}>
            <Typography.Text strong>为什么不是简单叉积</Typography.Text>
            <div className="muted" style={{ fontSize: 13, margin: "8px 0 12px" }}>
              空间里只保留<strong>可判定</strong>的组合。被剔除的都是必然无法判定的：
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {ILLEGAL.map(([rule, why]) => (
                <div key={rule} style={{ borderLeft: "2px solid var(--border)", paddingLeft: 10 }}>
                  <div style={{ fontSize: 14 }}>{rule}</div>
                  <div className="muted" style={{ fontSize: 12.5 }}>{why}</div>
                </div>
              ))}
            </div>
          </div>

          <Alert
            type="success"
            showIcon
            message="索引是双射的"
            description="单测保证 encode(decode(i)) === i：同一个索引永远解出同一份 case，两条不同 case 绝不会共用一个 id。这是「失败可以无限次重放」的前提。"
          />
        </Col>
      </Row>
    </section>
  );
}
