import { useCallback, useEffect, useState } from "react";
import type { Settings, StatusReport } from "@graphiti-ui/domain";
import { api } from "./api";
import { GraphPage } from "./pages/GraphPage";
import { LogsPage } from "./pages/LogsPage";
import { QueryPage } from "./pages/QueryPage";
import { StatusPage } from "./pages/StatusPage";
import { WritePage } from "./pages/WritePage";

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
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<StatusReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [graphIntent, setGraphIntent] = useState<{
    query: string;
    highlight: string | null;
    groupId: string | null;
    nonce: number;
  } | null>(null);

  const refreshStatus = useCallback(async () => {
    const [nextSettings, nextStatus] = await Promise.all([
      api<Settings>("/api/settings"),
      api<StatusReport>("/api/status"),
    ]);
    setSettings(nextSettings);
    setStatus(nextStatus);
    setError(null);
  }, []);

  useEffect(() => {
    refreshStatus().catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "连不上本控制台 API");
    });
  }, [refreshStatus]);

  function openGraph(query: string, highlight: string | null, groupId?: string) {
    setGraphIntent({ query, highlight, groupId: groupId ?? null, nonce: Date.now() });
    setPage("graph");
  }

  const sample = status?.mode === "sample";
  const liveUp = status?.mode === "live" && status.listener.listening;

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
          <span className={sample ? "pill pill-amber" : liveUp ? "pill pill-ok" : "pill pill-muted"}>
            {sample ? "样例模式" : liveUp ? "运行中" : status ? "未连接" : "正在检查"}
          </span>
          <span className="pill pill-muted">{status?.groupId ?? "main"}</span>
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
          {page === "status" ? (
            <StatusPage
              settings={settings}
              status={status}
              error={error}
              onRefresh={refreshStatus}
              onSettings={async (next) => {
                await api("/api/settings", { method: "PUT", body: JSON.stringify(next) });
                await refreshStatus();
              }}
            />
          ) : null}
          {page === "query" ? <QueryPage settings={settings} onOpenGraph={openGraph} /> : null}
          {page === "write" ? (
            <WritePage settings={settings} liveConnected={Boolean(liveUp)} onOpenGraph={openGraph} />
          ) : null}
          {page === "logs" ? <LogsPage /> : null}
          {page === "graph" ? <GraphPage settings={settings} intent={graphIntent} /> : null}
        </main>
      </div>
    </div>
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
