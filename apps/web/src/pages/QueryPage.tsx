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
import type { GraphIntent, QueryTab } from "../intent";
import {
  AsOfDateControl,
  CopyEvidenceButton,
  EMPTY_AS_OF,
  SavedQueryList,
  type AsOfSelection,
} from "../p2";
import { evidenceEpisodes, planSavedReplay, projectFacts, syncSelection } from "../p2/viewState";
import { beginQuerySearch, nextQueryBinding, queryResponseCurrent } from "./querySession";
import { CorrectionForm, CorrectionLaunchButton } from "../receipts";
import type { ReviewHandoff } from "../review/handoff";
import type { TimelineEntityRef, TimelineHandoff } from "../timeline/handoff";
import { getTemporalState, TEMPORAL_STATE_LABEL } from "../temporal";
import { Button, Feedback, SelectableList, StatusLabel, statusToneForPhase, Workspace } from "../ui";

interface LastSearchMeta {
  tab: QueryTab;
  query: string;
  groupId: string;
  limit: number;
}

interface EpisodeTrace {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
}

type TraceResult = { fact: MemoryFact } & (
  | { state: "ready"; data: EpisodeTrace; error: null }
  | { state: "error"; data: null; error: string }
);

export function QueryPage({
  settings,
  active = true,
  focusRequest = null,
  onOpenGraph,
  onOpenReview,
  onOpenTimeline,
}: {
  settings: Settings | null;
  /** 离开查询页时仍挂着，结果只留在这次会话的内存里。 */
  active?: boolean;
  focusRequest?: { nonce: number; target: "heading" | "query" | "selection" } | null;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
  onOpenReview: (handoff: ReviewHandoff) => void;
  onOpenTimeline: (handoff: TimelineHandoff) => void;
}) {
  const [tab, setTab] = useState<QueryTab>("facts");
  const [query, setQuery] = useState("");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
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
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [traceResult, setTraceResult] = useState<TraceResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [bound, setBound] = useState({ key: "", generation: 0 });
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const keywordRef = useRef<HTMLInputElement>(null);
  const mode = settings?.mode ?? null;
  const effectiveGroup = groupId.trim() || settings?.groupId || "main";
  const binding = nextQueryBinding(bound, { mode, groupId: effectiveGroup });
  if (binding.key !== bound.key || binding.generation !== bound.generation) {
    setBound({ key: binding.key, generation: binding.generation });
    if (binding.voidResults) {
      setFacts(null);
      setNodes(null);
      setEpisodes(null);
      setLastMeta({ facts: null, nodes: null, episodes: null });
      setSelectedKey(null);
      setDetailOpen(false);
      setError(null);
      setTraceResult(null);
      setBusy(false);
      setCopied(null);
      setCorrectingId(null);
      setMarkingId(null);
    }
  }
  const scopeRef = useRef({ mode, groupId: effectiveGroup, generation: binding.generation });
  scopeRef.current = { mode, groupId: effectiveGroup, generation: binding.generation };
  const shownFacts = binding.voidResults ? null : facts;
  const shownNodes = binding.voidResults ? null : nodes;
  const shownEpisodes = binding.voidResults ? null : episodes;
  const shownMeta = binding.voidResults ? { facts: null, nodes: null, episodes: null } : lastMeta;
  const shownBusy = binding.voidResults ? false : busy;
  const shownError = binding.voidResults ? null : error;

  useEffect(() => {
    const next = settings?.groupId;
    if (!next) return;
    setGroupId((current) => (current === "main" ? next : current));
  }, [settings?.groupId]);

  useEffect(() => {
    if (!active || !focusRequest) return;
    const frame = window.requestAnimationFrame(() => {
      if (focusRequest.target === "query" && keywordRef.current) {
        keywordRef.current.focus();
        return;
      }
      if (focusRequest.target === "selection") {
        const selected = sectionRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
        if (selected) {
          selected.focus();
          return;
        }
      }
      headingRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, focusRequest]);

  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (showTools !== "none") {
        setShowTools("none");
        return;
      }
      setDetailOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, showTools]);

  async function runSearch(params: { tab: QueryTab; query: string; groupId: string; limit: number }) {
    const trimmedGroup = params.groupId.trim() || settings?.groupId || "main";
    if (!settings?.mode) {
      setError("正在读取连接模式，请稍后再搜索");
      return;
    }
    if (params.tab !== "episodes" && !params.query.trim()) {
      setError("查询词不能是空的");
      return;
    }
    const started = beginQuerySearch(scopeRef.current.generation, { mode: settings.mode, groupId: trimmedGroup });
    scopeRef.current = { mode: settings.mode, groupId: trimmedGroup, generation: started.stamp.generation };
    setBound(started.binding);
    setGroupId(trimmedGroup);
    setError(null);
    setBusy(true);
    const stamp = started.stamp;
    try {
      if (params.tab === "facts") {
        const body = await api<{ facts: MemoryFact[] }>("/api/query/facts", {
          method: "POST",
          body: JSON.stringify({ query: params.query, groupId: trimmedGroup, limit: params.limit }),
        });
        if (!queryResponseCurrent(stamp, scopeRef.current)) return;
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
        if (!queryResponseCurrent(stamp, scopeRef.current)) return;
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
        if (!queryResponseCurrent(stamp, scopeRef.current)) return;
        setEpisodes(body.episodes);
        setLastMeta((prev) => ({
          ...prev,
          episodes: { tab: "episodes", query: "", groupId: trimmedGroup, limit: params.limit },
        }));
      }
    } catch (caught) {
      if (!queryResponseCurrent(stamp, scopeRef.current)) return;
      if (params.tab === "facts") setFacts(null);
      else if (params.tab === "nodes") setNodes(null);
      else setEpisodes(null);
      setLastMeta((prev) => ({ ...prev, [params.tab]: null }));
      setError(caught instanceof Error ? caught.message : "查询失败");
    } finally {
      if (queryResponseCurrent(stamp, scopeRef.current)) setBusy(false);
    }
  }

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
    let plan;
    try {
      plan = planSavedReplay(saved);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法重跑收藏");
      return;
    }
    if (plan.saved.target === "graph") {
      onOpenGraph({
        kind: "search",
        query: plan.request.query,
        highlight: null,
        groupId: plan.request.groupId,
        limit: plan.request.limit,
        asOf: plan.view.asOf,
        showInactive: plan.view.showInactive,
        disabledLabels: plan.view.disabledLabels,
        ...(plan.request.centerNodeUuid ? { centerNodeUuid: plan.request.centerNodeUuid } : {}),
      });
      return;
    }
    const target = plan.saved.target;
    const meta = lastMeta[target];
    const requestChanged =
      !meta ||
      meta.query !== plan.request.query ||
      meta.groupId !== plan.request.groupId ||
      meta.limit !== plan.request.limit;
    setError(null);
    setAsOf(plan.view.asOf);
    setTab(target);
    setQuery(plan.request.query);
    setGroupId(plan.request.groupId);
    setLimit(plan.request.limit);
    setDetailOpen(false);
    if (requestChanged) {
      setBusy(true);
      if (target === "facts") setFacts(null);
      else if (target === "nodes") setNodes(null);
      else setEpisodes(null);
      setLastMeta((prev) => ({ ...prev, [target]: null }));
    }
    void runSearch({
      tab: target,
      query: plan.request.query,
      groupId: plan.request.groupId,
      limit: plan.request.limit,
    });
  }

  function selectItem(uuid: string) {
    setSelectedKey(uuid);
    setDetailOpen(true);
    setCopied(null);
  }

  async function copyUuid(uuid: string) {
    try {
      await navigator.clipboard.writeText(uuid);
      setCopied(uuid);
    } catch {
      setCopied("");
    }
  }

  const activeMeta = shownMeta[tab];
  const factMeta = shownMeta.facts;
  const visibleFacts = useMemo(() => {
    if (!shownFacts) return null;
    if (!factMeta) return shownFacts;
    return projectFacts(
      shownFacts,
      {
        query: factMeta.query,
        groupId: factMeta.groupId,
        limit: factMeta.limit,
        view: { asOf, showInactive: false, disabledLabels: [] },
      },
      filterFactsAsOf,
    );
  }, [asOf, factMeta, shownFacts]);

  const activeItems: Array<MemoryFact | MemoryNode | MemoryEpisode> =
    tab === "facts" ? (visibleFacts ?? []) : tab === "nodes" ? (shownNodes ?? []) : (shownEpisodes ?? []);
  const selectedId = syncSelection(
    selectedKey,
    activeItems.map((item) => item.uuid),
  );
  if (selectedId !== selectedKey) setSelectedKey(selectedId);

  const selectedFact = tab === "facts" ? ((visibleFacts ?? []).find((item) => item.uuid === selectedId) ?? null) : null;

  useEffect(() => {
    if (!selectedFact) return;
    const fact = selectedFact;
    if (fact.episodes.length === 0) {
      setTraceResult({
        fact,
        state: "ready",
        data: { episodes: [], missing: [], rangeNote: "这条事实没有来源 UUID。" },
        error: null,
      });
      return;
    }
    const controller = new AbortController();
    void api<EpisodeTrace>("/api/episodes/trace", {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({ groupId: fact.group_id, uuids: fact.episodes }),
    }).then(
      (data) => {
        if (controller.signal.aborted) return;
        setTraceResult({ fact, state: "ready", data, error: null });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        setTraceResult({
          fact,
          state: "error",
          data: null,
          error: caught instanceof Error ? caught.message : "来源读取失败",
        });
      },
    );
    return () => controller.abort();
  }, [selectedFact]);

  const currentTrace = traceResult?.fact === selectedFact ? traceResult : null;

  const count = shownError ? null : activeItems.length;
  const cutoffDate = useMemo(() => {
    if (!asOf.asOfDate) return null;
    try {
      return asOfCutoff(asOf.asOfDate);
    } catch {
      return null;
    }
  }, [asOf.asOfDate]);
  const now = new Date();
  const counts: Record<QueryTab, number | null> = {
    facts: visibleFacts ? visibleFacts.length : null,
    nodes: shownNodes ? shownNodes.length : null,
    episodes: shownEpisodes ? shownEpisodes.length : null,
  };

  const selectedNode = tab === "nodes" ? ((shownNodes ?? []).find((item) => item.uuid === selectedId) ?? null) : null;
  const selectedEpisode = tab === "episodes" ? ((shownEpisodes ?? []).find((item) => item.uuid === selectedId) ?? null) : null;
  const factEpisodes = selectedFact
    ? mergeEpisodes(
        currentTrace?.state === "ready" ? currentTrace.data.episodes : [],
        evidenceEpisodes(shownEpisodes ?? [], selectedFact.episodes),
      )
    : [];

  return (
    <section className="page" ref={sectionRef} hidden={active ? undefined : true}>
      <div className="page-head">
        <h2 tabIndex={-1} ref={headingRef}>查询</h2>
        <p>搜索事实或节点，也可按分组读取近期片段。选中结果后查看证据。</p>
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
                setDetailOpen(false);
                setLimit((current) => Math.min(current, id === "nodes" ? 50 : id === "episodes" ? 30 : 80));
              }}
            >
              {label}
              {counts[id] != null ? <span className="tab-count">{counts[id]}</span> : null}
            </button>
          ))}
        </div>

        <div className="button-row">
          <Button
            variant="secondary"
            aria-pressed={showTools === "asof"}
            onClick={() => setShowTools((prev) => (prev === "asof" ? "none" : "asof"))}
          >
            {asOf.asOfDate ? `截至 ${asOf.asOfDate}` : "截至某日"}
          </Button>
          <Button
            variant="secondary"
            aria-pressed={showTools === "saved"}
            onClick={() => setShowTools((prev) => (prev === "saved" ? "none" : "saved"))}
          >
            收藏查询
          </Button>
          <Button
            variant="secondary"
            aria-pressed={showTools === "evidence"}
            onClick={() => setShowTools((prev) => (prev === "evidence" ? "none" : "evidence"))}
          >
            复制证据
          </Button>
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
              ref={keywordRef}
              aria-label="查询词"
              value={query}
              placeholder={tab === "facts" ? "输入关键字搜索事实" : "输入关键字搜索节点"}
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
          <Button type="submit" loading={shownBusy}>
            {shownBusy ? "搜索中…" : tab === "episodes" ? "读取片段" : "搜索"}
          </Button>
        </div>
      </form>

      {showTools === "asof" ? <AsOfDateControl value={asOf} onChange={setAsOf} facts={shownFacts ?? undefined} /> : null}
      {showTools === "saved" ? (
        <SavedQueryList
          draft={{
            target: tab,
            query: activeMeta ? activeMeta.query : tab === "episodes" ? "" : query,
            groupId: activeMeta?.groupId ?? (groupId.trim() || settings?.groupId || "main"),
            limit: activeMeta?.limit ?? limit,
            filters: { asOfDate: asOf.asOfDate, phases: asOf.phases },
          }}
          onRerun={handleRerunSaved}
        />
      ) : null}
      {showTools === "evidence" ? (
        <CopyEvidenceButton
          facts={visibleFacts ?? undefined}
          episodes={evidenceEpisodes(shownEpisodes ?? [], (visibleFacts ?? []).flatMap((fact) => fact.episodes))}
          asOfDate={asOf.asOfDate}
          query={factMeta?.query ?? ""}
          groupId={factMeta?.groupId ?? ""}
        />
      ) : null}

      {shownError ? (
        <Feedback tone="error" title="请求失败">
          {shownError}
        </Feedback>
      ) : null}

      {!shownError && shownBusy && activeItems.length === 0 ? (
        <Feedback tone="loading" title={tab === "episodes" ? "正在读取片段" : "正在搜索"} />
      ) : null}
      {!shownError && !shownBusy && !activeMeta ? (
        <Feedback tone="empty" title="还没有查询">
          输入查询词后搜索。近期片段可以直接按分组读取。
        </Feedback>
      ) : null}
      {!shownError && activeMeta && count === 0 ? (
        <Feedback tone="empty" title="没有结果">
          {tab === "facts" && shownFacts && shownFacts.length > 0
            ? `这次已加载 ${shownFacts.length} 条，没有留在当前截至日期和时间状态中。换日期或勾选状态不会重新请求 MCP。`
            : "换一个查询词、分组或截至日期后再搜。"}
        </Feedback>
      ) : null}

      {count != null && activeMeta && count > 0 ? (
        <div className="result-summary">
          <span>
            在分组 <strong className="mono-inline">{activeMeta.groupId}</strong> 中找到 <strong>{count}</strong> 条
            {tab === "facts" ? "事实" : tab === "nodes" ? "节点" : "片段"}
            {tab === "facts" && asOf.asOfDate && shownFacts && visibleFacts
              ? `。截至 ${asOf.asOfDate}（北京时间该日结束）只筛选这次已加载的 ${shownFacts.length} 条，当前显示 ${visibleFacts.length} 条，不会再请求 MCP。`
              : "。"}
          </span>
          {tab !== "episodes" && activeMeta.query ? (
            <Button
              variant="secondary"
              onClick={() =>
                onOpenGraph({
                  kind: "search",
                  query: activeMeta.query,
                  highlight: null,
                  groupId: activeMeta.groupId,
                  sourceTab: activeMeta.tab,
                  limit: activeMeta.limit,
                  asOf,
                })
              }
            >
              在图谱中查看这次搜索
            </Button>
          ) : null}
          {tab === "facts" && shownFacts && shownFacts.length > 0 ? (
            <Button
              variant="secondary"
              title="把这次事实查询结果交给待核对，不再发一次查询"
              onClick={() => onOpenReview({ origin: "query", facts: shownFacts.map((fact) => reviewFactFromMemory(fact)) })}
            >
              待核对这些事实
            </Button>
          ) : null}
        </div>
      ) : null}

      {activeItems.length > 0 ? (
        <Workspace
          listLabel="查询结果"
          detailLabel="证据"
          listTitle="结果"
          detailTitle="证据"
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <SelectableList
              items={activeItems}
              getKey={(item) => item.uuid}
              selectedKey={selectedId}
              onSelect={(item) => selectItem(item.uuid)}
              label={tab === "facts" ? "事实" : tab === "nodes" ? "节点" : "近期片段"}
              renderItem={(item) =>
                tab === "facts" ? (
                  <FactRow fact={item as MemoryFact} cutoffDate={cutoffDate} now={now} />
                ) : tab === "nodes" ? (
                  <NodeRow node={item as MemoryNode} />
                ) : (
                  <EpisodeRow episode={item as MemoryEpisode} />
                )
              }
            />
          }
          detail={
            selectedFact ? (
              <FactDetail
                fact={selectedFact}
                cutoffDate={cutoffDate}
                now={now}
                jumpGroup={factMeta?.groupId || selectedFact.group_id}
                query={factMeta?.query ?? ""}
                asOfDate={asOf.asOfDate}
                episodes={factEpisodes}
                correcting={correctingId === selectedFact.uuid}
                marking={markingId === selectedFact.uuid}
                marked={Boolean(markedIds[selectedFact.uuid])}
                canMark={Boolean(factMeta)}
                trace={currentTrace?.data ?? null}
                traceState={currentTrace?.state ?? "loading"}
                traceError={currentTrace?.error ?? null}
                copied={copied}
                onCopy={(uuid) => void copyUuid(uuid)}
                onCorrect={() => setCorrectingId((current) => (current === selectedFact.uuid ? null : selectedFact.uuid))}
                onCancelCorrect={() => setCorrectingId(null)}
                onGraph={() =>
                  onOpenGraph({
                    kind: "fact",
                    query: factMeta?.query || selectedFact.fact,
                    highlight: selectedFact.uuid,
                    groupId: factMeta?.groupId || selectedFact.group_id,
                    sourceTab: "facts",
                    limit: factMeta?.limit ?? limit,
                    asOf,
                    fact: selectedFact,
                  })
                }
                onSourceTimeline={() =>
                  openEntityTimeline({
                    uuid: selectedFact.source_node_uuid,
                    name: "",
                    groupId: factMeta?.groupId || selectedFact.group_id,
                    labels: [],
                  })
                }
                onTargetTimeline={() =>
                  openEntityTimeline({
                    uuid: selectedFact.target_node_uuid,
                    name: "",
                    groupId: factMeta?.groupId || selectedFact.group_id,
                    labels: [],
                  })
                }
                onMark={() => void markExpected(selectedFact)}
              />
            ) : selectedNode ? (
              <NodeDetail
                node={selectedNode}
                copied={copied}
                onCopy={(uuid) => void copyUuid(uuid)}
                onGraph={() =>
                  onOpenGraph({
                    kind: "node",
                    query: activeMeta?.query || selectedNode.name,
                    highlight: selectedNode.uuid,
                    groupId: activeMeta?.groupId || selectedNode.group_id,
                    sourceTab: "nodes",
                    limit: activeMeta?.limit ?? limit,
                    node: selectedNode,
                  })
                }
                onTimeline={() =>
                  openEntityTimeline({
                    uuid: selectedNode.uuid,
                    name: selectedNode.name,
                    groupId: activeMeta?.groupId || selectedNode.group_id,
                    labels: selectedNode.labels,
                  })
                }
              />
            ) : selectedEpisode ? (
              <EpisodeDetail
                episode={selectedEpisode}
                copied={copied}
                onCopy={(uuid) => void copyUuid(uuid)}
                onGraph={() =>
                  onOpenGraph({
                    kind: "episode",
                    query: "",
                    episodeName: selectedEpisode.name,
                    highlight: selectedEpisode.uuid,
                    groupId: activeMeta?.groupId || selectedEpisode.group_id,
                    sourceTab: "episodes",
                    limit: activeMeta?.limit ?? limit,
                    episode: selectedEpisode,
                  })
                }
              />
            ) : (
              <Feedback tone="empty" title="还没有选中">
                在左侧列表选择一条。
              </Feedback>
            )
          }
        />
      ) : null}
    </section>
  );
}

function FactRow({ fact, cutoffDate, now }: { fact: MemoryFact; cutoffDate: Date | null; now: Date }) {
  const state = cutoffDate ? phaseOfFact(fact, cutoffDate) : getTemporalState(fact.valid_at, fact.invalid_at, now);
  const stateLabel = cutoffDate ? AS_OF_LABEL[state] : TEMPORAL_STATE_LABEL[state];
  return (
    <>
      <span className="ui-row-title">{fact.fact}</span>
      <span className="ui-row-meta">
        <StatusLabel tone={statusToneForPhase(state)}>{stateLabel}</StatusLabel>
        <span>{fact.group_id}</span>
        <span className="ui-mono">{formatBeijing(fact.valid_at)}</span>
      </span>
    </>
  );
}

function NodeRow({ node }: { node: MemoryNode }) {
  return (
    <>
      <span className="ui-row-title">{node.name}</span>
      <span className="ui-row-meta">
        <StatusLabel tone="neutral">{node.labels[0] || "节点"}</StatusLabel>
        <span>{node.group_id}</span>
        <span className="ui-mono">{formatBeijing(node.created_at)}</span>
      </span>
    </>
  );
}

function EpisodeRow({ episode }: { episode: MemoryEpisode }) {
  return (
    <>
      <span className="ui-row-title">{episode.name}</span>
      <span className="ui-row-meta">
        <StatusLabel tone="neutral">{episode.source || "片段"}</StatusLabel>
        <span>{episode.group_id}</span>
        <span className="ui-mono">{formatBeijing(episode.created_at)}</span>
      </span>
    </>
  );
}

function UuidLine({ uuid, copied, onCopy }: { uuid: string; copied: string | null; onCopy: (uuid: string) => void }) {
  return (
    <div className="button-row">
      <span className="ui-mono">{uuid}</span>
      <Button variant="text" onClick={() => onCopy(uuid)}>
        {copied === uuid ? "已复制" : copied === "" ? "剪贴板不可用" : "复制 UUID"}
      </Button>
    </div>
  );
}

function mergeEpisodes(primary: MemoryEpisode[], extra: MemoryEpisode[]): MemoryEpisode[] {
  const map = new Map<string, MemoryEpisode>();
  for (const episode of extra) map.set(episode.uuid, episode);
  for (const episode of primary) map.set(episode.uuid, episode);
  return [...map.values()];
}

function FactDetail({
  fact,
  cutoffDate,
  now,
  jumpGroup,
  query,
  asOfDate,
  episodes,
  correcting,
  marking,
  marked,
  canMark,
  trace,
  traceState,
  traceError,
  copied,
  onCopy,
  onCorrect,
  onCancelCorrect,
  onGraph,
  onSourceTimeline,
  onTargetTimeline,
  onMark,
}: {
  fact: MemoryFact;
  cutoffDate: Date | null;
  now: Date;
  jumpGroup: string;
  query: string;
  asOfDate: string | null;
  episodes: MemoryEpisode[];
  correcting: boolean;
  marking: boolean;
  marked: boolean;
  canMark: boolean;
  trace: EpisodeTrace | null;
  traceState: "idle" | "loading" | "ready" | "error";
  traceError: string | null;
  copied: string | null;
  onCopy: (uuid: string) => void;
  onCorrect: () => void;
  onCancelCorrect: () => void;
  onGraph: () => void;
  onSourceTimeline: () => void;
  onTargetTimeline: () => void;
  onMark: () => void;
}) {
  const state = cutoffDate ? phaseOfFact(fact, cutoffDate) : getTemporalState(fact.valid_at, fact.invalid_at, now);
  const stateLabel = cutoffDate ? AS_OF_LABEL[state] : TEMPORAL_STATE_LABEL[state];
  return (
    <div>
      <div className="badge-row">
        <StatusLabel tone={statusToneForPhase(state)}>{stateLabel}</StatusLabel>
        <span className="ui-meta">{fact.name}</span>
      </div>
      <h3 className="ui-section-title ui-follow">{fact.fact}</h3>
      <dl className="ui-definition">
        <dt>分组</dt>
        <dd>{fact.group_id}</dd>
        <dt>生效</dt>
        <dd className="ui-mono">{formatBeijing(fact.valid_at)}</dd>
        <dt>失效</dt>
        <dd className="ui-mono">{formatBeijing(fact.invalid_at)}</dd>
      </dl>
      <UuidLine uuid={fact.uuid} copied={copied} onCopy={onCopy} />
      <div className="button-row ui-follow">
        <Button onClick={onGraph}>在图谱中查看</Button>
        <CorrectionLaunchButton onLaunch={onCorrect} />
        <Button variant="secondary" title="用这次已加载的事实，包括已失效的关系" onClick={onSourceTimeline}>
          出发实体时间线
        </Button>
        <Button variant="secondary" title="用这次已加载的事实，包括已失效的关系" onClick={onTargetTimeline}>
          目标实体时间线
        </Button>
        <Button variant="text" disabled={marking || !canMark} onClick={onMark}>
          {marking ? "保存中…" : marked ? "已设为预期" : "设为预期命中"}
        </Button>
      </div>
      <CopyEvidenceButton
        variant="inline"
        facts={[fact]}
        episodes={episodes}
        asOfDate={asOfDate}
        query={query}
        groupId={fact.group_id || jumpGroup}
      />
      {correcting ? (
        <CorrectionForm
          target={{
            uuid: fact.uuid,
            name: fact.name,
            fact: fact.fact,
            groupId: fact.group_id || jumpGroup,
            validAt: fact.valid_at,
            invalidAt: fact.invalid_at,
          }}
          onCancel={onCancelCorrect}
        />
      ) : null}
      <SourceTrace trace={trace} traceState={traceState} traceError={traceError} copied={copied} onCopy={onCopy} />
      {traceState === "error" && fact.episodes.map((uuid) => (
        <UuidLine key={uuid} uuid={uuid} copied={copied} onCopy={onCopy} />
      ))}
    </div>
  );
}

function SourceTrace({
  trace,
  traceState,
  traceError,
  copied,
  onCopy,
}: {
  trace: EpisodeTrace | null;
  traceState: "idle" | "loading" | "ready" | "error";
  traceError: string | null;
  copied: string | null;
  onCopy: (uuid: string) => void;
}) {
  if (traceState === "loading") return <Feedback tone="loading" title="正在读取来源" />;
  if (traceState === "error") {
    return (
      <Feedback tone="unreadable" title="来源不可读">
        {traceError || "这次没有读到来源正文。"}
      </Feedback>
    );
  }
  if (!trace || traceState !== "ready") return null;
  return (
    <div className="ui-evidence-block">
      <p className="ui-section-title">来源</p>
      {trace.rangeNote ? <p className="ui-meta">{trace.rangeNote}</p> : null}
      {trace.episodes.map((episode) => (
        <div key={episode.uuid}>
          <p className="ui-meta">
            {episode.name || "来源"} · {episode.source_description || "无来源说明"}
          </p>
          {episode.content.trim() ? (
            <p className="ui-evidence-body">{episode.content}</p>
          ) : (
            <Feedback tone="unreadable" title="读不到来源正文">
              来源 UUID 仍保留。
            </Feedback>
          )}
          <UuidLine uuid={episode.uuid} copied={copied} onCopy={onCopy} />
        </div>
      ))}
      {trace.missing.map((uuid) => (
        <div key={uuid}>
          <Feedback tone="unreadable" title="来源不在可读范围">
            正文读不到，UUID 保留。
          </Feedback>
          <UuidLine uuid={uuid} copied={copied} onCopy={onCopy} />
        </div>
      ))}
    </div>
  );
}

function NodeDetail({
  node,
  copied,
  onCopy,
  onGraph,
  onTimeline,
}: {
  node: MemoryNode;
  copied: string | null;
  onCopy: (uuid: string) => void;
  onGraph: () => void;
  onTimeline: () => void;
}) {
  return (
    <div>
      <div className="badge-row">
        {(node.labels.length > 0 ? node.labels : ["Entity"]).map((label) => (
          <span key={label} className="tag-pill">
            <span className="swatch" style={{ background: colorFor([label]) }} />
            {label}
          </span>
        ))}
      </div>
      <h3 className="ui-section-title ui-follow">{node.name}</h3>
      {node.summary ? <p className="ui-evidence-body">{node.summary}</p> : null}
      <dl className="ui-definition">
        <dt>分组</dt>
        <dd>{node.group_id}</dd>
        <dt>创建</dt>
        <dd className="ui-mono">{formatBeijing(node.created_at)}</dd>
      </dl>
      <UuidLine uuid={node.uuid} copied={copied} onCopy={onCopy} />
      <div className="button-row ui-follow">
        <Button onClick={onGraph}>在图谱中查看</Button>
        <Button variant="secondary" title="用已经加载的事实打开这个实体的时间线，缺的关系再由图谱接口补一次" onClick={onTimeline}>
          查看时间线
        </Button>
      </div>
    </div>
  );
}

function EpisodeDetail({
  episode,
  copied,
  onCopy,
  onGraph,
}: {
  episode: MemoryEpisode;
  copied: string | null;
  onCopy: (uuid: string) => void;
  onGraph: () => void;
}) {
  return (
    <div>
      <div className="badge-row">
        <StatusLabel tone="neutral">{episode.source || "text"}</StatusLabel>
        <span className="ui-meta">{episode.source_description || "无来源说明"}</span>
      </div>
      <h3 className="ui-section-title ui-follow">{episode.name}</h3>
      <dl className="ui-definition">
        <dt>分组</dt>
        <dd>{episode.group_id}</dd>
        <dt>时间</dt>
        <dd className="ui-mono">{formatBeijing(episode.created_at)}</dd>
      </dl>
      {episode.content.trim() ? (
        <p className="ui-evidence-body">{episode.content}</p>
      ) : (
        <Feedback tone="unreadable" title="读不到来源正文">
          片段 UUID 仍保留。
        </Feedback>
      )}
      <UuidLine uuid={episode.uuid} copied={copied} onCopy={onCopy} />
      <div className="button-row ui-follow">
        <Button onClick={onGraph}>在图谱中查看</Button>
      </div>
    </div>
  );
}
