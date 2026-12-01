import { useEffect, useRef, useState } from "react";
import type { Settings } from "@graphiti-ui/domain";
import { TEMPORAL_LABEL } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { fetchActivity, fetchActivityTrace, type ActivityResponse, type ActivityTraceResponse } from "./activityApi";
import { SourceBadge } from "./SourceBadge";
import "./activity.css";

/**
 * 记忆活动流。左侧导航「活动」渲染本页，预览入口仍是 apps/web/activity.html。
 * 来源名称由接口返回，这里不保存映射表。
 */
export function ActivityPage() {
  const [groupDraft, setGroupDraft] = useState("main");
  const [groupId, setGroupId] = useState("main");
  const [sourceId, setSourceId] = useState("all");
  const [mode, setMode] = useState<"live" | "sample" | null>(null);
  const [feed, setFeed] = useState<ActivityResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [trace, setTrace] = useState<ActivityTraceResponse | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [traceBusy, setTraceBusy] = useState(false);
  const requestId = useRef(0);

  async function load(nextGroup: string, nextSource: string) {
    const id = requestId.current + 1;
    requestId.current = id;
    setBusy(true);
    setError(null);
    try {
      const body = await fetchActivity({ groupId: nextGroup, sourceId: nextSource });
      if (requestId.current !== id) return;
      setFeed(body);
      setMode(body.mode);
      setGroupId(body.groupId);
      setGroupDraft(body.groupId);
    } catch (caught) {
      if (requestId.current !== id) return;
      setError(caught instanceof Error ? caught.message : "活动流读取失败");
    } finally {
      if (requestId.current === id) setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let initialGroup = "main";
      try {
        const settings = await api<Settings>("/api/settings");
        if (cancelled) return;
        initialGroup = settings.groupId || "main";
        setMode(settings.mode);
        setGroupId(initialGroup);
        setGroupDraft(initialGroup);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "设置读取失败");
      }
      if (!cancelled) await load(initialGroup, "all");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function openTrace(episodeUuid: string) {
    if (openId === episodeUuid) {
      setOpenId(null);
      setTrace(null);
      setTraceError(null);
      return;
    }
    setOpenId(episodeUuid);
    setTrace(null);
    setTraceError(null);
    setTraceBusy(true);
    try {
      const body = await fetchActivityTrace({ groupId, episodeUuid });
      setTrace(body);
    } catch (caught) {
      setTraceError(caught instanceof Error ? caught.message : "事实读取失败");
    } finally {
      setTraceBusy(false);
    }
  }

  function sourceOptionLabel(source: ActivityResponse["sources"][number]): string {
    const count = `${source.count}`;
    if (source.kind === "unknown" || !source.sourceDescription || source.sourceDescription === source.label) {
      return `${source.label}（${count}）`;
    }
    return `${source.label} · ${source.sourceDescription}（${count}）`;
  }

  return (
    <section className="page activity-page">
      <div className="page-head">
        <h2>记忆活动流</h2>
        <p>按入库时间查看片段，用分组和来源筛选。点开一条，看它产生了哪些事实。时间都是北京时间（Asia/Shanghai）。</p>
      </div>
      {mode === "sample" ? (
        <div className="banner banner-amber">样例模式：数据只在本进程内存里，不会写入 Graphiti。</div>
      ) : null}
      {feed?.windowNote ? <p className="hint">{feed.windowNote}</p> : null}
      <form
        className="toolbar activity-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setSourceId("all");
          setOpenId(null);
          setTrace(null);
          void load(groupDraft, "all");
        }}
      >
        <input aria-label="分组" value={groupDraft} onChange={(event) => setGroupDraft(event.target.value)} />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "读取中" : "按分组筛选"}
        </button>
        <label className="activity-source">
          来源
          <select
            aria-label="来源"
            value={sourceId}
            onChange={(event) => {
              const next = event.target.value;
              setSourceId(next);
              setOpenId(null);
              setTrace(null);
              void load(groupId, next);
            }}
          >
            <option value="all">全部来源</option>
            {(feed?.sources ?? []).map((source) => (
              <option key={source.id} value={source.id}>
                {sourceOptionLabel(source)}
              </option>
            ))}
          </select>
        </label>
      </form>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {feed ? (
        <p className="hint">
          这个分组的窗口里有 {feed.sources.reduce((sum, source) => sum + source.count, 0)} 条，{feed.sources.length} 种来源。
          当前显示 {feed.items.length} 条。
        </p>
      ) : null}
      <div className="activity-list">
        {(feed?.items ?? []).map((item) => (
          <article key={item.uuid} className="result activity-card">
            <div className="activity-card-top">
              <SourceBadge label={item.source.label} kind={item.source.kind} />
              <time dateTime={item.createdAt ?? undefined}>{item.createdAt ? formatBeijing(item.createdAt) : "入库时间未知（北京时间）"}</time>
            </div>
            <h3>{item.name || "未命名片段"}</h3>
            <p className="meta">
              来源说明 {item.source.sourceDescription || "空"} · 分组 {item.groupId}
              {item.sourceType ? ` · ${item.sourceType}` : ""}
            </p>
            {item.codync ? (
              <p className="activity-codync">
                Bot {item.codync.botName || "无 Bot"} · {item.codync.title || item.codync.taskId} · {formatBeijing(item.codync.completedAt)}
              </p>
            ) : null}
            {item.contentAvailable ? <p>{item.content}</p> : <p className="hint">{item.contentScope}</p>}
            <p className="mono">{item.uuid}</p>
            <button className="btn btn-ghost" type="button" onClick={() => void openTrace(item.uuid)}>
              {openId === item.uuid ? "收起事实" : "查看产生的事实"}
            </button>
            {openId === item.uuid ? (
              <div className="activity-facts">
                {traceBusy ? <p className="hint">正在读取这条片段产生的事实。</p> : null}
                {traceError ? <div className="banner banner-danger">{traceError}</div> : null}
                {trace && trace.episodeUuid === item.uuid ? <TraceFacts trace={trace} /> : null}
              </div>
            ) : null}
          </article>
        ))}
      </div>
      {feed && feed.items.length === 0 ? <p className="hint">这个分组和来源下没有片段。</p> : null}
    </section>
  );
}

function TraceFacts({ trace }: { trace: ActivityTraceResponse }) {
  return (
    <>
      {!trace.contentAvailable ? <p className="hint">{trace.contentScope}</p> : null}
      {trace.provenanceNote ? <p className="hint">{trace.provenanceNote}</p> : null}
      {trace.facts.length === 0 ? <p className="hint">这次没有读到关联事实。</p> : null}
      {trace.facts.map((fact) => (
        <div key={fact.uuid} className="activity-fact">
          <h4>{fact.fact || "这条事实没有正文"}</h4>
          <p className="meta">
            关系 {fact.name || "未命名"} · {TEMPORAL_LABEL[fact.temporal]}
          </p>
          <Endpoint title="起点" endpoint={fact.source} />
          <Endpoint title="终点" endpoint={fact.target} />
          <p className="meta">事实 UUID</p>
          <p className="mono">{fact.uuid}</p>
        </div>
      ))}
    </>
  );
}

function Endpoint({
  title,
  endpoint,
}: {
  title: string;
  endpoint: ActivityTraceResponse["facts"][number]["source"];
}) {
  return (
    <div className="endpoint">
      <p className="meta">
        {title}
        {endpoint.name ? ` · ${endpoint.name}` : " · 名称不在这次结果里"}
      </p>
      <p className="mono">{endpoint.uuid || "没有端点 UUID"}</p>
      {endpoint.scope ? <p className="hint">{endpoint.scope}</p> : null}
    </div>
  );
}
