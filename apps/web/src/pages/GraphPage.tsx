import { useEffect, useMemo, useRef, useState } from "react";
import {
  AS_OF_LABEL,
  asOfCutoff,
  filterSubgraphAsOf,
  mergeSubgraphs,
  phaseOfLink,
  reviewFactFromLink,
  selectEntityTimelineFacts,
  type GraphFocus,
  type GraphLink,
  type GraphNode,
  type MemoryEpisode,
  type MemoryFact,
  type SavedQuery,
  type Settings,
  type Subgraph,
  type TemporalPhase,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { GraphCanvas, type CanvasLink, type FocusTarget } from "../graph/GraphCanvas";
import { colorFor, primaryLabel } from "../graph/colors";
import type { GraphIntent } from "../intent";
import { AsOfDateControl, CopyEvidenceButton, EMPTY_AS_OF, SavedQueryList, type AsOfSelection } from "../p2";
import {
  describeHiddenTarget,
  evidenceEpisodes,
  planSavedReplay,
  projectSubgraph,
  withPhase,
  type HiddenTarget,
} from "../p2/viewState";
import { CorrectionForm, CorrectionLaunchButton } from "../receipts";
import type { ReviewHandoff } from "../review/handoff";
import type { TimelineHandoff } from "../timeline/handoff";
import { classifyDrawnLink, getTemporalState, TEMPORAL_STATE_LABEL } from "../temporal";

type Selection = { kind: "node" | "link" | "episode"; id: string };

interface LoadedGraphRequest {
  query: string;
  groupId: string;
  limit: number;
  centerNodeUuid: string;
}

interface GraphFocusResponse {
  kind: GraphFocus["kind"];
  uuid: string;
  groupId: string;
  found: boolean;
  hiddenByDefault: boolean;
  episode: MemoryEpisode | null;
  rangeNote: string | null;
}

interface EpisodeTraceResponse {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
  facts: Array<MemoryFact & { temporal: TemporalPhase }>;
  nodes: Array<{ uuid: string; name: string; labels: string[] }>;
  provenanceNote: string;
}

const MANDATORY_NOTICE =
  "这是搜索结果和最近片段拼出来的子图，不是整张 Relate 图。没有只读 Cypher，也不能为了画全图再开一个数据库进程。";

const TAB_LABEL: Record<NonNullable<GraphIntent["sourceTab"]>, string> = {
  facts: "事实",
  nodes: "节点",
  episodes: "近期片段",
};

function extractExtraNotice(raw: string): string {
  return raw
    .replace(/^这是[^。]*?不是整张\s*Relate\s*图。没有只读\s*Cypher，也不能为了画全图再开一个数据库进程。/u, "")
    .trim();
}

export function GraphPage({
  settings,
  intent,
  onOpenReview,
  onOpenTimeline,
}: {
  settings: Settings | null;
  intent: GraphIntent | null;
  onOpenReview: (handoff: ReviewHandoff) => void;
  onOpenTimeline: (handoff: TimelineHandoff) => void;
}) {
  const [query, setQuery] = useState(intent?.query ?? "");
  const [groupId, setGroupId] = useState(intent?.groupId ?? settings?.groupId ?? "main");
  const [subgraph, setSubgraph] = useState<Subgraph | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [tracedEpisodes, setTracedEpisodes] = useState<Record<string, MemoryEpisode>>({});
  const [traceNote, setTraceNote] = useState<string | null>(null);
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [showInactive, setShowInactive] = useState(intent?.showInactive ?? false);
  const [asOf, setAsOf] = useState<AsOfSelection>(intent?.asOf ?? EMPTY_AS_OF);
  const [loaded, setLoaded] = useState<LoadedGraphRequest | null>(null);
  const [hideIntentNonce, setHideIntentNonce] = useState<number | null>(null);
  const [graphTool, setGraphTool] = useState<"none" | "asof" | "evidence" | "saved">("none");
  const [disabled, setDisabled] = useState<string[]>([]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [history, setHistory] = useState<Selection[]>([]);
  const [locate, setLocate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const focusRef = useRef<(target: FocusTarget) => void>(() => undefined);
  const pendingFocus = useRef<Selection | null>(null);
  const groupRef = useRef(groupId);
  const requestId = useRef(0);
  const highlightTimers = useRef<number[]>([]);
  groupRef.current = groupId;

  function clearTimers() {
    for (const timer of highlightTimers.current) window.clearTimeout(timer);
    highlightTimers.current = [];
  }

  function scheduleFocus(id: number, target: FocusTarget) {
    clearTimers();
    for (const delay of [720, 1150]) {
      const timer = window.setTimeout(() => {
        if (requestId.current === id) focusRef.current(target);
      }, delay);
      highlightTimers.current.push(timer);
    }
  }

  async function fetchGraph(params: {
    query: string;
    groupId: string;
    centerNodeUuid?: string;
    focus?: GraphFocus | null;
    limit?: number;
  }) {
    return api<{ subgraph: Subgraph; notice: string; focus?: GraphFocusResponse | null }>("/api/graph", {
      method: "POST",
      body: JSON.stringify({
        query: params.query,
        groupId: params.groupId,
        centerNodeUuid: params.centerNodeUuid ?? "",
        limit: Math.max(30, params.limit ?? 30),
        ...(params.focus ? { focus: params.focus } : {}),
      }),
    });
  }

  async function traceEpisodeIds(uuids: string[], nextGroup: string) {
    const clean = Array.from(new Set(uuids.filter((id) => id.trim())));
    if (clean.length === 0) return;
    try {
      const res = await api<EpisodeTraceResponse>("/api/episodes/trace", {
        method: "POST",
        body: JSON.stringify({ groupId: nextGroup, uuids: clean }),
      });
      if (res.episodes.length > 0) {
        setTracedEpisodes((prev) => {
          const next = { ...prev };
          for (const ep of res.episodes) next[ep.uuid] = ep;
          return next;
        });
      }
      if (res.missing.length > 0 && res.rangeNote) {
        setTraceNote(res.rangeNote);
      }
    } catch {
      // 溯源补充失败时不破坏已装配子图
    }
  }

  const defaultGroupKey = intent ? "" : (settings?.groupId ?? "");

  useEffect(() => {
    const id = ++requestId.current;
    let cancelled = false;
    const nextQuery = intent?.query ?? "";
    const nextGroup = intent ? intent.groupId : settings?.groupId || groupRef.current;
    const nextFocus: GraphFocus | null =
      intent && intent.highlight && intent.kind !== "search"
        ? { kind: intent.kind, uuid: intent.highlight }
        : null;

    setQuery(nextQuery);
    groupRef.current = nextGroup;
    setGroupId(nextGroup);
    const incomingAsOf = intent?.asOf ?? EMPTY_AS_OF;
    setAsOf(incomingAsOf);
    setShowInactive(intent?.showInactive ?? false);
    setDisabled(intent?.disabledLabels ?? []);
    setHideIntentNonce(null);
    setBusy(true);
    setError(null);
    setStatusNote(null);
    setTraceNote(null);
    setHistory([]);

    fetchGraph({
      query: nextQuery,
      groupId: nextGroup,
      focus: nextFocus,
      limit: intent?.limit ?? 30,
      centerNodeUuid: intent?.centerNodeUuid ?? "",
    })
      .then((body) => {
        if (cancelled || requestId.current !== id) return;
        setSubgraph(body.subgraph);
        setLoaded({
          query: nextQuery,
          groupId: nextGroup,
          limit: intent?.limit ?? 30,
          centerNodeUuid: intent?.centerNodeUuid ?? "",
        });
        const notes: string[] = [];
        const extra = extractExtraNotice(body.notice);
        if (extra) notes.push(extra);

        const highlight = intent?.highlight ?? null;
        const asOfActive = Boolean(incomingAsOf.asOfDate);
        if (intent?.kind === "episode" && highlight) {
          setSelected({ kind: "episode", id: highlight });
          void traceEpisodeIds([highlight], nextGroup);
          const relatedLink = body.subgraph.links.find((link) => link.episodes.includes(highlight));
          if (relatedLink) {
            if (!asOfActive && getTemporalState(relatedLink.validAt, relatedLink.invalidAt, new Date()) === "expired") {
              setShowInactive(true);
              notes.push("该片段关联的事实已失效，已自动打开「显示已失效边」。");
            }
            scheduleFocus(id, { kind: "link", id: relatedLink.id });
          } else {
            notes.push("这次加载的子图里没有挂到该片段的边。");
          }
        } else if (intent?.kind === "fact" && highlight) {
          const targetLink = body.subgraph.links.find((link) => link.id === highlight);
          if (targetLink) {
            if (
              !asOfActive &&
              (body.focus?.hiddenByDefault ||
                getTemporalState(targetLink.validAt, targetLink.invalidAt, new Date()) === "expired")
            ) {
              setShowInactive(true);
              notes.push("目标事实已失效，已自动打开「显示已失效边」并定位。");
            }
            setSelected({ kind: "link", id: highlight });
            if (targetLink.episodes.length > 0) void traceEpisodeIds(targetLink.episodes, nextGroup);
            scheduleFocus(id, { kind: "link", id: highlight });
          } else {
            notes.push("这次加载的子图里没有这条目标事实。");
          }
        } else if (intent?.kind === "node" && highlight) {
          if (body.subgraph.nodes.some((node) => node.id === highlight)) {
            setSelected({ kind: "node", id: highlight });
            scheduleFocus(id, { kind: "node", id: highlight });
          } else {
            notes.push("这次加载的子图里没有这个目标节点。");
          }
        } else {
          setSelected(null);
        }

        const mergedNote = notes.filter(Boolean).join(" ");
        setStatusNote(mergedNote || null);
      })
      .catch((caught: unknown) => {
        if (cancelled || requestId.current !== id) return;
        setError(caught instanceof Error ? caught.message : "图谱加载失败");
      })
      .finally(() => {
        if (!cancelled && requestId.current === id) setBusy(false);
      });

    return () => {
      cancelled = true;
      clearTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent?.nonce, defaultGroupKey]);

  const episodeMap = useMemo(() => {
    const map = new Map<string, MemoryEpisode>();
    for (const ep of Object.values(tracedEpisodes)) map.set(ep.uuid, ep);
    for (const ep of subgraph?.episodes ?? []) map.set(ep.uuid, ep);
    if (intent?.episode && !map.has(intent.episode.uuid)) {
      map.set(intent.episode.uuid, intent.episode);
    }
    return map;
  }, [tracedEpisodes, subgraph?.episodes, intent?.episode]);

  const referenceNow = useMemo(() => {
    if (!asOf.asOfDate) return new Date();
    try {
      return asOfCutoff(asOf.asOfDate);
    } catch {
      return new Date();
    }
  }, [asOf.asOfDate]);

  const loadedView = useMemo(() => {
    if (!loaded) return null;
    return {
      query: loaded.query,
      groupId: loaded.groupId,
      limit: loaded.limit,
      centerNodeUuid: loaded.centerNodeUuid,
    };
  }, [loaded]);

  const datedSubgraph = useMemo(() => {
    if (!subgraph || !loadedView) return subgraph;
    return projectSubgraph(
      subgraph,
      { ...loadedView, view: { asOf, showInactive: true, disabledLabels: [] } },
      filterSubgraphAsOf,
    );
  }, [asOf, loadedView, subgraph]);

  const viewedSubgraph = useMemo(() => {
    if (!subgraph || !loadedView) return subgraph;
    return projectSubgraph(
      subgraph,
      { ...loadedView, view: { asOf, showInactive, disabledLabels: disabled } },
      filterSubgraphAsOf,
    );
  }, [asOf, disabled, loadedView, showInactive, subgraph]);

  const labels = useMemo(() => {
    const found = new Set((datedSubgraph?.nodes ?? []).map((node) => primaryLabel(node.labels)));
    return [...found].sort();
  }, [datedSubgraph]);

  const visible = useMemo(() => {
    const nodes = viewedSubgraph?.nodes ?? [];
    const filteredLinks = viewedSubgraph?.links ?? [];
    const canvasLinks: CanvasLink[] = filteredLinks.map((link) => ({
      ...link,
      lineStyle: classifyDrawnLink(link, filteredLinks, referenceNow).lineStyle,
    }));
    return { nodes, links: canvasLinks };
  }, [referenceNow, viewedSubgraph]);

  const drawnLinksById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof classifyDrawnLink>>();
    for (const link of visible.links) {
      map.set(link.id, classifyDrawnLink(link, visible.links, referenceNow));
    }
    return map;
  }, [visible.links, referenceNow]);

  const selectedNode =
    selected?.kind === "node"
      ? (datedSubgraph?.nodes.find((node) => node.id === selected.id) ??
          subgraph?.nodes.find((node) => node.id === selected.id) ??
          null)
      : null;
  const selectedLink =
    selected?.kind === "link"
      ? (datedSubgraph?.links.find((link) => link.id === selected.id) ??
          subgraph?.links.find((link) => link.id === selected.id) ??
          null)
      : null;
  const selectedEpisode = selected?.kind === "episode" ? episodeMap.get(selected.id) ?? null : null;
  const hiddenTarget = useMemo(() => {
    if (!subgraph || !viewedSubgraph || !selected) return null;
    const kind = selected.kind === "link" ? "fact" : selected.kind;
    return describeHiddenTarget({
      kind,
      highlight: selected.id,
      raw: subgraph,
      visible: viewedSubgraph,
      asOfDate: asOf.asOfDate,
    });
  }, [asOf.asOfDate, selected, subgraph, viewedSubgraph]);

  const highlightedNodeIds = useMemo(() => {
    if (selected?.kind !== "episode") return undefined;
    const set = new Set<string>();
    for (const link of viewedSubgraph?.links ?? []) {
      if (link.episodes.includes(selected.id)) {
        set.add(link.source);
        set.add(link.target);
      }
    }
    return set;
  }, [selected, viewedSubgraph?.links]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target || (target.kind !== "link" && target.kind !== "node")) return;
    const shown =
      target.kind === "link"
        ? viewedSubgraph?.links.some((link) => link.id === target.id)
        : viewedSubgraph?.nodes.some((node) => node.id === target.id);
    if (!shown) return;
    pendingFocus.current = null;
    focusRef.current({ kind: target.kind, id: target.id });
  }, [viewedSubgraph]);

  function selectWithHistory(next: Selection | null) {
    if (next && selected && (next.kind !== selected.kind || next.id !== selected.id)) {
      setHistory((prev) => [...prev.slice(-15), selected]);
    }
    if (!next) setHistory([]);
    setSelected(next);
    if (next?.kind === "link") {
      const link = subgraph?.links.find((item) => item.id === next.id);
      if (link && link.episodes.length > 0) void traceEpisodeIds(link.episodes, groupRef.current);
    } else if (next?.kind === "episode") {
      void traceEpisodeIds([next.id], groupRef.current);
    }
    if (next?.kind === "node" || next?.kind === "link") {
      focusRef.current({ kind: next.kind, id: next.id });
    }
  }

  function goBack() {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((items) => items.slice(0, -1));
    setSelected(prev);
    if (prev.kind === "node" || prev.kind === "link") {
      focusRef.current({ kind: prev.kind, id: prev.id });
    }
  }

  async function reload(nextQuery: string) {
    const id = ++requestId.current;
    const nextGroup = groupId.trim() || settings?.groupId || "main";
    groupRef.current = nextGroup;
    setGroupId(nextGroup);
    setBusy(true);
    setError(null);
    setStatusNote(null);
    setTraceNote(null);
    try {
      const nextLimit = loaded?.limit ?? intent?.limit ?? 30;
      const body = await fetchGraph({ query: nextQuery, groupId: nextGroup, limit: nextLimit });
      if (requestId.current !== id) return;
      setSubgraph(body.subgraph);
      setLoaded({ query: nextQuery, groupId: nextGroup, limit: nextLimit, centerNodeUuid: "" });
      const extra = extractExtraNotice(body.notice);
      setStatusNote(extra || null);
      setSelected(null);
      setHistory([]);
    } catch (caught: unknown) {
      if (requestId.current !== id) return;
      setError(caught instanceof Error ? caught.message : "图谱加载失败");
    } finally {
      if (requestId.current === id) setBusy(false);
    }
  }

  async function expand(node: GraphNode) {
    const id = ++requestId.current;
    setBusy(true);
    setError(null);
    try {
      const body = await fetchGraph({
        query: node.name,
        groupId: groupRef.current,
        centerNodeUuid: node.id,
      });
      if (requestId.current !== id) return;
      setSubgraph((current) => (current ? mergeSubgraphs(current, body.subgraph) : body.subgraph));
      setLoaded({
        query: node.name,
        groupId: groupRef.current,
        limit: loaded?.limit ?? intent?.limit ?? 30,
        centerNodeUuid: node.id,
      });
      setStatusNote(`已把以「${node.name}」为中心的检索并入当前子图。`);
    } catch (caught) {
      if (requestId.current !== id) return;
      setError(caught instanceof Error ? caught.message : "检索失败");
    } finally {
      if (requestId.current === id) setBusy(false);
    }
  }

  function focusQuery() {
    const needle = locate.trim().toLowerCase();
    if (!needle || !subgraph) return;
    const node =
      datedSubgraph?.nodes.find((item) => item.name.toLowerCase().includes(needle)) ??
      subgraph.nodes.find((item) => item.name.toLowerCase().includes(needle));
    if (node) {
      if (!viewedSubgraph?.nodes.some((item) => item.id === node.id)) {
        setDisabled((current) => current.filter((label) => label !== primaryLabel(node.labels)));
        setStatusNote(`「${node.name}」被当前筛选隐藏，已打开对应节点类型。没有再次请求 MCP。`);
        pendingFocus.current = { kind: "node", id: node.id };
      }
      selectWithHistory({ kind: "node", id: node.id });
      return;
    }
    const link = subgraph.links.find(
      (item) => item.fact.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle),
    );
    if (link) {
      openFactFromSidebar(link);
      return;
    }
    setStatusNote("当前已加载的子图里没有匹配的节点或边。");
  }

  function openNodeTimeline(node: GraphNode) {
    const names = new Map((subgraph?.nodes ?? []).map((item) => [item.id, item.name]));
    const group = node.groupId || groupRef.current;
    onOpenTimeline({
      origin: "graph",
      entity: { uuid: node.id, name: node.name, groupId: group, labels: node.labels },
      facts: selectEntityTimelineFacts(
        (subgraph?.links ?? []).map((link) => reviewFactFromLink(link, names)),
        node.id,
        group,
      ),
    });
  }

  function revealHidden(hidden: HiddenTarget) {
    const phase = hidden.phase;
    if (phase) setAsOf((prev) => ({ ...prev, phases: withPhase(prev.phases, phase) }));
    if (hidden.revealInactive) setShowInactive(true);
    if (hidden.labels.length > 0) {
      const labels = new Set(hidden.labels);
      setDisabled((current) => current.filter((label) => !labels.has(label)));
    }
    if (selected && (selected.kind === "link" || selected.kind === "node")) pendingFocus.current = selected;
    setStatusNote("已把目标放回当前筛选。没有再次请求 MCP。");
  }

  function openFactFromSidebar(fact: GraphLink) {
    const inView = viewedSubgraph?.links.some((link) => link.id === fact.id) ?? false;
    if (!inView) {
      if (asOf.asOfDate) {
        try {
          const phase = phaseOfLink(fact, asOfCutoff(asOf.asOfDate));
          setAsOf((prev) => ({ ...prev, phases: withPhase(prev.phases, phase) }));
          setStatusNote(`这条边被截至 ${asOf.asOfDate} 的筛选隐藏，已把「${AS_OF_LABEL[phase]}」加回当前结果并定位。没有再次请求 MCP。`);
        } catch (caught) {
          setStatusNote(caught instanceof Error ? caught.message : "无法按截至日期定位");
        }
      } else if (getTemporalState(fact.validAt, fact.invalidAt, referenceNow) === "expired") {
        setShowInactive(true);
        setStatusNote("目标事实已失效，已自动打开「显示已失效边」。");
      }
      const labels = new Set<string>();
      for (const id of [fact.source, fact.target]) {
        const node = subgraph?.nodes.find((item) => item.id === id);
        if (node) labels.add(primaryLabel(node.labels));
      }
      if (labels.size > 0) setDisabled((current) => current.filter((label) => !labels.has(label)));
      pendingFocus.current = { kind: "link", id: fact.id };
    }
    selectWithHistory({ kind: "link", id: fact.id });
  }

  async function rerunSaved(saved: SavedQuery) {
    let plan;
    try {
      plan = planSavedReplay(saved);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法重跑收藏");
      return;
    }
    if (plan.saved.target !== "graph") {
      setError("这条收藏属于查询页。请在查询页重跑。");
      return;
    }
    const id = ++requestId.current;
    const nextGroup = plan.request.groupId;
    const nextQuery = plan.request.query;
    const nextLimit = plan.request.limit;
    const nextCenter = plan.request.centerNodeUuid;
    const requestChanged =
      !loaded ||
      loaded.query !== nextQuery ||
      loaded.groupId !== nextGroup ||
      loaded.limit !== nextLimit ||
      loaded.centerNodeUuid !== nextCenter;
    groupRef.current = nextGroup;
    setQuery(nextQuery);
    setGroupId(nextGroup);
    setAsOf(plan.view.asOf);
    setShowInactive(plan.view.showInactive);
    setDisabled(plan.view.disabledLabels);
    setHideIntentNonce(intent?.nonce ?? null);
    if (requestChanged) {
      setSubgraph(null);
      setLoaded(null);
      setSelected(null);
      setHistory([]);
    }
    setBusy(true);
    setError(null);
    setStatusNote(null);
    setTraceNote(null);
    try {
      const body = await fetchGraph({
        query: nextQuery,
        groupId: nextGroup,
        limit: nextLimit,
        centerNodeUuid: nextCenter,
      });
      if (requestId.current !== id) return;
      setSubgraph(body.subgraph);
      setLoaded({
        query: nextQuery,
        groupId: nextGroup,
        limit: nextLimit,
        centerNodeUuid: nextCenter,
      });
      const viewed = projectSubgraph(
        body.subgraph,
        {
          query: nextQuery,
          groupId: nextGroup,
          limit: nextLimit,
          centerNodeUuid: nextCenter,
          view: plan.view,
        },
        filterSubgraphAsOf,
      );
      setSelected(null);
      setHistory([]);
      setStatusNote(
        `已按收藏重跑。日期和视图筛选只作用于这次加载的 ${body.subgraph.links.length} 条边，当前显示 ${viewed.links.length} 条。`,
      );
    } catch (caught: unknown) {
      if (requestId.current !== id) return;
      setError(caught instanceof Error ? caught.message : "图谱加载失败");
    } finally {
      if (requestId.current === id) setBusy(false);
    }
  }

  const showIntent = Boolean(intent && hideIntentNonce !== intent.nonce);

  return (
    <section className="page graph-page">
      <div className="page-head graph-head">
        <div>
          <h2>图谱</h2>
          <p className="graph-notice">{MANDATORY_NOTICE}</p>
          {statusNote ? <p className="graph-subnote">{statusNote}</p> : null}
        </div>
        {showIntent && intent ? (
          <div className="jump-context-pill" aria-label="跳转上下文">
            <span>
              跳转上下文：{intent.sourceTab ? TAB_LABEL[intent.sourceTab] : "查询"} · 分组{" "}
              <strong className="mono-inline">{intent.groupId}</strong>
              {intent.limit ? ` · 条数 ${intent.limit}` : ""}
              {intent.kind === "episode" && intent.episodeName
                ? ` · 片段「${intent.episodeName}」`
                : intent.query
                  ? ` · 关键词「${intent.query}」`
                  : ""}
            </span>
          </div>
        ) : null}
      </div>

      <div className="card graph-controls-card">
        <form
          className="toolbar graph-toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            void reload(query);
          }}
        >
          <input
            aria-label="重新检索"
            value={query}
            placeholder="重新检索节点或事实（留空则按最近片段装配）"
            onChange={(event) => setQuery(event.target.value)}
          />
          <input
            aria-label="分组"
            className="group-input"
            value={groupId}
            placeholder="分组"
            onChange={(event) => setGroupId(event.target.value)}
          />
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "检索中…" : "重新检索"}
          </button>
          <div className="segmented" role="group" aria-label="视图维度">
            <button
              className={view === "2d" ? "segmented-btn is-active" : "segmented-btn"}
              type="button"
              onClick={() => setView("2d")}
            >
              2D
            </button>
            <button
              className={view === "3d" ? "segmented-btn is-active" : "segmented-btn"}
              type="button"
              onClick={() => setView("3d")}
            >
              3D
            </button>
          </div>
        </form>

        <div className="filter-row">
          <div className="chip-group">
            {labels.map((label) => (
              <label key={label} className="check chip">
                <input
                  type="checkbox"
                  checked={!disabled.includes(label)}
                  onChange={(event) =>
                    setDisabled((current) =>
                      event.target.checked ? current.filter((item) => item !== label) : [...current, label],
                    )
                  }
                />
                <span className="swatch" style={{ background: colorFor([label]) }} />
                {label}
              </label>
            ))}
            <label className="check chip chip-toggle">
              <input
                type="checkbox"
                checked={showInactive}
                disabled={Boolean(asOf.asOfDate)}
                title={asOf.asOfDate ? "选了截至日期后，以这一天的时间状态为准" : "显示已失效边"}
                onChange={(event) => setShowInactive(event.target.checked)}
              />
              显示已失效边
            </label>
            <button
              type="button"
              className={graphTool === "asof" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
              onClick={() => setGraphTool((cur) => (cur === "asof" ? "none" : "asof"))}
            >
              {asOf.asOfDate ? `截至 ${asOf.asOfDate}` : "截至某日"}
            </button>
            <button
              type="button"
              className={graphTool === "saved" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
              onClick={() => setGraphTool((cur) => (cur === "saved" ? "none" : "saved"))}
            >
              收藏查询
            </button>
            <button
              type="button"
              className={graphTool === "evidence" ? "btn btn-sm" : "btn btn-ghost btn-sm"}
              onClick={() => setGraphTool((cur) => (cur === "evidence" ? "none" : "evidence"))}
            >
              复制证据
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!subgraph}
              title="把当前画出来的边交给待核对，不再发一次查询"
              onClick={() => {
                const names = new Map(visible.nodes.map((node) => [node.id, node.name]));
                onOpenReview({
                  origin: "graph",
                  facts: visible.links.map((link) => reviewFactFromLink(link, names)),
                });
              }}
            >
              待核对已画出的边
            </button>
          </div>

          <form
            className="locate"
            onSubmit={(event) => {
              event.preventDefault();
              focusQuery();
            }}
          >
            <input
              aria-label="在当前子图定位"
              value={locate}
              placeholder="在当前子图内定位"
              onChange={(event) => setLocate(event.target.value)}
            />
            <button className="btn btn-ghost btn-sm" type="submit">
              定位
            </button>
          </form>
        </div>

        <div className="graph-stats-bar">
          <span>
            {subgraph
              ? `子图共 ${subgraph.nodes.length} 个节点 · ${subgraph.links.length} 条边（当前显示 ${visible.nodes.length} 节点 / ${visible.links.length} 边）`
              : "正在装配子图…"}
            {asOf.asOfDate ? ` · 已按截至 ${asOf.asOfDate}（北京时间该日结束）筛选，不会再请求 MCP` : ""}
          </span>
        </div>
      </div>

      {graphTool === "asof" ? (
        <AsOfDateControl value={asOf} onChange={setAsOf} links={subgraph?.links} />
      ) : null}
      {graphTool === "saved" ? (
        <SavedQueryList
          targets={["graph"]}
          draft={{
            target: "graph",
            query: loaded ? loaded.query : query,
            groupId: loaded ? loaded.groupId : groupId.trim() || settings?.groupId || "main",
            limit: loaded?.limit ?? intent?.limit ?? 30,
            centerNodeUuid: loaded?.centerNodeUuid || null,
            filters: {
              asOfDate: asOf.asOfDate,
              phases: asOf.phases,
              showInactive,
              disabledLabels: disabled,
            },
          }}
          onRerun={(saved) => void rerunSaved(saved)}
        />
      ) : null}
      {graphTool === "evidence" ? (
        <CopyEvidenceButton
          links={visible.links}
          episodes={evidenceEpisodes(
            Array.from(episodeMap.values()),
            visible.links.flatMap((link) => link.episodes),
          )}
          asOfDate={asOf.asOfDate}
          query={loaded?.query ?? ""}
          groupId={loaded?.groupId ?? ""}
        />
      ) : null}

      {error ? <div className="banner banner-danger">{error}</div> : null}
      {hiddenTarget ? (
        <div className="banner banner-amber banner-action">
          <p>{hiddenTarget.message}</p>
          <button type="button" className="btn btn-sm" onClick={() => revealHidden(hiddenTarget)}>
            显示并定位
          </button>
        </div>
      ) : null}

      <div className="graph-layout">
        <GraphCanvas
          nodes={visible.nodes}
          links={visible.links}
          mode={view}
          selectedNodeId={selected?.kind === "node" ? selected.id : null}
          selectedLinkId={selected?.kind === "link" ? selected.id : null}
          highlightedNodeIds={highlightedNodeIds}
          onSelect={(sel) => selectWithHistory(sel)}
          focusRef={focusRef}
        />

        <aside className="side-card" aria-label="子图详情侧栏">
          {history.length > 0 ? (
            <div className="side-nav">
              <button type="button" className="text-button side-back" onClick={goBack}>
                ← 返回上一项
              </button>
            </div>
          ) : null}

          {selectedNode ? (
            <NodeCard
              node={selectedNode}
              links={datedSubgraph?.links ?? subgraph?.links ?? []}
              episodeMap={episodeMap}
              referenceNow={referenceNow}
              isAsOf={Boolean(asOf.asOfDate)}
              onExpand={() => void expand(selectedNode)}
              onOpenTimeline={() => openNodeTimeline(selectedNode)}
              onOpenLink={openFactFromSidebar}
              onOpenEpisode={(epId) => selectWithHistory({ kind: "episode", id: epId })}
            />
          ) : selectedLink ? (
            <LinkCard
              link={selectedLink}
              nodes={subgraph?.nodes ?? []}
              episodeMap={episodeMap}
              traceNote={traceNote}
              isAsOf={Boolean(asOf.asOfDate)}
              asOfDate={asOf.asOfDate}
              query={loaded?.query ?? ""}
              groupId={loaded?.groupId || selectedLink.groupId}
              drawnAnalysis={
                drawnLinksById.get(selectedLink.id) ?? classifyDrawnLink(selectedLink, visible.links, referenceNow)
              }
              onOpenNode={(id) => selectWithHistory({ kind: "node", id })}
              onOpenLink={openFactFromSidebar}
              onOpenEpisode={(epId) => selectWithHistory({ kind: "episode", id: epId })}
            />
          ) : selected?.kind === "episode" ? (
            <EpisodeCard
              episodeId={selected.id}
              episode={selectedEpisode}
              nodes={subgraph?.nodes ?? []}
              links={subgraph?.links ?? []}
              referenceNow={referenceNow}
              isAsOf={Boolean(asOf.asOfDate)}
              traceNote={traceNote}
              onOpenNode={(id) => selectWithHistory({ kind: "node", id })}
              onOpenLink={openFactFromSidebar}
            />
          ) : (
            <div className="side-empty">
              <p className="hint">点击画布中的节点或边查看详情、时间状态与完整来源追溯。</p>
            </div>
          )}

          <div className="legend-box">
            <h4>边线型图例（子图启发式）</h4>
            <ul className="legend">
              <li>
                <span className="legend-line solid" />
                <span>当前有效（实线）</span>
              </li>
              <li>
                <span className="legend-line pending" />
                <span>尚未生效（略淡实线，不画成点线）</span>
              </li>
              <li>
                <span className="legend-line dashed" />
                <span>已失效 · 可能被取代（虚线：当前子图可见同分组、同方向、同关系更新边）</span>
              </li>
              <li>
                <span className="legend-line dotted" />
                <span>已失效 · 未见替代边（点线：当前子图未看到替代边）</span>
              </li>
            </ul>
            <p className="legend-footnote">
              这是子图上的展示启发式：仅依据这次画出的子图判断，被截断或未检索到的边不参与推断；expired_at 单独出现不改变三种时间状态与线型。
            </p>
          </div>
        </aside>
      </div>
    </section>
  );
}

function NodeCard({
  node,
  links,
  episodeMap,
  referenceNow,
  isAsOf,
  onExpand,
  onOpenTimeline,
  onOpenLink,
  onOpenEpisode,
}: {
  node: GraphNode;
  links: GraphLink[];
  episodeMap: Map<string, MemoryEpisode>;
  referenceNow: Date;
  isAsOf: boolean;
  onExpand: () => void;
  onOpenTimeline: () => void;
  onOpenLink: (link: GraphLink) => void;
  onOpenEpisode: (episodeUuid: string) => void;
}) {
  const connectedLinks = links.filter((link) => link.source === node.id || link.target === node.id);
  const episodeIds = Array.from(new Set(connectedLinks.flatMap((link) => link.episodes)));

  return (
    <div className="side-section">
      <div className="badge-row">
        {node.labels.map((label) => (
          <span key={label} className="tag-pill">
            <span className="swatch" style={{ background: colorFor([label]) }} />
            {label}
          </span>
        ))}
        {node.placeholder ? <span className="state-pill state-expired">名称未返回</span> : null}
      </div>
      <h3>{node.name}</h3>
      {node.summary ? <p className="side-summary">{node.summary}</p> : null}
      <dl className="side-kv">
        <div>
          <dt>分组</dt>
          <dd>{node.groupId || "main"}</dd>
        </div>
        <div>
          <dt>创建时间</dt>
          <dd>{formatBeijing(node.createdAt)}</dd>
        </div>
        <div>
          <dt>UUID</dt>
          <dd className="mono">{node.id}</dd>
        </div>
      </dl>
      <button className="btn btn-ghost btn-sm" type="button" onClick={onExpand}>
        以此为中心再检索
      </button>
      <button
        className="btn btn-ghost btn-sm"
        type="button"
        onClick={onOpenTimeline}
        title="用当前子图里连到这个实体的事实，包括默认不画的已失效边"
      >
        查看时间线
      </button>

      {connectedLinks.length > 0 ? (
        <div className="side-block">
          <h4>关联事实（{connectedLinks.length}）</h4>
          <ul className="provenance-list">
            {connectedLinks.map((link) => {
              const state = getTemporalState(link.validAt, link.invalidAt, referenceNow);
              const label = isAsOf ? AS_OF_LABEL[state] : TEMPORAL_STATE_LABEL[state];
              return (
                <li key={link.id} className="provenance-item">
                  <button type="button" className="provenance-link-btn" onClick={() => onOpenLink(link)}>
                    <span className={`state-pill state-${state}`}>{label}</span>
                    <span className="tag-pill">{link.name}</span>
                    <span className="provenance-fact-text">{link.fact}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {episodeIds.length > 0 ? (
        <div className="side-block">
          <h4>相关片段（{episodeIds.length}）</h4>
          <ul className="provenance-list">
            {episodeIds.map((epId) => {
              const ep = episodeMap.get(epId);
              return (
                <li key={epId} className="provenance-item">
                  {ep ? (
                    <button type="button" className="provenance-ep-btn" onClick={() => onOpenEpisode(epId)}>
                      <strong>{ep.name}</strong>
                      <span>{formatBeijing(ep.created_at)}</span>
                    </button>
                  ) : (
                    <div className="provenance-missing">
                      <span className="mono">{epId}</span>
                      <p className="hint-inline">
                        当前只能读到这次子图或近期列表里的片段正文，这条来源暂时没有正文
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function LinkCard({
  link,
  nodes,
  episodeMap,
  traceNote,
  isAsOf,
  asOfDate,
  query,
  groupId,
  drawnAnalysis,
  onOpenNode,
  onOpenLink,
  onOpenEpisode,
}: {
  link: GraphLink;
  nodes: GraphNode[];
  episodeMap: Map<string, MemoryEpisode>;
  traceNote: string | null;
  isAsOf: boolean;
  asOfDate: string | null;
  query: string;
  groupId: string;
  drawnAnalysis: {
    temporalState: TemporalPhase;
    replacement: GraphLink | null;
  };
  onOpenNode: (id: string) => void;
  onOpenLink: (link: GraphLink) => void;
  onOpenEpisode: (episodeUuid: string) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [correcting, setCorrecting] = useState(false);
  const source = nodes.find((node) => node.id === link.source);
  const target = nodes.find((node) => node.id === link.target);
  const { temporalState, replacement } = drawnAnalysis;
  const stateLabel = isAsOf ? AS_OF_LABEL[temporalState] : TEMPORAL_STATE_LABEL[temporalState];

  return (
    <div className="side-section">
      <div className="badge-row">
        <span className={`state-pill state-${temporalState}`}>{stateLabel}</span>
        <span className="tag-pill">{link.name}</span>
        <span className="tag-pill tag-muted">分组 {link.groupId}</span>
      </div>
      <h3>{link.fact}</h3>

      <div className="endpoint-strip">
        <button type="button" className="endpoint-btn" onClick={() => onOpenNode(link.source)}>
          {source?.name ?? link.source}
        </button>
        <span className="endpoint-arrow" aria-hidden="true">
          →
        </span>
        <button type="button" className="endpoint-btn" onClick={() => onOpenNode(link.target)}>
          {target?.name ?? link.target}
        </button>
      </div>

      {temporalState === "expired" ? (
        replacement ? (
          <div className="banner banner-amber side-banner">
            <p>
              <strong>可能被取代</strong>（子图启发式）：当前画出的子图内存在同分组、同方向、同关系（
              {replacement.name}）的更新边。
            </p>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenLink(replacement)}>
              查看可能的替代边
            </button>
          </div>
        ) : (
          <p className="hint-inline">
            当前画出的子图里未见同分组、同方向、同关系的替代边（若替代边被截断或未被检索返回，不会下替代结论）。
          </p>
        )
      ) : null}

      <dl className="side-kv">
        <div>
          <dt>有效自</dt>
          <dd>{formatBeijing(link.validAt)}</dd>
        </div>
        <div>
          <dt>失效于</dt>
          <dd>{formatBeijing(link.invalidAt)}</dd>
        </div>
        {link.expiredAt ? (
          <div>
            <dt>记录过期</dt>
            <dd>
              {formatBeijing(link.expiredAt)}
              <span className="kv-note">（expired_at 不改变时间状态与线型）</span>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>UUID</dt>
          <dd className="mono">{link.id}</dd>
        </div>
      </dl>

      <div className="button-row">
        <CorrectionLaunchButton onLaunch={() => setCorrecting((cur) => !cur)} />
      </div>
      <CopyEvidenceButton
        variant="inline"
        links={[link]}
        episodes={evidenceEpisodes(Array.from(episodeMap.values()), link.episodes)}
        asOfDate={asOfDate}
        query={query}
        groupId={link.groupId || groupId}
      />

      {correcting ? (
        <CorrectionForm
          target={{
            uuid: link.id,
            name: link.name,
            fact: link.fact,
            groupId: link.groupId,
            validAt: link.validAt,
            invalidAt: link.invalidAt,
          }}
          onCancel={() => setCorrecting(false)}
        />
      ) : null}

      <div className="side-block">
        <h4>全部来源片段（{link.episodes.length}）</h4>
        {link.episodes.length === 0 ? (
          <p className="hint-inline">该事实未附带来源片段 UUID。</p>
        ) : (
          <ul className="provenance-list">
            {link.episodes.map((epId) => {
              const ep = episodeMap.get(epId);
              const isExpanded = Boolean(expandedIds[epId]);
              return (
                <li key={epId} className="provenance-item">
                  {ep ? (
                    <div className="provenance-ep-box">
                      <div className="provenance-ep-head">
                        <button type="button" className="provenance-ep-btn" onClick={() => onOpenEpisode(epId)}>
                          <strong>{ep.name}</strong>
                          <span>
                            {ep.source_description || ep.source || "片段"} · {formatBeijing(ep.created_at)}
                          </span>
                        </button>
                        <div className="button-row">
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setExpandedIds((prev) => ({ ...prev, [epId]: !prev[epId] }))}
                          >
                            {isExpanded ? "收起原文" : "查看原文"}
                          </button>
                          <button type="button" className="text-button" onClick={() => onOpenEpisode(epId)}>
                            详情
                          </button>
                        </div>
                      </div>
                      <span className="mono">{ep.uuid}</span>
                      {isExpanded ? <p className="provenance-content">{ep.content}</p> : null}
                    </div>
                  ) : (
                    <div className="provenance-missing">
                      <span className="mono">{epId}</span>
                      <p className="hint-inline">
                        当前只能读到这次子图或近期列表里的片段正文，这条来源暂时没有正文
                      </p>
                      {traceNote ? <p className="kv-note">{traceNote}</p> : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function EpisodeCard({
  episodeId,
  episode,
  nodes,
  links,
  referenceNow,
  isAsOf,
  traceNote,
  onOpenNode,
  onOpenLink,
}: {
  episodeId: string;
  episode: MemoryEpisode | null;
  nodes: GraphNode[];
  links: GraphLink[];
  referenceNow: Date;
  isAsOf: boolean;
  traceNote: string | null;
  onOpenNode: (id: string) => void;
  onOpenLink: (link: GraphLink) => void;
}) {
  const relatedLinks = links.filter((link) => link.episodes.includes(episodeId));
  const nodeIds = new Set<string>();
  for (const link of relatedLinks) {
    nodeIds.add(link.source);
    nodeIds.add(link.target);
  }
  const relatedNodes = nodes.filter((node) => nodeIds.has(node.id));

  return (
    <div className="side-section">
      <div className="badge-row">
        <span className="tag-pill">片段详情</span>
        {episode ? <span className="tag-pill">{episode.source || "text"}</span> : null}
        {episode ? <span className="tag-pill tag-muted">分组 {episode.group_id}</span> : null}
      </div>
      <h3>{episode?.name ?? `片段 ${episodeId.slice(0, 8)}`}</h3>

      {episode ? (
        <>
          <div className="episode-content-box">
            <p>{episode.content}</p>
          </div>
          <dl className="side-kv">
            <div>
              <dt>时间</dt>
              <dd>{formatBeijing(episode.created_at)}</dd>
            </div>
            <div>
              <dt>来源类型</dt>
              <dd>{episode.source || "未知"}</dd>
            </div>
            <div>
              <dt>来源说明</dt>
              <dd>{episode.source_description || "无来源说明"}</dd>
            </div>
            <div>
              <dt>UUID</dt>
              <dd className="mono">{episode.uuid}</dd>
            </div>
          </dl>
        </>
      ) : (
        <div className="provenance-missing">
          <span className="mono">{episodeId}</span>
          <p className="hint-inline">
            当前只能读到这次子图或近期列表里的片段正文，这条来源暂时没有正文
          </p>
          {traceNote ? <p className="kv-note">{traceNote}</p> : null}
        </div>
      )}

      <div className="side-block">
        <h4>关联节点（{relatedNodes.length}）</h4>
        {relatedNodes.length === 0 ? (
          <p className="hint-inline">这次装配的子图里没有挂到该片段的节点。</p>
        ) : (
          <div className="node-chip-list">
            {relatedNodes.map((node) => (
              <button key={node.id} type="button" className="chip-btn" onClick={() => onOpenNode(node.id)}>
                <span className="swatch" style={{ background: colorFor(node.labels) }} />
                {node.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="side-block">
        <h4>关联事实（{relatedLinks.length}）</h4>
        {relatedLinks.length === 0 ? (
          <p className="hint-inline">这次装配的子图里没有引用该片段的事实边。</p>
        ) : (
          <ul className="provenance-list">
            {relatedLinks.map((link) => {
              const state = getTemporalState(link.validAt, link.invalidAt, referenceNow);
              const label = isAsOf ? AS_OF_LABEL[state] : TEMPORAL_STATE_LABEL[state];
              return (
                <li key={link.id} className="provenance-item">
                  <button type="button" className="provenance-link-btn" onClick={() => onOpenLink(link)}>
                    <span className={`state-pill state-${state}`}>{label}</span>
                    <span className="tag-pill">{link.name}</span>
                    <span className="provenance-fact-text">{link.fact}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
