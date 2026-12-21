/**
 * 站点骨架 —— 导航、Hero、以及各内容区
 *
 * 页面结构按「读者的问题顺序」组织，而不是按仓库的目录顺序：
 *   1. 这是什么 / 解决什么问题
 *   2. 它凭什么可信（三层断言）
 *   3. 它有多大（213 亿空间）
 *   4. 它怎么跑起来（在线演示 + 本地验收）
 *   5. 边界在哪里（已知缺口）
 */
import { Layout, Menu, Typography, Space, Button, Tag } from "antd";
import {
  ExperimentOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  GithubOutlined,
  RocketOutlined,
} from "@ant-design/icons";
import { Hero } from "./pages/Hero";
import { Problems } from "./pages/Problems";
import { Assertions } from "./pages/Assertions";
import { SpaceExplorer } from "./pages/SpaceExplorer";
import { Playground } from "./pages/Playground";
import { HowToRun } from "./pages/HowToRun";
import { Gaps } from "./pages/Gaps";

const REPO_URL = "https://github.com/JSREI/websocket-hook-goat";
const HOOK_URL = "https://github.com/JSREI/websocket-hook";

const NAV = [
  { key: "problems", label: "为什么需要", href: "#problems", icon: <ExperimentOutlined /> },
  { key: "assertions", label: "如何保证可信", href: "#assertions", icon: <SafetyCertificateOutlined /> },
  { key: "space", label: "case 空间", href: "#space", icon: <ThunderboltOutlined /> },
  { key: "playground", label: "在线演示", href: "#playground", icon: <RocketOutlined /> },
  { key: "run", label: "本地验收", href: "#run" },
  { key: "gaps", label: "已知边界", href: "#gaps" },
];

export function Site() {
  return (
    <Layout style={{ background: "transparent" }}>
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 20,
          backdropFilter: "blur(14px)",
          background: "rgba(11, 17, 32, 0.72)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <div
          style={{
            maxWidth: 1160,
            margin: "0 auto",
            padding: "10px 24px",
            display: "flex",
            alignItems: "center",
            gap: 16,
          }}
        >
          <Space size={8} align="center" style={{ flex: "0 0 auto" }}>
            <span
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                display: "grid",
                placeItems: "center",
                background: "linear-gradient(135deg, #22d3ee, #f59e0b)",
                color: "#04121d",
                fontWeight: 800,
                fontSize: 14,
              }}
            >
              WS
            </span>
            <Typography.Text strong style={{ whiteSpace: "nowrap" }}>
              WebSocket Hook Goat
            </Typography.Text>
          </Space>
          <nav style={{ flex: 1, minWidth: 0, overflowX: "auto" }}>
            <Menu
              mode="horizontal"
              selectable={false}
              style={{ background: "transparent", borderBottom: "none", minWidth: 560 }}
              items={NAV.map(item => ({
                key: item.key,
                icon: item.icon,
                label: <a href={item.href}>{item.label}</a>,
              }))}
            />
          </nav>
          <Space size={8} style={{ flex: "0 0 auto" }}>
            <Button size="small" icon={<GithubOutlined />} href={REPO_URL} target="_blank" rel="noreferrer">
              仓库
            </Button>
          </Space>
        </div>
      </header>

      <main>
        <Hero />
        <Problems />
        <Assertions />
        <SpaceExplorer />
        <Playground />
        <HowToRun />
        <Gaps />

        <footer style={{ borderTop: "1px solid var(--border)", marginTop: 24 }}>
          <div
            className="section"
            style={{ paddingTop: 36, paddingBottom: 48, display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}
          >
            <Typography.Text type="secondary">
              WebSocket Hook Goat · 与{" "}
              <a href={HOOK_URL} target="_blank" rel="noreferrer">
                websocket-hook
              </a>{" "}
              配套使用
            </Typography.Text>
            <span style={{ flex: 1 }} />
            <Space size={6}>
              <Tag color="cyan">MIT</Tag>
              <Tag>零依赖服务端</Tag>
              <Tag>真实 Chromium 验收</Tag>
            </Space>
          </div>
        </footer>
      </main>
    </Layout>
  );
}
