import { useEffect, useState } from "react";

type Page = "status" | "query" | "write" | "logs" | "graph";

const PAGES: { id: Page; label: string }[] = [
  { id: "status", label: "状态" },
  { id: "query", label: "查询" },
  { id: "write", label: "写入" },
  { id: "logs", label: "日志" },
  { id: "graph", label: "图谱" },
];

export function App() {
  const [page, setPage] = useState<Page>("status");
  const [consoleUp, setConsoleUp] = useState<"unknown" | "up" | "down">("unknown");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/health")
      .then((response) => {
        if (!cancelled) setConsoleUp(response.ok ? "up" : "down");
      })
      .catch(() => {
        if (!cancelled) setConsoleUp("down");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <Logo />
          <div>
            <h1>Graphiti 共享记忆</h1>
            <p>本机控制台 · 只监听 127.0.0.1</p>
          </div>
        </div>
        <div className="topbar-meta">
          <span className="pill pill-muted">Graphiti 未探测</span>
          <span className={consoleUp === "up" ? "pill pill-ok" : "pill pill-muted"}>
            {consoleUp === "up" ? "本控制台在线" : consoleUp === "down" ? "本控制台 API 未启动" : "正在连接本控制台"}
          </span>
        </div>
      </header>
      <div className="body">
        <nav className="rail" aria-label="目的地">
          {PAGES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={page === item.id ? "rail-item is-active" : "rail-item"}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => setPage(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <main className="content">
          {page === "status" && <StatusPage consoleUp={consoleUp} />}
          {page === "query" && <Placeholder title="查询" body="阶段 2 会在这里检索事实、节点和最近片段。空查询不会发往 MCP。" />}
          {page === "write" && <Placeholder title="写入" body="阶段 2 会通过已有 MCP 的 add_memory 把记忆送进队列。本控制台不打开 Relate 文件。" />}
          {page === "logs" && <Placeholder title="日志" body="阶段 2 会显示本控制台操作日志，以及可选的外部日志。密钥和 .env 赋值会先换成「已隐藏」。" />}
          {page === "graph" && (
            <Placeholder
              title="图谱"
              body="图谱在阶段 3 提供。真实模式下这里只会画搜索结果和最近片段拼出来的子图，不是整张 Relate 图。没有 Cypher 输入，也不会为了画全图再打开数据库。"
            />
          )}
        </main>
      </div>
    </div>
  );
}

function StatusPage({ consoleUp }: { consoleUp: "unknown" | "up" | "down" }) {
  return (
    <section className="page">
      <div className="page-head">
        <h2>状态</h2>
        <p>这一阶段只确认本控制台自己绑在回环地址上。Graphiti 的端口、握手和健康检查在阶段 2。</p>
      </div>
      <div className="grid-2">
        <article className="card">
          <h3>本控制台</h3>
          <dl className="facts">
            <div>
              <dt>API</dt>
              <dd>{consoleUp === "up" ? "127.0.0.1:4177 正常" : "尚未连上本机 API"}</dd>
            </div>
            <div>
              <dt>监听</dt>
              <dd>只接受 127.0.0.1 或 ::1。0.0.0.0 会被拒绝。</dd>
            </div>
            <div>
              <dt>Graphiti</dt>
              <dd>未探测。默认端点将是 http://127.0.0.1:8765/mcp/。</dd>
            </div>
          </dl>
        </article>
        <article className="card">
          <h3>不会做的事</h3>
          <ul className="quiet-list">
            <li>不启动第二个写入进程，不打开 Relate 数据库文件。</li>
            <li>不提供清空整张图，也不提供 Cypher 输入框。</li>
            <li>不把界面或 MCP 暴露到局域网。</li>
          </ul>
        </article>
      </div>
    </section>
  );
}

function Placeholder({ title, body }: { title: string; body: string }) {
  return (
    <section className="page">
      <div className="page-head">
        <h2>{title}</h2>
        <p>{body}</p>
      </div>
    </section>
  );
}

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="2" y="6" width="14" height="14" rx="4" fill="#1e6b43" />
      <rect x="16" y="12" width="14" height="14" rx="4" fill="#c4622d" />
      <path d="M12 13h8" stroke="#fbf7f1" strokeWidth="1.6" />
    </svg>
  );
}
