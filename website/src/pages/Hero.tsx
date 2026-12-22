/**
 * Hero —— 一句话说清「这是什么」，并把可复算的数字放在首屏
 *
 * 视觉锚点是右侧的分帧示意图：三帧组成一条消息，正是这个靶场要证明
 * 「hook 必须重组为一条」的核心难点。它比任何装饰都更能说明产品在做什么。
 */
import { useEffect, useState } from "react";

/**
 * 首屏数字
 *
 * 注意：`21,381,341,850` 这类长数字在窄列里会挤压相邻项，
 * 所以这里同时给出短写（21.4B）与完整值，由 CSS 决定显示哪一个。
 */
const STATS = [
    { v: "21.4B", k: "可复现 case 空间", accent: true },
    { v: "100M", k: "结构扫描 · 0 失败" },
    { v: "4,996", k: "运行时验收 · 0 失败" },
    { v: "48/48", k: "接收×发送交叉格" },
];

const LINES = [
    "> 一条 64KB 消息，服务端拆成 3 个帧下发",
    "  [fin=0 opcode=1] 21.3KB",
    "  [fin=0 opcode=0] 21.3KB",
    "  [fin=1 opcode=0] 21.4KB",
    "",
    "  原生页面看到：1 条 message",
    "  朴素 hook 记成：3 条 —— 下游解析全错",
    "",
    "> 靶场断言：分片消息被重组为一条 ← 这才是要考的",
];

function useTyped() {
    const [count, setCount] = useState(0);
    useEffect(() => {
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
            setCount(LINES.length);
            return;
        }
        const timers: number[] = [];
        LINES.forEach((_, index) => {
            timers.push(window.setTimeout(() => setCount(index + 1), 220 * index + 380));
        });
        return () => timers.forEach(t => window.clearTimeout(t));
    }, []);
    return count;
}

export function Hero() {
    const shown = useTyped();

    return (
        <section className="hero">
            <div className="wrap hero-grid">
                <div>
                    <span className="eyebrow">WebSocket · 逆向能力靶场</span>
                    <h1>
                        给 hook<span className="grad">出考卷</span>
                        <br />
                        而不是教它用工具
                    </h1>
                    <p className="lede">
                        真实浏览器、真实服务端、三层独立断言。它不告诉 Agent「该怎么抓」，
                        而是用可复算的 case 证明：<b>抓到了该抓的、没伪造不该有的、没把页面搞坏</b>。
                    </p>

                    <div className="question">
                        我们凭什么相信 hook <b>抓到了该抓的</b>、<b>没伪造不该有的</b>，并且
                        <b>没有把页面本身搞坏</b>？
                    </div>

                    <div className="cta">
                        <a className="btn btn-primary" href="#playground">
                            在线跑一条 case
                            <span aria-hidden="true">→</span>
                        </a>
                        <a className="btn btn-ghost" href="#run">
                            本地验收命令
                        </a>
                    </div>

                    <div className="stat-strip">
                        {STATS.map(item => (
                            <div key={item.k}>
                                <div className={`stat-num ${item.accent ? "accent" : ""}`}>{item.v}</div>
                                <div className="stat-label">{item.k}</div>
                            </div>
                        ))}
                    </div>
                    <div className="dim mono" style={{ fontSize: 11.5, marginTop: 10 }}>
                        精确值：21,381,341,850 条 case · 100,000,000 条结构扫描 · 4,996 条运行时验收
                    </div>
                </div>

                <div>
                    <div className="term reveal">
                        <div className="term-bar">
                            <span className="term-dot" style={{ background: "#ff5f57" }} />
                            <span className="term-dot" style={{ background: "#febc2e" }} />
                            <span className="term-dot" style={{ background: "#28c840" }} />
                            <span className="term-title">frame-lab · 分片为什么难</span>
                        </div>
                        <div className="term-body" style={{ minHeight: 248 }}>
                            {LINES.slice(0, shown).map((line, index) => (
                                <div
                                    key={index}
                                    className={
                                        line.startsWith(">")
                                            ? "c-prompt"
                                            : line.includes("一条") || line.includes("1 条")
                                              ? "c-ok"
                                              : line.includes("全错")
                                                ? "c-key"
                                                : "c-dim"
                                    }
                                >
                                    {line || " "}
                                </div>
                            ))}
                            {shown < LINES.length ? <span className="cursor" /> : <span className="c-ok">✓</span>}
                        </div>
                    </div>

                    <div className="frames reveal">
                        <div className="frames-cap">
                            <span>message = 3 frames</span>
                            <span>RFC 6455 §5</span>
                        </div>
                        <div className="frame-row">
                            <span className="frame-tag">frame #1</span>
                            <div className="frame-cells">
                                <span className="frame-cell fin">fin=0 · text</span>
                                <span className="frame-cell cont">payload 21.3KB</span>
                            </div>
                        </div>
                        <div className="frame-row">
                            <span className="frame-tag">frame #2</span>
                            <div className="frame-cells">
                                <span className="frame-cell fin">fin=0 · cont</span>
                                <span className="frame-cell cont">payload 21.3KB</span>
                            </div>
                        </div>
                        <div className="frame-row">
                            <span className="frame-tag">frame #3</span>
                            <div className="frame-cells">
                                <span className="frame-cell fin">fin=1 · cont</span>
                                <span className="frame-cell cont">payload 21.4KB</span>
                            </div>
                        </div>
                        <div className="frames-note">
                            浏览器把三帧重组为 <b>1 条 message</b>；
                            靶场用自写帧编码器精确制造这种序列，断言只接受「一条」。
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
}
