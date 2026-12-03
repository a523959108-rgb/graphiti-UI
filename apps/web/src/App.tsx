import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings, StatusReport } from "@graphiti-ui/domain";
import { HomePage } from "./pages/HomePage";
import { LibraryImportPage } from "./pages/LibraryImportPage";
import { ActivityPage } from "./activity/ActivityPage";
import { api } from "./api";
import { CodyncPage } from "./codync/CodyncPage";
import type { GraphIntent, MemorySearch } from "./intent";
import { GraphPage } from "./pages/GraphPage";
import { LogsPage } from "./pages/LogsPage";
import { QueryPage } from "./pages/QueryPage";
import { RetrievalTestsPage } from "./retrieval-tests/RetrievalTestsPage";
import type { ReviewBundle } from "./review/handoff";
import { ReviewPage } from "./review/ReviewPage";
import type { TimelineBundle } from "./timeline/handoff";
import { TimelinePage } from "./timeline/TimelinePage";
import { AgentAccessPage } from "./settings/AgentAccessPage";
import { SettingsPage } from "./settings/SettingsPage";
import { StatusPage } from "./pages/StatusPage";
import { DispatchPage } from "./dispatch/DispatchPage";
import { WritePage } from "./pages/WritePage";

const navigation = [
  { title: "记忆", items: [["home", "记忆库"], ["query", "查询"], ["write", "写入"], ["graph", "图谱"], ["timeline", "时间线"]] },
  { title: "整理", items: [["libraries", "旧库导入"], ["review", "待核对"], ["retrieval", "检索测试"]] },
  { title: "协作", items: [["agents", "Agent 成员"], ["codync", "Codync 任务"], ["dispatch", "派单"], ["activity", "活动"]] },
  { title: "系统", items: [["status", "状态"], ["logs", "日志"], ["settings", "设置"]] },
] as const;
type Page = (typeof navigation)[number]["items"][number][0];

export function App() {
  const [page, setPage] = useState<Page>("home");
  const [initialSearch, setInitialSearch] = useState<MemorySearch | null>(null);
  const [visitedSettings, setVisitedSettings] = useState(false);
  const [hasWritten, setHasWritten] = useState(false);
  const focusSearch = useRef(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<StatusReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [graphIntent, setGraphIntent] = useState<GraphIntent | null>(null);
  const [reviewBundle, setReviewBundle] = useState<ReviewBundle | null>(null);
  const [timelineBundle, setTimelineBundle] = useState<TimelineBundle | null>(null);
  const nonceRef = useRef(0);
  const reviewNonceRef = useRef(0);
  const timelineNonceRef = useRef(0);

  const refreshStatus = useCallback(async () => {
    await Promise.all([
      api<Settings>("/api/settings").then(setSettings),
      api<StatusReport>("/api/status").then(setStatus),
    ]);
    setError(null);
  }, []);

  useEffect(() => {
    refreshStatus().catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "连不上本控制台 API");
    });
  }, [refreshStatus]);

  function openGraph(intent: Omit<GraphIntent, "nonce">) {
    nonceRef.current += 1;
    setGraphIntent({ ...intent, nonce: nonceRef.current });
    setPage("graph");
  }

  function openReview(handoff: Omit<ReviewBundle, "nonce">) {
    reviewNonceRef.current += 1;
    setReviewBundle({ ...handoff, nonce: reviewNonceRef.current });
    setPage("review");
  }

  function openTimeline(handoff: Omit<TimelineBundle, "nonce">) {
    timelineNonceRef.current += 1;
    setTimelineBundle({ ...handoff, nonce: timelineNonceRef.current });
    setPage("timeline");
  }

  const sample = status?.mode === "sample";
  const liveUp = status?.mode === "live" && status.listener.listening;

  function navigate(next: Page) {
    setInitialSearch(null);
    if (next === "settings") setVisitedSettings(true);
    if (next === "write") setHasWritten(true);
    setPage(next);
    window.scrollTo(0, 0);
  }
  function search(query: string, groupId: string, fromWrite = false) {
    setInitialSearch({ query, groupId, fromWrite });
    setPage("query");
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k" || event.isComposing) return;
      event.preventDefault();
      if (page === "home") document.getElementById("home-search")?.focus();
      else { focusSearch.current = true; navigate("home"); }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [page]);
  useEffect(() => {
    if (page === "home" && focusSearch.current) {
      document.getElementById("home-search")?.focus();
      focusSearch.current = false;
    }
  }, [page]);

  const section = navigation.find(group => group.items.some(([id]) => id === page))!;
  const current = section.items.find(([id]) => id === page)!;
  return (
    <div className="workspace">
      <aside className="workspace-sidebar">
        <div className="workspace-brand"><Logo/><strong>Graphiti</strong></div>
        <nav aria-label="工作台导航" className="workspace-nav">
          {navigation.map(group => <div key={group.title} className="nav-group">
            <p>{group.title}</p>
            {group.items.map(([id,label]) => <button key={id} type="button" aria-current={id === page ? "page" : undefined} onClick={() => navigate(id)}>
              <NavIcon id={id}/><span>{label}</span>
            </button>)}
          </div>)}
        </nav>
      </aside>
      <div className="workspace-pane">
        <header className="workspace-bar">
          <div className="workspace-crumb"><span>{section.title}</span><span aria-hidden="true">/</span><strong>{current[1]}</strong></div>
          <select className="mobile-pages" aria-label="前往页面" value={page} onChange={e => navigate(e.target.value as Page)}>
            {navigation.map(group => <optgroup label={group.title} key={group.title}>{group.items.map(([id,label]) => <option key={id} value={id}>{label}</option>)}</optgroup>)}
          </select>
          <button type="button" className="runtime-state" data-state={sample ? "sample" : liveUp ? "live" : "offline"} onClick={() => navigate("status")}>
            <i aria-hidden="true"/>{sample ? "样例模式" : liveUp ? "Graphiti 运行中" : (status || error) ? "Graphiti 未连接" : "正在检查 Graphiti"}
          </button>
        </header>
        <main className="workspace-content">
          {sample && <div className="sample-note" role="status">{page === "agents" ? "样例模式 · 可查看已有授权，接入成员需要实时记忆库" : "样例工作区 · 本次操作仅保存在演示数据中"}</div>}
          {page === "home" && error && <div className="banner banner-danger" role="alert">{error} <button className="text-button" onClick={() => navigate("status")}>检查连接</button></div>}
          {page === "home" && <HomePage settings={settings} connectionFailed={Boolean(error)} connected={Boolean(liveUp)} onWrite={() => navigate("write")} onSearch={search}
            onStatus={() => navigate("status")} onEpisode={episode => openGraph({kind:"episode",query:"",highlight:episode.uuid,groupId:episode.group_id,episodeName:episode.name,episode,sourceTab:"episodes"})}/>}
          {page === "status" ? (
            <StatusPage
              settings={settings}
              status={status}
              error={error}
              onRefresh={refreshStatus}
              onOpenSettings={() => navigate("settings")}
            />
          ) : null}
          {page === "query" ? (
            <QueryPage initialSearch={initialSearch} settings={settings} onOpenGraph={openGraph} onOpenReview={openReview} onOpenTimeline={openTimeline} />
          ) : null}
          {page === "retrieval" ? <RetrievalTestsPage settings={settings} onOpenGraph={openGraph} /> : null}
          {page === "activity" ? <ActivityPage /> : null}
          {page === "libraries" && settings ? <LibraryImportPage settings={settings} /> : null}
          {page === "agents" && (settings
            ? <AgentAccessPage settings={settings} changeLibrary={() => navigate("settings")}/>
            : <p role="status">{error || "正在读取记忆库设置…"} {error && <button className="text-button" onClick={() => navigate("settings")}>连接设置</button>}</p>)}
          {page === "codync" ? <CodyncPage /> : null}
          {hasWritten && <div hidden={page !== "write"}><WritePage settings={settings} liveConnected={Boolean(liveUp)} onOpenGraph={openGraph} onSearch={(query, groupId) => search(query, groupId, true)}/></div>}
          {page === "dispatch" ? <DispatchPage /> : null}
          {page === "logs" ? <LogsPage /> : null}
          {page === "graph" ? (
            <GraphPage settings={settings} intent={graphIntent} onOpenReview={openReview} onOpenTimeline={openTimeline} />
          ) : null}
          {page === "review" ? <ReviewPage bundle={reviewBundle} onOpenGraph={openGraph} /> : null}
          {page === "timeline" ? <TimelinePage bundle={timelineBundle} onOpenGraph={openGraph} /> : null}
          {visitedSettings && <div hidden={page !== "settings"}><SettingsPage onOpenAgents={() => navigate("agents")} settings={settings} error={error}
            onRefresh={() => refreshStatus().catch(caught => setError(caught instanceof Error ? caught.message : "读取失败"))}
            onSave={async (next) => {
              const saved = await api<Settings>("/api/settings", { method: "PUT", body: JSON.stringify(next) });
              setSettings(saved);
              void refreshStatus().catch(() => setError("设置已保存。服务状态暂时无法刷新。"));
            }}
          /></div>}
        </main>
      </div>
    </div>
  );
}

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="currentColor"/>
      <path d="M16 17 8.5 10l15-1-7.5 8 8 6.5m-8-6.5-7 7" fill="none" stroke="white" strokeWidth="1.4" strokeLinejoin="round"/>
      <g fill="white"><circle cx="16" cy="17" r="3.4"/><circle cx="8.5" cy="10" r="2.2"/><circle cx="23.5" cy="9" r="2.2"/><circle cx="24" cy="23.5" r="2.2"/><circle cx="9" cy="24" r="1.8"/></g>
    </svg>
  );
}

function NavIcon({ id }: { id: Page }) {
  const props = {
    className: "rail-icon",
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (id === "home") return <svg {...props}><path d="m3 8 7-5 7 5v8H3z"/><path d="M8 16v-5h4v5"/></svg>;
  if (id === "libraries") return <svg {...props}><path d="M3 5h8l2 2h4v9H3z"/><path d="M10 8v5m-2-2 2 2 2-2"/></svg>;
  if (id === "status") {
    return (
      <svg {...props}>
        <circle cx="10" cy="10" r="7" />
        <path d="M6.5 10.5l2.2 2.2 4.8-5" />
      </svg>
    );
  }
  if (id === "query") {
    return (
      <svg {...props}>
        <circle cx="8.8" cy="8.8" r="5.2" />
        <path d="M12.8 12.8l4 4" />
      </svg>
    );
  }
  if (id === "retrieval") {
    return (
      <svg {...props}>
        <circle cx="10" cy="10" r="6.2" />
        <circle cx="10" cy="10" r="1.5" />
        <path d="M10 2.8v2.1M10 15.1v2.1M2.8 10h2.1M15.1 10h2.1" />
      </svg>
    );
  }
  if (id === "activity") {
    return (
      <svg {...props}>
        <path d="M5.5 3.5v13" />
        <circle cx="5.5" cy="6" r="1.35" />
        <circle cx="5.5" cy="10" r="1.35" />
        <circle cx="5.5" cy="14" r="1.35" />
        <path d="M8.6 6h7M8.6 10h5.4M8.6 14h3.6" />
      </svg>
    );
  }
  if (id === "agents") return <svg {...props}><circle cx="8" cy="7" r="2.5"/><path d="M3 16v-1a5 5 0 0 1 10 0v1m.5-11a2.5 2.5 0 0 1 0 5m1.5 2a4 4 0 0 1 2 3.5"/></svg>;
  if (id === "codync") {
    return (
      <svg {...props}>
        <rect x="4" y="3.2" width="12" height="13.6" rx="2" />
        <path d="M7.2 8.1h5.6M7.2 11.4h3.8" />
      </svg>
    );
  }
  if (id === "timeline") {
    return (
      <svg {...props}>
        <path d="M6 3.2v13.6" />
        <circle cx="6" cy="6" r="1.4" />
        <circle cx="6" cy="10" r="1.4" />
        <circle cx="6" cy="14" r="1.4" />
        <path d="M9 6h6.2M9 10h4.4M9 14h3" />
      </svg>
    );
  }
  if (id === "review") {
    return (
      <svg {...props}>
        <rect x="3.2" y="3.5" width="5.6" height="13" rx="1.4" />
        <rect x="11.2" y="3.5" width="5.6" height="13" rx="1.4" />
        <path d="M4.6 7.2h2.8M12.6 7.2h2.8M4.6 10.4h2.8M12.6 10.4h2.8" />
      </svg>
    );
  }
  if (id === "settings") {
    return (
      <svg {...props}>
        <circle cx="10" cy="10" r="2.3" />
        <path d="M10 3.1v1.7M10 15.2v1.7M3.1 10h1.7M15.2 10h1.7M5.1 5.1l1.2 1.2M13.7 13.7l1.2 1.2M14.9 5.1l-1.2 1.2M6.3 13.7l-1.2 1.2" />
      </svg>
    );
  }
  if (id === "dispatch") {
    return (
      <svg {...props}>
        <path d="M4 10h8" />
        <path d="M10 6.5 14.5 10 10 13.5" />
        <circle cx="15.2" cy="10" r="1.2" />
      </svg>
    );
  }
  if (id === "write") {
    return (
      <svg {...props}>
        <path d="M4 16h3.4l8.3-8.3a1.8 1.8 0 0 0-2.5-2.5L4.9 13.5V16Z" />
        <path d="M11.6 6.8l2.5 2.5" />
      </svg>
    );
  }
  if (id === "logs") {
    return (
      <svg {...props}>
        <rect x="3.5" y="4" width="13" height="12" rx="2.5" />
        <path d="M6.8 8h6.4M6.8 11.5h4.5" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <circle cx="5.5" cy="10" r="2.2" />
      <circle cx="14.5" cy="5.5" r="2.2" />
      <circle cx="14.5" cy="14.5" r="2.2" />
      <path d="M7.5 9l5-2.5M7.5 11l5 2.5" />
    </svg>
  );
}
