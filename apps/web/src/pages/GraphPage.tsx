import { useEffect, useMemo, useRef, useState } from "react";
import {
  EDGE_STATE_LABEL,
  TEMPORAL_LABEL,
  mergeSubgraphs,
  type GraphLink,
  type GraphNode,
  type MemoryEpisode,
  type Settings,
  type Subgraph,
} from "@graphiti-ui/domain";
import { ApiError, api } from "../api";
import { EpisodeSources } from "../EpisodeSources";
import { formatBeijing } from "../format";
import { GraphCanvas } from "../graph/GraphCanvas";
import { colorFor, primaryLabel } from "../graph/colors";
import type { GraphFocusTarget, GraphIntent } from "../navigation";

interface GraphFocusResult {
  kind: GraphFocusTarget["kind"];
  uuid: string;
  groupId: string;
  found: boolean;
  hiddenByDefault: boolean;
  episode: MemoryEpisode | null;
  rangeNote: string | null;
}

interface GraphResponse {
  subgraph?: Subgraph;
  notice?: string;
  focus?: GraphFocusResult | null;
  error?: string;
}

const FULL_NOTICE =
  "这是搜索结果和最近片段拼出来的子图，不是整张 Relate 图。没有只读 Cypher，也不能为了画全图再开一个数据库进程。";

export function GraphPage({ settings, intent }: { settings: Settings | null; intent: GraphIntent | null }) {
  const [query, setQuery] = useState(intent?.query ?? "");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
  const [subgraph, setSubgraph] = useState<Subgraph | null>(null);
  const [notice, setNotice] = useState(FULL_NOTICE);
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [showInactive, setShowInactive] = useState(false);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [selected, setSelected] = useState<{ kind: "node" | "link"; id: string } | null>(null);
  const [pinnedLinkId, setPinnedLinkId] = useState<string | null>(null);
  const [episodeFocus, setEpisodeFocus] = useState<GraphFocusResult | null>(null);
  const [locate, setLocate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const focusRef = useRef<(id: string) => void>(() => undefined);
  const groupRef = useRef(groupId);
  const requestId = useRef(0);
  const highlightTimer = useRef(0);
  groupRef.current = groupId;

  async function fetchGraph(
    nextQuery: string,
    centerNodeUuid = "",
    nextGroup = groupRef.current,
    focus: GraphFocusTarget | null = null,
  ) {
    const body = await api<GraphResponse>("/api/graph", {
      method: "POST",
      body: JSON.stringify({
        query: nextQuery,
        groupId: nextGroup,
        centerNodeUuid,
        limit: 30,
        ...(focus ? { focus } : {}),
      }),
    });
    if (body.error || !body.subgraph) throw new ApiError(body.error || "图谱加载失败");
    return {
      subgraph: body.subgraph,
      notice: body.notice || FULL_NOTICE,
      focus: body.focus ?? null,
    };
  }

  function rememberFocus(loaded: { subgraph: Subgraph; focus: GraphFocusResult | null }, token: number) {
    const focus = loaded.focus;
    const hidden = Boolean(focus?.kind === "fact" && focus.found && focus.hiddenByDefault);
    setPinnedLinkId(hidden ? focus?.uuid ?? null : null);
    if (focus?.kind === "fact" && focus.found) {
      setSelected({ kind: "link", id: focus.uuid });
      setEpisodeFocus(null);
      const link = loaded.subgraph.links.find((item) => item.id === focus.uuid);
      scheduleFocus(link?.source ?? null, token);
      return;
    }
    if (focus?.kind === "node" && focus.found) {
      setSelected({ kind: "node", id: focus.uuid });
      setEpisodeFocus(null);
      scheduleFocus(focus.uuid, token);
      return;
    }
    if (focus?.kind === "episode") {
      setSelected(null);
      setEpisodeFocus(focus);
      const link = loaded.subgraph.links.find((item) => item.episodes.includes(focus.uuid));
      scheduleFocus(link?.source ?? null, token);
      return;
    }
    setSelected(null);
    setEpisodeFocus(null);
  }

  function scheduleFocus(id: string | null, token: number) {
    if (!id) return;
    highlightTimer.current = window.setTimeout(() => {
      if (requestId.current === token) focusRef.current(id);
    }, 700);
  }

  useEffect(() => {
    const id = ++requestId.current;
    const nextQuery = intent?.query ?? "";
    const nextGroup = intent?.groupId || settings?.groupId || groupRef.current;
    const nextFocus = intent?.focus ?? null;
    setQuery(nextQuery);
    groupRef.current = nextGroup;
    setGroupId(nextGroup);
    setBusy(true);
    setError(null);
    // 带 focus 时不把整句事实再拿去搜索。否则搜索命中这条边、却没有端点名称，
    // 服务端就不会按 UUID 把端点补回来，非默认分组会变成两个占位节点。
    fetchGraph(nextFocus ? "" : nextQuery, "", nextGroup, nextFocus)
      .then((body) => {
        if (requestId.current !== id) return;
        setSubgraph(body.subgraph);
        setNotice(body.notice);
        rememberFocus(body, id);
      })
      .catch((caught: unknown) => {
        if (requestId.current !== id) return;
        setError(caught instanceof Error ? caught.message : "图谱加载失败");
      })
      .finally(() => {
        if (requestId.current === id) setBusy(false);
      });
    return () => {
      window.clearTimeout(highlightTimer.current);
      requestId.current += 1;
    };
    // nonce 是跳转次数。查询词、分组和 focus 存在 intent 里。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent?.nonce, settings?.groupId]);

  const labels = useMemo(() => {
    const found = new Set((subgraph?.nodes ?? []).map((node) => primaryLabel(node.labels)));
    return [...found].sort();
  }, [subgraph]);

  const visible = useMemo(() => {
    const nodes = (subgraph?.nodes ?? []).filter((node) => !disabled.includes(primaryLabel(node.labels)));
    const ids = new Set(nodes.map((node) => node.id));
    const links = (subgraph?.links ?? []).filter((link) => {
      if (!ids.has(link.source) || !ids.has(link.target)) return false;
      if (!showInactive && link.state !== "active" && link.id !== pinnedLinkId) return false;
      return true;
    });
    return { nodes, links };
  }, [subgraph, disabled, showInactive, pinnedLinkId]);

  const selectedNode = subgraph?.nodes.find((node) => selected?.kind === "node" && node.id === selected.id) ?? null;
  const selectedLink = subgraph?.links.find((link) => selected?.kind === "link" && link.id === selected.id) ?? null;

  async function reload(nextQuery: string) {
    const id = ++requestId.current;
    setBusy(true);
    setError(null);
    setPinnedLinkId(null);
    setEpisodeFocus(null);
    try {
      const body = await fetchGraph(nextQuery, "", groupRef.current, null);
      if (requestId.current !== id) return;
      setSubgraph(body.subgraph);
      setNotice(body.notice);
    } catch (caught) {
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
      const body = await fetchGraph(node.name, node.id, groupRef.current, null);
      if (requestId.current !== id) return;
      setSubgraph((current) => (current ? mergeSubgraphs(current, body.subgraph) : body.subgraph));
      setNotice(`${body.notice} 已把以「${node.name}」为中心的检索并进当前子图。`);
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
    const node = subgraph.nodes.find((item) => item.name.toLowerCase().includes(needle));
    const link = subgraph.links.find((item) => item.fact.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle));
    if (node) {
      setSelected({ kind: "node", id: node.id });
      setEpisodeFocus(null);
      focusRef.current(node.id);
      return;
    }
    if (link) {
      setSelected({ kind: "link", id: link.id });
      setEpisodeFocus(null);
      if (link.state !== "active") setPinnedLinkId(link.id);
      focusRef.current(link.source);
    }
  }

  return (
    <section className="page graph-page">
      <div className="page-head">
        <h2>图谱</h2>
        <p>{notice}</p>
      </div>
      <form
        className="toolbar graph-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void reload(query);
        }}
      >
        <input aria-label="重新检索" value={query} placeholder="重新检索节点或事实" onChange={(event) => setQuery(event.target.value)} />
        <input
          aria-label="分组"
          value={groupId}
          onChange={(event) => {
            groupRef.current = event.target.value;
            setGroupId(event.target.value);
          }}
        />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "检索中" : "重新检索"}
        </button>
        <button className={view === "2d" ? "btn" : "btn btn-ghost"} type="button" onClick={() => setView("2d")}>
          2D
        </button>
        <button className={view === "3d" ? "btn" : "btn btn-ghost"} type="button" onClick={() => setView("3d")}>
          3D
        </button>
      </form>
      <div className="filter-row">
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
        <label className="check chip">
          <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} />
          显示已失效边
        </label>
        <form
          className="locate"
          onSubmit={(event) => {
            event.preventDefault();
            focusQuery();
          }}
        >
          <input aria-label="在当前子图定位" value={locate} placeholder="在当前子图里定位" onChange={(event) => setLocate(event.target.value)} />
          <button className="btn btn-ghost" type="submit">
            定位
          </button>
        </form>
      </div>
      <p className="hint">
        {subgraph
          ? `${subgraph.nodes.length} 个节点 · ${subgraph.links.length} 条边 · 图上显示 ${visible.nodes.length} / ${visible.links.length}`
          : error
            ? "这次没有装配出子图。"
            : "正在装配子图"}
        。实线是仍有效，虚线是这次子图里看得到替代关系的失效边，点线是失效但没有看到替代边。时间状态另看「尚未生效 / 当前有效 / 已失效」，尚未生效的边仍是实线。
      </p>
      {pinnedLinkId && !showInactive ? (
        <p className="hint">目标边默认会被「显示已失效边」藏起来。这次跳转仍按 UUID 把它留在图上，并打开侧栏。</p>
      ) : null}
      {error ? <div className="banner banner-danger">{error}</div> : null}
      <div className="graph-layout">
        <GraphCanvas
          nodes={visible.nodes}
          links={visible.links}
          mode={view}
          selectedId={selected?.kind === "node" ? selected.id : null}
          onSelect={(next) => {
            setSelected(next);
            if (next) setEpisodeFocus(null);
          }}
          focusRef={focusRef}
        />
        <aside className="side-card">
          {selectedNode ? (
            <NodeCard
              node={selectedNode}
              links={subgraph?.links ?? []}
              episodes={subgraph?.episodes ?? []}
              onExpand={() => void expand(selectedNode)}
            />
          ) : selectedLink ? (
            <LinkCard
              link={selectedLink}
              nodes={subgraph?.nodes ?? []}
              pinned={selectedLink.id === pinnedLinkId}
              onOpenNode={(id) => {
                setSelected({ kind: "node", id });
                setEpisodeFocus(null);
              }}
            />
          ) : episodeFocus ? (
            <EpisodeCard focus={episodeFocus} />
          ) : (
            <p className="hint">点击节点或边查看详情。</p>
          )}
          <ul className="legend">
            <li>
              <span className="legend-line solid" />
              {EDGE_STATE_LABEL.active}
            </li>
            <li>
              <span className="legend-line dashed" />
              {EDGE_STATE_LABEL.superseded}
            </li>
            <li>
              <span className="legend-line dotted" />
              {EDGE_STATE_LABEL.retracted}
            </li>
          </ul>
        </aside>
      </div>
    </section>
  );
}

function NodeCard({
  node,
  links,
  episodes,
  onExpand,
}: {
  node: GraphNode;
  links: GraphLink[];
  episodes: Subgraph["episodes"];
  onExpand: () => void;
}) {
  const related = episodes.filter((episode) =>
    links.some((link) => (link.source === node.id || link.target === node.id) && link.episodes.includes(episode.uuid)),
  );
  return (
    <div>
      <h3>{node.name}</h3>
      <p className="meta">
        {node.labels.join(" · ")}
        {node.placeholder ? " · 名称未返回" : ""}
      </p>
      {node.summary ? <p>{node.summary}</p> : null}
      <p className="meta">创建于 {formatBeijing(node.createdAt)}</p>
      <p className="mono">{node.id}</p>
      <button className="btn btn-ghost" type="button" onClick={onExpand}>
        以此为中心再检索
      </button>
      {related.length > 0 ? (
        <>
          <h4>相关片段</h4>
          <ul className="quiet-list">
            {related.map((episode) => (
              <li key={episode.uuid}>{episode.name}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function LinkCard({
  link,
  nodes,
  pinned,
  onOpenNode,
}: {
  link: GraphLink;
  nodes: GraphNode[];
  pinned: boolean;
  onOpenNode: (id: string) => void;
}) {
  const source = nodes.find((node) => node.id === link.source);
  const target = nodes.find((node) => node.id === link.target);
  return (
    <div>
      <h3>{link.fact}</h3>
      <p className="meta">
        关系 {link.name} · {EDGE_STATE_LABEL[link.state]} ·{" "}
        <span className={`temporal temporal-${link.temporal}`}>{TEMPORAL_LABEL[link.temporal]}</span>
      </p>
      {pinned ? <p className="meta">默认筛选会藏起这条边。侧栏仍按它的 UUID 打开。</p> : null}
      <p>
        <button type="button" className="text-button" onClick={() => onOpenNode(link.source)}>
          {source?.name ?? link.source}
        </button>
        {" → "}
        <button type="button" className="text-button" onClick={() => onOpenNode(link.target)}>
          {target?.name ?? link.target}
        </button>
      </p>
      <p className="meta">
        有效自 {formatBeijing(link.validAt)} · 失效于 {formatBeijing(link.invalidAt)}
      </p>
      <p className="mono">{link.id}</p>
      <EpisodeSources groupId={link.groupId} uuids={link.episodes} />
    </div>
  );
}

function EpisodeCard({ focus }: { focus: GraphFocusResult }) {
  const episode = focus.episode;
  return (
    <div>
      <h3>{episode?.name || "片段"}</h3>
      <p className="mono">{focus.uuid}</p>
      {episode ? (
        <>
          <p>{episode.content}</p>
          <p className="meta">
            时间 {formatBeijing(episode.created_at)} · 来源说明 {episode.source_description || "无"}
          </p>
        </>
      ) : (
        <p className="meta">读不到原文。{focus.rangeNote || "当前 MCP 可读范围之外，UUID 已保留。"}</p>
      )}
    </div>
  );
}
