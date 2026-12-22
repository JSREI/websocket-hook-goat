/**
 * 为什么需要 —— 用「真实站点 / 朴素做法 / 靶场怎么验」三栏对照
 *
 * 版式上用左右交替的行，而不是四张一样大的卡片：
 * 左栏讲问题（带错误标记），右栏讲证据（带字段名），读起来像技术对照表。
 */
import {
  DisconnectOutlined,
  PartitionOutlined,
  ClockCircleOutlined,
  EyeInvisibleOutlined,
} from "@ant-design/icons";

const ISSUES = [
  {
    icon: <PartitionOutlined />,
    title: "分片帧被记成多条",
    site: "服务端把一条 64KB 消息拆成 3 个帧下发，浏览器侧重组为 1 条 message",
    naive: "按帧计数",
    naiveWhy: "一条消息变成 3 条，下游解析全错",
    proof: "自写帧编码器真的拆帧；断言要求「分片消息被重组为一条」",
  },
  {
    icon: <DisconnectOutlined />,
    title: "强断（1006）没有 close 帧",
    site: "服务端直接销毁 TCP，浏览器只报 error + close，wasClean=false",
    naive: "只监听 close 帧",
    naiveWhy: "这次异常断开在记录里完全消失",
    proof: "socket.destroy() 制造真实强断；断言核对 hook 与页面的 1006 语义",
  },
  {
    icon: <ClockCircleOutlined />,
    title: "关闭之后还「发」了消息",
    site: "页面在 CLOSED 状态调用 send，Chromium 静默丢弃、不抛异常",
    naive: "包装 send 就无条件录制",
    naiveWhy: "伪造出从未发出的流量，Agent 会基于假数据规划",
    proof: "断言要求「被浏览器拒绝的 send 一条都不能被录成正常消息」",
  },
  {
    icon: <EyeInvisibleOutlined />,
    title: "页面不读消息就抓不到",
    site: "有的页面根本不注册 onmessage，只靠心跳维持连接",
    naive: "靠页面 handler 触发录制",
    naiveWhy: "页面不读时，hook 什么都没有",
    proof: "receive=none 的 case 要求「页面不注册 handler 也要录制」",
  },
];

export function Problems() {
  return (
    <section className="band" id="problems">
      <div className="wrap">
        <div className="head reveal">
          <div className="no">01 / PROBLEM</div>
          <div>
            <h2>这些不是「写得不够全」，是需要被专门制造出来</h2>
            <p>
              它们在真实站点里每天都在发生。只靠读源码或看日志无法验证 hook 的处理，
              必须让服务端<b>精确地</b>制造出这些时序——这就是靶场存在的理由。
            </p>
          </div>
        </div>

        <div className="issues">
          {ISSUES.map((item, index) => (
            <article className="issue reveal" key={item.title}>
              <div className="issue-no">{String(index + 1).padStart(2, "0")}</div>
              <div>
                <h3>
                  <span className="ico">{item.icon}</span>
                  {item.title}
                </h3>
                <div className="naive">
                  <span className="x">×</span>
                  {item.naive} → {item.naiveWhy}
                </div>
              </div>
              <div className="issue-right">
                <div className="field">
                  <div className="field-k">真实站点长什么样</div>
                  <div className="field-v">{item.site}</div>
                </div>
                <div className="field">
                  <div className="field-k">靶场怎么验</div>
                  <div className="field-v ok">{item.proof}</div>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
