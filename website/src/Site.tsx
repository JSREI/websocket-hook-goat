/**
 * 站点骨架
 *
 * 版式规则（见 styles.css）：
 *   - 每个章节一个编号 + 细规则线，形成编辑式节奏，不用盒子堆砌
 *   - 顶栏只放导航与仓库入口，不抢焦点
 *   - 滚动入场用 IntersectionObserver，接近系统动效偏好
 */
import { useEffect } from "react";
import { Hero } from "./pages/Hero";
import { Problems } from "./pages/Problems";
import { Assertions } from "./pages/Assertions";
import { SpaceExplorer } from "./pages/SpaceExplorer";
import { Playground } from "./pages/Playground";
import { HowToRun } from "./pages/HowToRun";
import { Gaps } from "./pages/Gaps";

const REPO = "https://github.com/JSREI/websocket-hook-goat";
const HOOK = "https://github.com/JSREI/websocket-hook";

const NAV = [
  ["#problems", "为什么需要"],
  ["#assertions", "如何可信"],
  ["#space", "case 空间"],
  ["#playground", "在线演示"],
  ["#run", "本地验收"],
  ["#gaps", "已知边界"],
] as const;

function useReveal() {
  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(".reveal"));
    if (nodes.length === 0) {
      return;
    }
    // 首屏内容不该等观察器：直接标记进入
    const io = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            io.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.06 },
    );
    for (const node of nodes) {
      io.observe(node);
    }
    return () => io.disconnect();
  }, []);
}

export function Site() {
  useReveal();

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#top">
            <span className="brand-mark">WS</span>
            <span className="brand-name">WebSocket Hook Goat</span>
          </a>
          <nav className="topnav">
            {NAV.map(([href, label]) => (
              <a key={href} href={href}>
                {label}
              </a>
            ))}
          </nav>
          <div className="topbar-right">
            <a className="gh-link" href={REPO} target="_blank" rel="noreferrer">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A7.995 7.995 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
              </svg>
              仓库
            </a>
          </div>
        </div>
      </header>

      <main id="top">
        <Hero />
        <Problems />
        <Assertions />
        <SpaceExplorer />
        <Playground />
        <HowToRun />
        <Gaps />
      </main>

      <footer className="foot">
        <div className="wrap foot-inner">
          <span>WebSocket Hook Goat</span>
          <span className="dim">·</span>
          <span>
            与{" "}
            <a href={HOOK} target="_blank" rel="noreferrer">
              websocket-hook
            </a>{" "}
            配套使用
          </span>
          <span style={{ flex: 1 }} />
          <span className="mono dim">MIT · 零依赖服务端 · 真实 Chromium 验收</span>
        </div>
      </footer>
    </>
  );
}
