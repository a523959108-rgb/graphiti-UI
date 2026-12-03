import { useEffect, useMemo, useRef, useState } from "react";
import {
  AS_OF_LABEL,
  asOfCutoff,
  filterFactsAsOf,
  phaseOfFact,
  reviewFactFromMemory,
  selectEntityTimelineFacts,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryNode,
  type SavedQuery,
  type Settings,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { colorFor } from "../graph/colors";
import type { GraphIntent, MemorySearch, QueryTab } from "../intent";
import {
  AsOfDateControl,
  CopyEvidenceButton,
  EMPTY_AS_OF,
  SavedQueryList,
  type AsOfSelection,
} from "../p2";
import { CorrectionForm, CorrectionLaunchButton } from "../receipts";
import type { ReviewHandoff } from "../review/handoff";
import type { TimelineEntityRef, TimelineHandoff } from "../timeline/handoff";
import { getTemporalState, TEMPORAL_STATE_LABEL } from "../temporal";

interface LastSearchMeta {
  tab: QueryTab;
  query: string;
  groupId: string;
  limit: number;
}

export function QueryPage({
  initialSearch,
  settings,
  onOpenGraph,
  onOpenReview,
  onOpenTimeline,
}: {
  initialSearch: MemorySearch | null;
  settings: Settings | null;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
  onOpenReview: (handoff: ReviewHandoff) => void;
  onOpenTimeline: (handoff: TimelineHandoff) => void;
}) {
  const [tab, setTab] = useState<QueryTab>("facts");
  const [query, setQuery] = useState(initialSearch?.query ?? "");
  const started = useRef(false);
  const [groupId, setGroupId] = useState(initialSearch?.groupId ?? settings?.groupId ?? "main");
  const [limit, setLimit] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [facts, setFacts] = useState<MemoryFact[] | null>(null);
  const [nodes, setNodes] = useState<MemoryNode[] | null>(null);
  const [episodes, setEpisodes] = useState<MemoryEpisode[] | null>(null);
  const [asOf, setAsOf] = useState<AsOfSelection>(EMPTY_AS_OF);
  const [showTools, setShowTools] = useState<"none" | "asof" | "saved" | "evidence">("none");
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markedIds, setMarkedIds] = useState<Record<string, true>>({});
  const [lastMeta, setLastMeta] = useState<Record<QueryTab, LastSearchMeta | null>>({
    facts: null,
    nodes: null,
    episodes: null,
  });

  useEffect(() => {
    const next = settings?.groupId;
    if (!next || initialSearch) return;
    setGroupId((current) => (current === "main" ? next : current));
  }, [settings?.groupId, initialSearch]);

  async function runSearch(params: { tab: QueryTab; query: string; groupId: string; limit: number }) {
    setError(null);
    const trimmedGroup = params.groupId.trim() || settings?.groupId || "main";
    if (params.tab !== "episodes" && !params.query.trim()) {
      setError("查询词不能是空的");
      return;
    }
    setBusy(true);
    try {
      if (params.tab === "facts") {
        const body = await api<{ facts: MemoryFact[] }>("/api/query/facts", {
          method: "POST",
          body: JSON.stringify({ query: params.query, groupId: trimmedGroup, limit: params.limit }),
        });
        setFacts(body.facts);
        setLastMeta((prev) => ({
          ...prev,
          facts: { tab: "facts", query: params.query.trim(), groupId: trimmedGroup, limit: params.limit },
        }));
      } else if (params.tab === "nodes") {
        const body = await api<{ nodes: MemoryNode[] }>("/api/query/nodes", {
          method: "POST",
          body: JSON.stringify({ query: params.query, groupId: trimmedGroup, limit: params.limit }),
        });
        setNodes(body.nodes);
        setLastMeta((prev) => ({
          ...prev,
          nodes: { tab: "nodes", query: params.query.trim(), groupId: trimmedGroup, limit: params.limit },
        }));
      } else {
        const body = await api<{ episodes: MemoryEpisode[] }>("/api/query/episodes", {
          method: "POST",
          body: JSON.stringify({ groupId: trimmedGroup, limit: params.limit }),
        });
        setEpisodes(body.episodes);
        setLastMeta((prev) => ({
          ...prev,
          episodes: { tab: "episodes", query: "", groupId: trimmedGroup, limit: params.limit },
        }));
      }
    } catch (caught) {
      if (params.tab === "facts") setFacts(null);
      else if (params.tab === "nodes") setNodes(null);
      else setEpisodes(null);
      setLastMeta((prev) => ({ ...prev, [params.tab]: null }));
      setError(caught instanceof Error ? caught.message : "查询失败");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!initialSearch || started.current) return;
    started.current = true;
    void runSearch({tab: "facts", query: initialSearch.query, groupId: initialSearch.groupId, limit: 10});
  }, [initialSearch]);

  async function markExpected(fact: MemoryFact) {
    const meta = lastMeta.facts;
    if (!meta) return;
    setMarkingId(fact.uuid);
    setError(null);
    try {
      await api("/api/retrieval-tests/expectations", {
        method: "POST",
        body: JSON.stringify({
          query: meta.query,
          groupId: meta.groupId,
          topK: meta.limit,
          uuid: fact.uuid,
          fact: fact.fact,
          name: fact.name,
        }),
      });
      setMarkedIds((prev) => ({ ...prev, [fact.uuid]: true }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能记入检索测试");
    } finally {
      setMarkingId(null);
    }
  }

  function openEntityTimeline(entity: TimelineEntityRef) {
    const knownNames = new Map<string, string>();
    for (const node of nodes ?? []) knownNames.set(node.uuid, node.name);
    if (entity.name.trim()) knownNames.set(entity.uuid, entity.name);
    onOpenTimeline({
      origin: "query",
      entity,
      facts: selectEntityTimelineFacts(
        (facts ?? []).map((fact) => reviewFactFromMemory(fact, knownNames)),
        entity.uuid,
        entity.groupId,
      ),
    });
  }

  function handleRerunSaved(saved: SavedQuery) {
    const nextAsOf: AsOfSelection = {
      asOfDate: saved.filters.asOfDate,
      phases: saved.filters.phases,
    };
    setAsOf(nextAsOf);
    if (saved.target === "graph") {
      onOpenGraph({
        kind: "search",
        query: saved.query,
        highlight: null,
        groupId: saved.groupId,
        limit: saved.limit,
        asOf: nextAsOf,
      });
      return;
    }
    setTab(saved.target);
    setQuery(saved.query);
    setGroupId(saved.groupId);
    setLimit(saved.limit);
    void runSearch({
      tab: saved.target,
      query: saved.query,
      groupId: saved.groupId,
      limit: saved.limit,
    });
  }

  const activeMeta = lastMeta[tab];
  const visibleFacts = useMemo(() => {
    if (!facts) return null;
    try {
      return filterFactsAsOf(facts, asOf.asOfDate, asOf.phases);
    } catch {
      return facts;
    }
  }, [facts, asOf.asOfDate, asOf.phases]);

  const count = error
    ? null
    : tab === "facts"
      ? visibleFacts?.length
      : tab === "nodes"
        ? nodes?.length
        : episodes?.length;

  const cutoffDate = useMemo(() => {
    if (!asOf.asOfDate) return null;
    try {
      return asOfCutoff(asOf.asOfDate);
    } catch {
      return null;
    }
  }, [asOf.asOfDate]);

  const now = new Date();

  return (
    <section className="page">
      <div className="page-head">
        <h2>查询</h2>
        <p>查找事实、节点和近期原文。从结果可打开图谱，核对来源。</p>
      </div>

      <div className="query-top-row">
        <div className="tabs" role="tablist">
          {(
            [
              ["facts", "事实"],
              ["nodes", "节点"],
              ["episodes", "近期片段"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? "tab is-active" : "tab"}
              onClick={() => {
                setError(null);
                setTab(id);
                setLimit((current) => Math.min(current, id === "nodes" ? 50 : id === "episodes" ? 30 : 80));
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="button-row">
          <button
            type="button"
            className={showTools === "asof" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
            onClick={() => setShowTools((prev) => (prev === "asof" ? "none" : "asof"))}
          >
            {asOf.asOfDate ? `截至 ${asOf.asOfDate}` : "截至某日"}
          </button>
          <button
            type="button"
            className={showTools === "saved" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
            onClick={() => setShowTools((prev) => (prev === "saved" ? "none" : "saved"))}
          >
            收藏查询
          </button>
          <button
            type="button"
            className={showTools === "evidence" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
            onClick={() => setShowTools((prev) => (prev === "evidence" ? "none" : "evidence"))}
          >
            复制证据
          </button>
        </div>
      </div>

      <form
        className="card query-bar"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch({ tab, query, groupId, limit });
        }}
      >
        {tab === "episodes" ? null : (
          <label className="query-field query-field-grow">
            <span>查询词</span>
            <input
              aria-label="查询词"
              value={query}
              placeholder={tab === "facts" ? "输入关键字搜索事实，例如：Relate、回环" : "输入关键字搜索节点"}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        <label className="query-field query-field-group">
          <span>分组</span>
          <input aria-label="分组" value={groupId} onChange={(event) => setGroupId(event.target.value)} />
        </label>
        <label className="query-field query-field-limit">
          <span>条数</span>
          <input
            aria-label="条数"
            type="number"
            min={1}
            max={tab === "nodes" ? 50 : tab === "episodes" ? 30 : 80}
            value={limit}
            onChange={(event) => setLimit(Number(event.target.value))}
          />
        </label>
        <div className="query-submit">
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "搜索中…" : tab === "episodes" ? "读取片段" : "搜索"}
          </button>
        </div>
      </form>

      {showTools === "asof" ? (
        <AsOfDateControl value={asOf} onChange={setAsOf} facts={facts ?? undefined} />
      ) : null}
      {showTools === "saved" ? (
        <SavedQueryList
          draft={{
            target: tab,
            query,
            groupId: groupId.trim() || settings?.groupId || "main",
            limit,
            filters: { asOfDate: asOf.asOfDate, phases: asOf.phases },
          }}
          onRerun={handleRerunSaved}
        />
      ) : null}
      {showTools === "evidence" ? (
        <CopyEvidenceButton
          facts={visibleFacts ?? undefined}
          episodes={episodes ?? undefined}
          asOfDate={asOf.asOfDate}
          query={activeMeta?.query ?? query}
          groupId={activeMeta?.groupId ?? groupId}
        />
      ) : null}

      {error ? <div className="banner banner-danger">{error}</div> : null}

      {count != null && activeMeta ? (
        <div className="result-summary">
          <span>
            在分组 <strong className="mono-inline">{activeMeta.groupId}</strong> 中找到 <strong>{count}</strong> 条
            {tab === "facts" ? "事实" : tab === "nodes" ? "节点" : "片段"}
            {tab === "facts" && asOf.asOfDate && facts && visibleFacts && visibleFacts.length !== facts.length
              ? `（原始 ${facts.length} 条，已按截至 ${asOf.asOfDate} 筛选）`
              : "。"}
          </span>
          {tab === "facts" && facts?.length === 0 && initialSearch?.fromWrite &&
            activeMeta.query === initialSearch.query && activeMeta.groupId === initialSearch.groupId && (
              <p role="status">这条记忆已提交，索引可能还在处理。稍后点「搜索」重查即可。</p>
            )}
          {tab !== "episodes" && activeMeta.query ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                onOpenGraph({
                  kind: "search",
                  query: activeMeta.query,
                  highlight: null,
                  groupId: activeMeta.groupId,
                  sourceTab: activeMeta.tab,
                  limit: activeMeta.limit,
                  asOf: asOf.asOfDate ? asOf : undefined,
                })
              }
            >
              在图谱中查看这次搜索
            </button>
          ) : null}
          {tab === "facts" && facts && facts.length > 0 ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              title="把这次事实查询结果交给待核对，不再发一次查询"
              onClick={() => onOpenReview({ origin: "query", facts: facts.map((fact) => reviewFactFromMemory(fact)) })}
            >
              待核对这些事实
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="results">
        {tab === "facts"
          ? (visibleFacts ?? []).map((fact) => {
              const state = cutoffDate ? phaseOfFact(fact, cutoffDate) : getTemporalState(fact.valid_at, fact.invalid_at, now);
              const stateLabel = cutoffDate ? AS_OF_LABEL[state] : TEMPORAL_STATE_LABEL[state];
              const jumpGroup = activeMeta?.groupId ?? (groupId.trim() || fact.group_id);
              const isCorrecting = correctingId === fact.uuid;
              return (
                <article key={fact.uuid} className="result">
                  <div className="result-head">
                    <div className="badge-row">
                      <span className={`state-pill state-${state}`}>{stateLabel}</span>
                      <span className="tag-pill">{fact.name}</span>
                      <span className="tag-pill tag-muted">分组 {fact.group_id}</span>
                      <span className="tag-pill tag-muted">来源 {fact.episodes.length} 条</span>
                    </div>
                  </div>
                  <h3>{fact.fact}</h3>
                  <p className="meta">
                    有效自 {formatBeijing(fact.valid_at)}
                    {fact.invalid_at ? ` · 失效于 ${formatBeijing(fact.invalid_at)}` : ""}
                  </p>
                  <div className="result-foot">
                    <span className="mono">{fact.uuid}</span>
                    <div className="button-row">
                      <CorrectionLaunchButton
                        onLaunch={() => setCorrectingId((cur) => (cur === fact.uuid ? null : fact.uuid))}
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() =>
                          onOpenGraph({
                            kind: "fact",
                            query: activeMeta?.query || fact.fact,
                            highlight: fact.uuid,
                            groupId: jumpGroup,
                            sourceTab: "facts",
                            limit: activeMeta?.limit ?? limit,
                            asOf: asOf.asOfDate ? asOf : undefined,
                            fact,
                          })
                        }
                      >
                        在图谱中查看
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title="用这次已加载的事实，包括已失效的关系"
                        onClick={() =>
                          openEntityTimeline({
                            uuid: fact.source_node_uuid,
                            name: "",
                            groupId: jumpGroup,
                            labels: [],
                          })
                        }
                      >
                        出发实体时间线
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title="用这次已加载的事实，包括已失效的关系"
                        onClick={() =>
                          openEntityTimeline({
                            uuid: fact.target_node_uuid,
                            name: "",
                            groupId: jumpGroup,
                            labels: [],
                          })
                        }
                      >
                        目标实体时间线
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={markingId === fact.uuid || !activeMeta}
                        onClick={() => void markExpected(fact)}
                      >
                        {markingId === fact.uuid ? "保存中…" : markedIds[fact.uuid] ? "已设为预期" : "设为预期命中"}
                      </button>
                    </div>
                  </div>
                  {isCorrecting ? (
                    <CorrectionForm
                      target={{
                        uuid: fact.uuid,
                        name: fact.name,
                        fact: fact.fact,
                        groupId: fact.group_id || jumpGroup,
                        validAt: fact.valid_at,
                        invalidAt: fact.invalid_at,
                      }}
                      onCancel={() => setCorrectingId(null)}
                    />
                  ) : null}
                </article>
              );
            })
          : null}

        {tab === "nodes"
          ? (nodes ?? []).map((node) => {
              const jumpGroup = activeMeta?.groupId ?? (groupId.trim() || node.group_id);
              return (
                <article key={node.uuid} className="result">
                  <div className="result-head">
                    <div className="badge-row">
                      {(node.labels.length > 0 ? node.labels : ["Entity"]).map((label) => (
                        <span key={label} className="tag-pill">
                          <span className="swatch" style={{ background: colorFor([label]) }} />
                          {label}
                        </span>
                      ))}
                      <span className="tag-pill tag-muted">分组 {node.group_id}</span>
                    </div>
                  </div>
                  <h3>{node.name}</h3>
                  <p className="meta">创建于 {formatBeijing(node.created_at)}</p>
                  {node.summary ? <p className="result-body">{node.summary}</p> : null}
                  <div className="result-foot">
                    <span className="mono">{node.uuid}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        onOpenGraph({
                          kind: "node",
                          query: activeMeta?.query || node.name,
                          highlight: node.uuid,
                          groupId: jumpGroup,
                          sourceTab: "nodes",
                          limit: activeMeta?.limit ?? limit,
                          node,
                        })
                      }
                    >
                      在图谱中查看
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      title="用已经加载的事实打开这个实体的时间线，缺的关系再由图谱接口补一次"
                      onClick={() =>
                        openEntityTimeline({
                          uuid: node.uuid,
                          name: node.name,
                          groupId: jumpGroup,
                          labels: node.labels,
                        })
                      }
                    >
                      查看时间线
                    </button>
                  </div>
                </article>
              );
            })
          : null}

        {tab === "episodes"
          ? (episodes ?? []).map((episode, index) => {
              const jumpGroup = activeMeta?.groupId ?? (groupId.trim() || episode.group_id);
              return (
                <article key={episode.uuid} className="result">
                  <div className="result-head">
                    <div className="badge-row">
                      <span className="tag-pill">#{index + 1}</span>
                      <span className="tag-pill">{episode.source || "text"}</span>
                      <span className="tag-pill tag-muted">{episode.source_description || "无来源说明"}</span>
                      <span className="tag-pill tag-muted">分组 {episode.group_id}</span>
                    </div>
                  </div>
                  <h3>{episode.name}</h3>
                  <p className="meta">{formatBeijing(episode.created_at)}</p>
                  <p className="result-body">{episode.content}</p>
                  <div className="result-foot">
                    <span className="mono">{episode.uuid}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        onOpenGraph({
                          kind: "episode",
                          query: "",
                          episodeName: episode.name,
                          highlight: episode.uuid,
                          groupId: jumpGroup,
                          sourceTab: "episodes",
                          limit: activeMeta?.limit ?? limit,
                          episode,
                        })
                      }
                    >
                      在图谱中查看
                    </button>
                  </div>
                </article>
              );
            })
          : null}
      </div>
    </section>
  );
}
