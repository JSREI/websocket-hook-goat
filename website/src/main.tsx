import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider, theme } from "antd";
import zhCN from "antd/locale/zh_CN";
import "./styles.css";
import { Site } from "./Site";

/**
 * antd 必须走暗色算法
 *
 * 之前只改了 colorPrimary，组件库内部的底色/边框仍是亮色算法产出的，
 * 叠在暗背景上就是一片发白。这里显式用 darkAlgorithm，并把
 * 容器色、边框色、文字色与站点的 CSS token 对齐，避免两套颜色打架。
 */
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorPrimary: "#2dd4bf",
          colorBgBase: "#0b0e14",
          colorBgContainer: "#10141c",
          colorBgElevated: "#141923",
          colorBorder: "rgba(255,255,255,0.10)",
          colorBorderSecondary: "rgba(255,255,255,0.06)",
          colorText: "#e8edf5",
          colorTextSecondary: "#b6c0d0",
          colorTextTertiary: "#7d8798",
          borderRadius: 10,
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
          fontSize: 14,
        },
        components: {
          Select: { optionSelectedBg: "rgba(45,212,191,0.14)" },
          Segmented: {
            itemSelectedBg: "rgba(45,212,191,0.16)",
            itemSelectedColor: "#2dd4bf",
            trackBg: "rgba(255,255,255,0.04)",
          },
          Input: { colorBgContainer: "#0b0e14" },
        },
      }}
    >
      <Site />
    </ConfigProvider>
  </React.StrictMode>,
);
