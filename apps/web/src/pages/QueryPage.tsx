import { useEffect, useState } from "react";
import {
  TEMPORAL_LABEL,
  temporalPhase,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryNode,
  type Settings,
  type TemporalPhase,
} from "@graphiti-ui/domain";
import { ApiError, api } from "../api";
import { EpisodeSources } from "../EpisodeSources";
import { formatBeijing } from "../format";
import type { GraphFocusTarget } from "../navigation";

type Tab = "facts" | "nodes" | "episodes";
type FactHit = MemoryFact & { temporal?: TemporalPhase; error?: string };

function factPhase(fact: FactHit): TemporalPhase {
  return fact.temporal ?? temporalPhase(fact.valid_at, fact.invalid_at, new Date());
}

export function QueryPage({
  settings,
  onOpenGraph,
}: {
  settings: Settings | null;
  onOpenGraph: (query: string, focus: GraphFocusTarget | null, groupId?: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("facts");
  const [query, setQuery] = useState("");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
  const [limit, setLimit] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [facts, setFacts] = useState<FactHit[] | null>(null);
  const [nodes, setNodes] = useState<MemoryNode[] | null>(null);
  const [episodes, setEpisodes] = useState<MemoryEpisode[] | null>(null);

  useEffect(() => {
    const next = settings?.groupId;
    if (!next) return;
    setGroupId((current) => (current === "main" ? next : current));
  }, [settings?.groupId]);

  async function search() {
    setError(null);
    if (tab !== "episodes" && !query.trim()) {
      setError("查询词不能是空的");
      return;
    }
    setBusy(true);
    try {
      if (tab === "facts") {
        const body = await api<{ facts?: FactHit[]; error?: string }>("/api/query/facts", {
          method: "POST",
          body: JSON.stringify({ query, groupId, limit }),
        });
        if (body.error || !body.facts) throw new ApiError(body.error || "查询失败");
        setFacts(body.facts);
      } else if (tab === "nodes") {
        const body = await api<{ nodes?: MemoryNode[]; error?: string }>("/api/query/nodes", {
          method: "POST",
          body: JSON.stringify({ query, groupId, limit }),
        });
        if (body.error || !body.nodes) throw new ApiError(body.error || "查询失败");
        setNodes(body.nodes);
      } else {
        const body = await api<{ episodes?: MemoryEpisode[]; error?: string }>("/api/query/episodes", {
          method: "POST",
          body: JSON.stringify({ groupId, limit }),
        });
        if (body.error || !body.episodes) throw new ApiError(body.error || "查询失败");
        setEpisodes(body.episodes);
      }
    } catch (caught) {
      if (tab === "facts") setFacts(null);
      else if (tab === "nodes") setNodes(null);
      else setEpisodes(null);
      setError(caught instanceof Error ? caught.message : "查询失败");
    } finally {
      setBusy(false);
    }
  }

  const shown = tab === "facts" ? facts : tab === "nodes" ? nodes : episodes;
  const count = shown?.length;

  return (
    <section className="page">
      <div className="page-head">
        <h2>查询</h2>
        <p>事实和节点需要查询词。近期片段按分组读取，不跑语义搜索。事实上的时间状态与图谱相同。</p>
      </div>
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
              setTab(id);
              setError(null);
              setLimit((current) => Math.min(current, id === "nodes" ? 50 : id === "episodes" ? 30 : 80));
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        className="toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        {tab === "episodes" ? null : (
          <input
            aria-label="查询词"
            value={query}
            placeholder={tab === "facts" ? "搜事实" : "搜节点"}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <input aria-label="分组" value={groupId} onChange={(event) => setGroupId(event.target.value)} />
        <input
          aria-label="条数"
          type="number"
          min={1}
          max={tab === "nodes" ? 50 : tab === "episodes" ? 30 : 80}
          value={limit}
          onChange={(event) => setLimit(Number(event.target.value))}
        />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "搜索中" : "搜索"}
        </button>
      </form>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {count != null && !error ? (
        <p className="hint">
          找到 {count} 条。
          {tab !== "episodes" && query.trim() ? (
            <button type="button" className="text-button" onClick={() => onOpenGraph(query.trim(), null, groupId)}>
              在图谱中查看这次搜索
            </button>
          ) : null}
        </p>
      ) : null}
      <div className="results">
        {tab === "facts"
          ? (facts ?? []).map((fact) => {
              const phase = factPhase(fact);
              return (
                <article key={fact.uuid} className="result">
                  <h3>{fact.fact}</h3>
                  <p className="meta">
                    关系 {fact.name} · group {fact.group_id} · <span className={`temporal temporal-${phase}`}>{TEMPORAL_LABEL[phase]}</span> ·{" "}
                    {formatBeijing(fact.valid_at)}
                  </p>
                  <p className="mono">{fact.uuid}</p>
                  <EpisodeSources groupId={fact.group_id || groupId} uuids={fact.episodes} />
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => onOpenGraph(fact.fact, { kind: "fact", uuid: fact.uuid }, fact.group_id || groupId)}
                  >
                    在图谱中查看
                  </button>
                </article>
              );
            })
          : null}
        {tab === "nodes"
          ? (nodes ?? []).map((node) => (
              <article key={node.uuid} className="result">
                <h3>{node.name}</h3>
                <p className="meta">
                  {node.labels.join(" · ") || "无标签"} · {formatBeijing(node.created_at)}
                </p>
                {node.summary ? <p>{node.summary}</p> : null}
                <p className="mono">{node.uuid}</p>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => onOpenGraph(node.name, { kind: "node", uuid: node.uuid }, node.group_id || groupId)}
                >
                  在图谱中查看
                </button>
              </article>
            ))
          : null}
        {tab === "episodes"
          ? (episodes ?? []).map((episode) => (
              <article key={episode.uuid} className="result">
                <h3>{episode.name}</h3>
                <p className="meta">
                  {episode.source} · {episode.source_description || "无来源说明"} · {formatBeijing(episode.created_at)}
                </p>
                <p>{episode.content}</p>
                <p className="mono">{episode.uuid}</p>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() =>
                    onOpenGraph(episode.name, { kind: "episode", uuid: episode.uuid }, episode.group_id || groupId)
                  }
                >
                  在图谱中查看
                </button>
              </article>
            ))
          : null}
      </div>
    </section>
  );
}
