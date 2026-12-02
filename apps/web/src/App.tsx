import { useCallback, useEffect, useRef, useState } from "react";
import { isSubmissionId, type Settings, type StatusReport } from "@graphiti-ui/domain";
import { ActivityPage } from "./activity/ActivityPage";
import { api } from "./api";
import { CodyncPage } from "./codync/CodyncPage";
import { INTEGRATION_DIAGNOSTIC_HANDOFF } from "./diagnostic/handoff";
import { IntegrationDiagnosticPage } from "./diagnostic/IntegrationDiagnosticPage";
import { DispatchPage } from "./dispatch/DispatchPage";
import { WorkbenchPage } from "./workbench/WorkbenchPage";
import type { GraphIntent } from "./intent";
import { navigationHash, parseAppHash, type AppPage } from "./navigation/location";
import { GraphPage } from "./pages/GraphPage";
import { LogsPage } from "./pages/LogsPage";
import { QueryPage } from "./pages/QueryPage";
import { RetrievalTestsPage } from "./retrieval-tests/RetrievalTestsPage";
import type { ReviewBundle } from "./review/handoff";
import { ReviewPage } from "./review/ReviewPage";
import type { TimelineBundle } from "./timeline/handoff";
import { TimelinePage } from "./timeline/TimelinePage";
import { SettingsPage } from "./settings/SettingsPage";
import { StatusPage } from "./pages/StatusPage";
import { WritePage } from "./pages/WritePage";

type Page = AppPage;

const PAGE_LABEL: Record<Page, string> = {
  status: "状态",
  query: "查询",
  retrieval: "检索测试",
  activity: "活动",
  project: "项目工作台",
  codync: "导入结论",
  write: "写入",
  dispatch: "派单",
  diagnostic: INTEGRATION_DIAGNOSTIC_HANDOFF.navLabel,
  logs: "日志",
  graph: "图谱",
  review: "待核对",
  timeline: "时间线",
  settings: "设置",
};

const NAV_GROUPS: { id: string; label: string; pages: Page[] }[] = [
  { id: "memory", label: "查记忆", pages: ["query", "graph", "review", "timeline", "retrieval", "activity"] },
  { id: "agents", label: "Agent 协作", pages: ["project", "codync", "dispatch", "write"] },
  { id: "ops", label: "运维", pages: ["status", "logs", "diagnostic", "settings"] },
];

type QueryFocus = { nonce: number; target: "heading" | "query" | "selection" };

function locationKey(hash: string): string {
  const parsed = parseAppHash(hash);
  return `${parsed.fellBack ? "status" : parsed.hash}|${parsed.page}|${parsed.submissionId ?? ""}`;
}

export function App() {
  const [page, setPage] = useState<Page>(() => parseAppHash(window.location.hash).page);
  const [locationHash, setLocationHash] = useState(() => window.location.hash);
  const [diagnosticHandoff, setDiagnosticHandoff] = useState(() => ({
    submissionId: parseAppHash(window.location.hash).submissionId,
    nonce: 0,
  }));
  const diagnosticRef = useRef(diagnosticHandoff);
  diagnosticRef.current = diagnosticHandoff;
  const pageRef = useRef(page);
  pageRef.current = page;
  const appliedLocation = useRef(locationKey(window.location.hash));
  const focusNonce = useRef(0);
  const [queryFocus, setQueryFocus] = useState<QueryFocus | null>(null);
  const [codyncFocus, setCodyncFocus] = useState<{ botId: string; taskId: string; groupId: string } | null>(null);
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

  const focusQuery = useCallback((target: QueryFocus["target"]) => {
    focusNonce.current += 1;
    setQueryFocus({ nonce: focusNonce.current, target });
  }, []);

  const applyLocation = useCallback((hash: string, focus: QueryFocus["target"] | null) => {
    const next = parseAppHash(hash);
    if (next.fellBack) {
      const key = locationKey("#status");
      appliedLocation.current = key;
      if (window.location.hash !== "#status") {
        const url = new URL(window.location.href);
        url.hash = "status";
        window.history.replaceState({ page: "status", from: null }, "", url);
      }
      setLocationHash("#status");
      setPage("status");
      return;
    }
    const key = locationKey(hash);
    appliedLocation.current = key;
    setLocationHash(window.location.hash);
    setPage(next.page);
    if (next.page === "diagnostic") {
      const handoff = { submissionId: next.submissionId, nonce: diagnosticRef.current.nonce + 1 };
      diagnosticRef.current = handoff;
      setDiagnosticHandoff(handoff);
    }
    if (next.page === "query" && focus) focusQuery(focus);
  }, [focusQuery]);

  const navigate = useCallback((
    nextPage: Page,
    options?: { replace?: boolean; submissionId?: string | null; from?: Page | null; focus?: QueryFocus["target"] | null },
  ) => {
    const submissionId = options?.submissionId === undefined ? diagnosticRef.current.submissionId : options.submissionId;
    const target = navigationHash(nextPage, window.location.hash, nextPage === "diagnostic" ? submissionId : null);
    if (target == null) {
      setPage(nextPage);
      return;
    }
    const current = parseAppHash(window.location.hash);
    const currentHash = current.page === "status" && current.hash === "" ? "status" : current.hash;
    const same = !current.fellBack && current.page === nextPage && currentHash === target;
    const url = new URL(window.location.href);
    url.hash = target;
    const state = { page: nextPage, from: options?.from ?? null };
    if (options?.replace || same) window.history.replaceState(state, "", url);
    else window.history.pushState(state, "", url);
    applyLocation(`#${target}`, options?.focus ?? null);
  }, [applyLocation]);

  useEffect(() => {
    const initial = parseAppHash(window.location.hash);
    if (initial.fellBack) {
      const url = new URL(window.location.href);
      url.hash = "status";
      window.history.replaceState({ page: "status", from: null }, "", url);
      appliedLocation.current = locationKey("#status");
    }
    function onHash() {
      const key = locationKey(window.location.hash);
      if (key === appliedLocation.current && !parseAppHash(window.location.hash).fellBack) return;
      applyLocation(window.location.hash, parseAppHash(window.location.hash).page === "query" ? "selection" : null);
    }
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, [applyLocation]);
  function openCodyncTask(botId: string, taskId: string, groupId: string) {
    setCodyncFocus({ botId, taskId, groupId });
    navigate("codync", { from: page });
  }

  function openGraph(intent: Omit<GraphIntent, "nonce">) {
    nonceRef.current += 1;
    setGraphIntent({ ...intent, nonce: nonceRef.current });
    navigate("graph", { from: pageRef.current });
  }

  function openReview(handoff: Omit<ReviewBundle, "nonce">) {
    reviewNonceRef.current += 1;
    setReviewBundle({ ...handoff, nonce: reviewNonceRef.current });
    navigate("review", { from: handoff.origin === "query" ? "query" : "graph" });
  }

  function openTimeline(handoff: Omit<TimelineBundle, "nonce">) {
    timelineNonceRef.current += 1;
    setTimelineBundle({ ...handoff, nonce: timelineNonceRef.current });
    navigate("timeline", { from: handoff.origin === "query" ? "query" : "graph" });
  }

  function returnTo(origin: "query" | "graph") {
    const state = window.history.state as { from?: string } | null;
    if (state?.from === origin) {
      window.history.back();
      return;
    }
    navigate(origin, { focus: origin === "query" ? "selection" : null });
  }

  function openDiagnostic(submissionId?: string) {
    const nextId =
      submissionId && isSubmissionId(submissionId)
        ? submissionId.toLowerCase()
        : submissionId === ""
          ? null
          : diagnosticRef.current.submissionId;
    navigate("diagnostic", {
      submissionId: nextId,
      replace: pageRef.current === "diagnostic",
      from: pageRef.current === "diagnostic" ? null : pageRef.current,
    });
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
            <span className="pill-dot" aria-hidden="true" />
            {sample ? "样例模式" : liveUp ? "运行中" : status ? "未连接" : "正在检查"}
          </span>
          <span className="pill pill-muted">分组 {status?.groupId ?? settings?.groupId ?? "main"}</span>
        </div>
      </header>
      {sample ? (
        <div className="sample-strip" role="status">
          样例模式：数据只在本进程内存里，不会写入 Graphiti。
        </div>
      ) : null}
      <div className="body">
        <nav className="rail" aria-label="目的地">
          {NAV_GROUPS.map((group) => (
            <div key={group.id} className="rail-group" role="group" aria-labelledby={`rail-${group.id}`}>
              <p id={`rail-${group.id}`} className="rail-group-label">{group.label}</p>
              <div className="rail-group-items">
                {group.pages.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={page === id ? "rail-item is-active" : "rail-item"}
                    aria-current={page === id ? "page" : undefined}
                    onClick={() => {
                      if (id === "diagnostic") {
                        openDiagnostic();
                        return;
                      }
                      navigate(id, { focus: id === "query" ? "heading" : null });
                    }}
                  >
                    <NavIcon id={id} />
                    <span>{PAGE_LABEL[id]}</span>
                  </button>
                ))}
              </div>
            </div>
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
          <QueryPage
            settings={settings}
            active={page === "query"}
            focusRequest={queryFocus}
            onOpenGraph={openGraph}
            onOpenReview={openReview}
            onOpenTimeline={openTimeline}
          />
          {page === "retrieval" ? <RetrievalTestsPage settings={settings} onOpenGraph={openGraph} /> : null}
          {page === "activity" ? <ActivityPage /> : null}
          {page === "project" ? (
            <WorkbenchPage
              key={locationHash || "#workbench"}
              onOpenDiagnostic={openDiagnostic}
              onOpenTask={openCodyncTask}
            />
          ) : null}
          {page === "codync" ? (
            <CodyncPage focus={codyncFocus} onOpenDiagnostic={openDiagnostic} onOpenGraph={openGraph} />
          ) : null}
          {page === "write" ? (
            <WritePage
              settings={settings}
              liveConnected={Boolean(liveUp)}
              onOpenGraph={openGraph}
              onOpenDiagnostic={openDiagnostic}
              onOpenTask={openCodyncTask}
            />
          ) : null}
          {page === "dispatch" ? <DispatchPage onOpenDiagnostic={openDiagnostic} /> : null}
          {page === "diagnostic" ? (
            <IntegrationDiagnosticPage
              consoleMode={status?.mode ?? null}
              groupId={status?.groupId ?? settings?.groupId ?? "main"}
              initialSubmissionId={diagnosticHandoff.submissionId}
              submissionNonce={diagnosticHandoff.nonce}
            />
          ) : null}
          {page === "logs" ? <LogsPage /> : null}
          {page === "graph" ? (
            <GraphPage settings={settings} intent={graphIntent} onOpenReview={openReview} onOpenTimeline={openTimeline} />
          ) : null}
          {page === "review" ? (
            <ReviewPage
              bundle={reviewBundle}
              onOpenGraph={openGraph}
              onReturnQuery={() => returnTo("query")}
              onReturnGraph={() => returnTo("graph")}
              onGoQuery={() => navigate("query", { focus: "query" })}
            />
          ) : null}
          {page === "timeline" ? (
            <TimelinePage
              bundle={timelineBundle}
              onOpenGraph={openGraph}
              onReturnQuery={() => returnTo("query")}
              onReturnGraph={() => returnTo("graph")}
              onGoQuery={() => navigate("query", { focus: "query" })}
            />
          ) : null}
          {page === "settings" ? <SettingsPage /> : null}
        </main>
      </div>
    </div>
  );
}

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="2" y="5" width="14" height="14" rx="4.5" fill="#1e6b43" />
      <rect x="16" y="13" width="14" height="14" rx="4.5" fill="#c4622d" />
      <path d="M12.5 13.5h7" stroke="#fbf7f1" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="9" cy="12" r="2" fill="#fbf7f1" />
      <circle cx="23" cy="20" r="2" fill="#fbf7f1" />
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
  if (id === "project") {
    return (
      <svg {...props}>
        <path d="M4 7.2h12M4 10h12M4 12.8h8" />
        <rect x="3.2" y="3.4" width="13.6" height="13.2" rx="2" />
      </svg>
    );
  }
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
  if (id === "diagnostic") {
    return (
      <svg {...props}>
        <path d="M3.2 10h2.6l1.5-3.2 2.2 6.4L11.2 10H16.8" />
      </svg>
    );
  }
  if (id === "dispatch") {
    return (
      <svg {...props}>
        <path d="M3.5 10h9" />
        <path d="M9.2 6.2 13.8 10l-4.6 3.8" />
        <path d="M16.2 4.2v11.6" />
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
