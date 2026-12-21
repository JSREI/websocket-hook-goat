/**
 * Vite 配置
 *
 * `base` 必须与 GitHub Pages 的仓库路径一致（/websocket-hook-goat/），
 * 否则静态资源会 404。本地开发时 Vite 会自动忽略 base 前缀，
 * 所以同一份配置既能在 Pages 上跑，也能在本地跑。
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "/websocket-hook-goat/",
  build: {
    outDir: "dist",
    sourcemap: false,
    // antd 走单包会有 ~1MB 的 chunk；这里把重依赖拆开，
    // 首屏只需要 React 与 antd 的公共部分，后续页面按需加载。
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom"],
          antd: ["antd", "@ant-design/icons"],
        },
      },
    },
  },
});
