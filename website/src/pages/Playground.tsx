/**
 * 在线演示 —— 在没有服务端的 GitHub Pages 上跑一条真实 case
 *
 * 关键取舍：
 * 靶场原本是「本地 node 服务端 + 真实 Chromium」。Pages 上没有 node 进程，
 * 所以这里把**服务端剧本搬进页面**，用一个「替身 WebSocket」承载它。
 *
 * 替身 WebSocket 实现的是**原生 WebSocket 的语义**（readyState / send /
 * close / addEventListener / onmessage / binaryType），只是数据来自剧本
 * 而不是网络。这样「页面代码怎么写」与真实站点一致 —— 这正是靶场要考的东西。
 *
 * 必须诚实标注的差异（页面上也写了）：
 *   没有真实 TCP；强断是「不写 close 帧直接断开」；没有握手阶段 HTTP。
 * 因此本节定位是交互演示，验收结论仍以本地 `npm run verify:*` 为准。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Select,
  Space,
  Typography,
  Button,
  Input,
  Tag,
  Alert,
  Segmented,
  Descriptions,
  Divider,
} from "antd";
import { PlayCircleOutlined, ReloadOutlined, SendOutlined, ClearOutlined } from "@ant-design/icons";
import data from "../data/anchors.json";
import type { GoatAction, GoatScript } from "../types";

interface DemoCase {
  label: string;
  id: string;
  index: number;
  title: string;
  summary: string;
  spec: {
    shape: string;
    server: string;
    receive: string;
    payload: string;
    binaryType: string;
    volume: number;
    pace: number;
  };
  script: GoatScript;
  scripts: Record<string, GoatScript> | null;
}

const CASES = data.cases as unknown as DemoCase[];

type ReceiveMode = "onmessage" | "addEventListener" | "both" | "none";
type PayloadMode = "text" | "json" | "binary";

interface ServerLogEntry {
  at: number;
  kind: string;
  detail: string;
}

export function Playground() {
  const [caseIndex, setCaseIndex] = useState(0);
  const [receive, setReceive] = useState<ReceiveMode>("addEventListener");
  const [payloadMode, setPayloadMode] = useState<PayloadMode>("text");
  const [text, setText] = useState("hello-goat");
  const [serverLogs, setServerLogs] = useState<ServerLogEntry[]>([]);
  const [pageLogs, setPageLogs] = useState<string[]>([]);
  const [received, setReceived] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [closeInfo, setCloseInfo] = useState("");

  const socketRef = useRef<FakeWebSocket | null>(null);
  const timersRef = useRef<number[]>([]);
  const current = CASES[caseIndex];

  const logServer = useCallback((kind: string, detail: string) => {
    setServerLogs(prev => [...prev.slice(-199), { at: Date.now(), kind, detail }]);
  }, []);
  const logPage = useCallback((line: string) => {
    setPageLogs(prev => [...prev.slice(-199), line]);
  }, []);

  const teardown = useCallback(() => {
    for (const timer of timersRef.current) {
      window.clearTimeout(timer);
    }
    timersRef.current = [];
    socketRef.current?.destroy();
    socketRef.current = null;
    setOpen(false);
  }, []);

  const reset = useCallback(() => {
    teardown();
    setServerLogs([]);
    setPageLogs([]);
    setReceived([]);
    setCloseInfo("");
  }, [teardown]);

  useEffect(() => reset(), [caseIndex, reset]);

  /**
   * 建立连接并挂上剧本
   *
   * 顺序与真实站点一致：先有 socket（CONNECTING），再 open，再收发。
   * 剧本里的每个动作都通过 `schedule` 执行，延迟与本地服务端同义。
   */
  const connect = useCallback(() => {
    reset();
    const socket = new FakeWebSocket({
      url: `wss://websocket-hook-goat.pages.dev/virtual/${current.id}`,
      binaryType: current.spec.binaryType === "arraybuffer" ? "arraybuffer" : "blob",
    });
    socketRef.current = socket;

    const later = (fn: () => void, delay = 0) => {
      const timer = window.setTimeout(fn, Math.max(0, delay));
      timersRef.current.push(timer);
    };

    // ── 页面侧的接收路径：与靶场 receive 维度同名 ──
    const onData = (source: string) => (event: Event) => {
      const value = (event as MessageEvent).data;
      const description = typeof value === "string" ? JSON.stringify(value).slice(0, 80) : "[binary]";
      setReceived(prev => [...prev, `${source} ← ${description}`]);
      logPage(`${source} ← ${description}`);
    };
    if (receive === "onmessage" || receive === "both") {
      socket.onmessage = onData("onmessage");
    }
    if (receive === "addEventListener" || receive === "both") {
      socket.addEventListener("message", onData("addEventListener"));
    }
    if (receive === "none") {
      logPage("页面不注册 handler（观察者仍应完成录制 —— 这正是 receive=none 要考的）");
    }

    socket.onopen = () => {
      setOpen(true);
      logPage("open");
      const volume = Math.max(1, Number(current.spec.volume) || 1);
      const pace = Math.max(0, Number(current.spec.pace) || 0);
      for (let round = 0; round < volume; round += 1) {
        later(() => {
          if (socket.readyState !== 1) {
            return;
          }
          const value = buildPayload(round, payloadMode, text, current.spec.payload);
          socket.send(value);
          logPage(`send #${round + 1} → ${describePayload(value)}`);
        }, round * pace);
      }
    };
    socket.onclose = event => {
      const info = `close(${event.code})${event.reason ? " " + event.reason : ""}${
        event.wasClean === false ? " · 非干净关闭" : ""
      }`;
      setOpen(false);
      setCloseInfo(info);
      logPage(info);
    };
    socket.onerror = () => logPage("error");

    // ── 服务端剧本（与 cases/anchors.json 完全同源）──
    let receivedCount = 0;

    const sendText = (value: string, parts = 1) => {
      const frames = splitText(value, parts);
      logServer(parts > 1 ? "fragment" : "send", `回包 ${frames.length} 帧 ${JSON.stringify(value).slice(0, 60)}`);
      // 分片：真的按帧依次派发，页面会收到 N 条 message
      frames.forEach((frame, index) => {
        later(() => socket.deliver(frame), index * 2);
      });
    };

    const doClose = (code: number, reason: string) => {
      logServer("close", `close(${code}) ${reason}`);
      socket.closeFromServer(code, reason);
    };
    const doAbort = () => {
      logServer("abort", "强断通道（无 close 帧）");
      socket.abortFromServer();
    };

    const handleClientMessage = (value: unknown) => {
      receivedCount += 1;
      logServer("receive", `#${receivedCount} ${describePayload(value)}`);
      if (current.script.silent) {
        return;
      }
      if (current.script.onMessageFirstRun === "close" && receivedCount === 1) {
        sendText(String(value));
        doClose(1000, "goat-first-only");
        return;
      }
      const actions: GoatAction[] = current.script.onMessage ?? [{ type: "echo" }];
      for (const action of actions) {
        later(() => runAction(action, value), Number(action.delay ?? 0));
      }
    };

    const runAction = (action: GoatAction, value: unknown) => {
      if (action.type === "echo") {
        sendText(String(value));
      } else if (action.type === "echoFragment") {
        sendText(String(value), action.parts ?? 3);
      } else if (action.type === "reply") {
        sendText(String(action.text ?? ""));
      } else if (action.type === "replyNonce") {
        sendText(`nonce-${receivedCount}`);
      } else if (action.type === "close") {
        doClose(action.code ?? 1000, action.reason ?? "goat");
      } else if (action.type === "abort") {
        doAbort();
      }
    };

    // 握手阶段
    if (current.script.reject) {
      logServer("reject", `握手拒绝 ${current.script.reject.status ?? 403}`);
      socket.rejectFromServer(current.script.reject.status ?? 403, current.script.reject.reason ?? "Forbidden");
      return;
    }
    logServer("open", "连接建立（虚拟通道）");
    socket.openFromServer(current.script.protocol ?? null);
    socket.bindReceive(handleClientMessage);
    for (const action of current.script.onOpen ?? []) {
      later(() => runAction(action, null), Number(action.delay ?? 0));
    }
  }, [current, receive, payloadMode, text, logPage, logServer, reset]);

  const sendNow = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== 1) {
      logPage("send 被拒绝：连接未打开（真实浏览器会抛 InvalidStateError）");
      return;
    }
    const value = buildPayload(0, payloadMode, text, current.spec.payload);
    socket.send(value);
    logPage(`send → ${describePayload(value)}`);
  }, [payloadMode, text, current.spec.payload, logPage]);

  const options = useMemo(
    () =>
      CASES.map((item, index) => ({
        value: index,
        label: `${item.spec.shape} · ${item.spec.server} · ${item.spec.receive} · ${item.spec.payload}`,
      })),
    [],
  );

  return (
    <section className="section" id="playground">
      <Typography.Title level={2} className="section-title">
        在线演示：在浏览器里跑一条真实 case
      </Typography.Title>
      <Typography.Paragraph className="section-lead">
        下面的 case 来自仓库的锚点目录（<code>cases/anchors.json</code>），
        服务端剧本与本地验收完全同源。区别只在「网络」这一层：
        Pages 上没有可运行的服务端，所以剧本直接在页面里执行。
      </Typography.Paragraph>

      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 18 }}
        message="演示形态的边界"
        description="没有真实 TCP、没有握手阶段 HTTP；「强断」是直接断开而非 1006 的完整复刻。因此这里用于交互演示，验收结论以本地 npm run verify:* 为准。"
      />

      <div className="card">
        <Space direction="vertical" size={14} style={{ width: "100%" }}>
          <Space wrap size={12}>
            <Select
              style={{ minWidth: 360, maxWidth: 460 }}
              value={caseIndex}
              onChange={setCaseIndex}
              options={options}
              showSearch
              optionFilterProp="label"
            />
            <Segmented
              value={receive}
              onChange={value => setReceive(value as ReceiveMode)}
              options={[
                { label: "addEventListener", value: "addEventListener" },
                { label: "onmessage", value: "onmessage" },
                { label: "both", value: "both" },
                { label: "none", value: "none" },
              ]}
            />
            <Segmented
              value={payloadMode}
              onChange={value => setPayloadMode(value as PayloadMode)}
              options={[
                { label: "文本", value: "text" },
                { label: "JSON", value: "json" },
                { label: "二进制", value: "binary" },
              ]}
            />
          </Space>

          <Space wrap>
            <Input value={text} onChange={event => setText(event.target.value)} addonBefore="payload" style={{ width: 320 }} />
            <Button type="primary" icon={<PlayCircleOutlined />} onClick={connect}>
              建立连接
            </Button>
            <Button icon={<SendOutlined />} onClick={sendNow}>
              手动 send
            </Button>
            <Button icon={<ReloadOutlined />} onClick={connect}>
              重连
            </Button>
            <Button icon={<ClearOutlined />} onClick={reset}>
              清空
            </Button>
            <Tag color={open ? "green" : "default"}>{open ? "OPEN" : "CLOSED"}</Tag>
            {closeInfo ? <span className="muted" style={{ fontSize: 13 }}>{closeInfo}</span> : null}
          </Space>

          <Descriptions
            size="small"
            column={2}
            bordered
            items={[
              { key: "id", label: "case id", children: <code>{current.id}</code> },
              { key: "idx", label: "空间索引", children: <code>{current.index}</code> },
              { key: "shape", label: "连接形态", children: current.spec.shape },
              { key: "server", label: "服务端行为", children: current.spec.server },
              { key: "volume", label: "轮次", children: current.spec.volume },
              { key: "pace", label: "节奏", children: `${current.spec.pace}ms` },
            ]}
          />

          <Divider style={{ margin: "6px 0" }} />

          <LogPanel title="服务端模拟器（按剧本执行）">
            {serverLogs.length === 0
              ? "（等待连接）"
              : serverLogs.map((entry, index) => (
                  <div key={index}>
                    <span className="muted">[{entry.kind}]</span> {entry.detail}
                  </div>
                ))}
          </LogPanel>

          <LogPanel title="页面自己的监听器">
            {pageLogs.length === 0 ? "（等待页面动作）" : pageLogs.map((line, index) => <div key={index}>{line}</div>)}
          </LogPanel>

          <LogPanel title={`页面收到的消息（${received.length} 条）`} maxHeight={180}>
            {received.length === 0 ? "（暂无）" : received.map((line, index) => <div key={index}>{line}</div>)}
          </LogPanel>
        </Space>
      </div>
    </section>
  );
}

function LogPanel({ title, children, maxHeight = 260 }: { title: string; children: React.ReactNode; maxHeight?: number }) {
  return (
    <Space direction="vertical" size={6} style={{ width: "100%" }}>
      <Typography.Text strong>{title}</Typography.Text>
      <div className="log-box" style={{ maxHeight }}>
        {children}
      </div>
    </Space>
  );
}

/** 把文本切成分片帧 */
function splitText(text: string, parts = 1): string[] {
  if (!(parts > 1) || text.length === 0) {
    return [text];
  }
  const size = Math.ceil(text.length / parts);
  const frames: string[] = [];
  for (let offset = 0; offset < text.length; offset += size) {
    frames.push(text.slice(offset, offset + size));
  }
  return frames;
}

/** 构造一条载荷：与靶场 harness 的 payload 语义保持一致 */
function buildPayload(
  round: number,
  mode: PayloadMode,
  text: string,
  specPayload: string,
): string | ArrayBuffer {
  if (mode === "binary" || specPayload === "arraybuffer") {
    const buffer = new Uint8Array(4);
    for (let index = 0; index < buffer.length; index += 1) {
      buffer[index] = (index * 7 + 3 + round * 13) & 0xff;
    }
    return buffer.buffer;
  }
  if (mode === "json") {
    return JSON.stringify({ type: "goat", seq: round, text });
  }
  return `${text}-${round}`;
}

function describePayload(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value).slice(0, 80);
  }
  if (value instanceof ArrayBuffer) {
    return `${value.byteLength}B binary`;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return `Blob ${value.size}B`;
  }
  return "[binary]";
}

/**
 * 原生 WebSocket 的替身
 *
 * 它不连网络：由剧本调用 openFromServer / deliver / closeFromServer 来驱动事件。
 * 必须把这些行为都实现出来（readyState、send 抛 InvalidStateError、
 * addEventListener、onmessage 属性），否则「页面代码怎么写」就失真了。
 */
class FakeWebSocket {
  readyState = 0;
  readonly url: string;
  protocol = "";
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  private readonly listeners = new Map<string, Set<(event: Event) => void>>();
  private onClientMessage: ((value: unknown) => void) | null = null;
  private destroyed = false;

  constructor(options: { url: string; binaryType: BinaryType }) {
    this.url = options.url;
    this.binaryType = options.binaryType;
  }

  bindReceive(handler: (value: unknown) => void) {
    this.onClientMessage = handler;
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  send(value: string | ArrayBuffer | Blob | ArrayBufferView) {
    if (this.readyState !== 1) {
      // 与浏览器语义一致：CONNECTING / CLOSING / CLOSED 时 send 抛 InvalidStateError
      throw new DOMException("WebSocket is not open", "InvalidStateError");
    }
    this.onClientMessage?.(value);
  }

  close(code = 1000, reason = "") {
    if (this.readyState >= 2) {
      return;
    }
    this.readyState = 3;
    this.emit("close", makeCloseEvent(code, reason, true));
  }

  openFromServer(protocol: string | null) {
    this.readyState = 1;
    this.protocol = protocol ?? "";
    this.emit("open", new Event("open"));
  }

  deliver(payload: unknown) {
    if (this.readyState !== 1 || this.destroyed) {
      return;
    }
    this.emit("message", new MessageEvent("message", { data: payload }));
  }

  closeFromServer(code: number, reason: string) {
    if (this.readyState >= 2) {
      return;
    }
    this.readyState = 3;
    this.emit("close", makeCloseEvent(code, reason, true));
  }

  abortFromServer() {
    if (this.readyState >= 2) {
      return;
    }
    this.readyState = 3;
    this.emit("error", new Event("error"));
    this.emit("close", makeCloseEvent(1006, "", false));
  }

  rejectFromServer(status: number, reason: string) {
    this.readyState = 3;
    void status;
    void reason;
    this.emit("error", new Event("error"));
    this.emit("close", makeCloseEvent(1006, "", false));
  }

  destroy() {
    this.destroyed = true;
    this.readyState = 3;
    this.listeners.clear();
    this.onClientMessage = null;
  }

  private emit(type: string, event: Event) {
    const property = (this as unknown as Record<string, unknown>)[`on${type}`];
    if (typeof property === "function") {
      (property as (event: Event) => void)(event);
    }
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function makeCloseEvent(code: number, reason: string, wasClean: boolean): CloseEvent {
  try {
    return new CloseEvent("close", { code, reason, wasClean });
  } catch {
    // 某些环境不允许构造 CloseEvent：退化成一个带同样字段的普通事件
    const event = new Event("close") as Event & { code: number; reason: string; wasClean: boolean };
    event.code = code;
    event.reason = reason;
    event.wasClean = wasClean;
    return event as CloseEvent;
  }
}
