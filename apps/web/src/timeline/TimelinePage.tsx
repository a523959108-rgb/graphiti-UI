import { useEffect, useMemo, useState } from "react";
import {
  ENTITY_TIMELINE_RULE,
  ENTITY_TIMELINE_SCOPE,
  TEMPORAL_LABEL,
  TIMELINE_OPEN_LABEL,
  buildEntityTimeline,
  mergeTimelineFacts,
  reviewFactFromLink,
  selectEntityTimelineFacts,
  timelineTraceRequest,
  type MemoryEpisode,
  type MemoryFact,
  type ReviewFact,
  type Subgraph,
  type TimelineEntry,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import type { GraphIntent } from "../intent";
import { Button, Feedback } from "../ui";
import type { TimelineBundle } from "./handoff";
import "./timeline.css";

interface EpisodeTrace {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
}

export function TimelinePage({
  bundle,
  onOpenGraph,
  onReturnQuery,
  onReturnGraph,
  onGoQuery,
}: {
  bundle: TimelineBundle | null;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
  onReturnQuery: () => void;
  onReturnGraph: () => void;
  onGoQuery: () => void;
}) {
  const [extraFacts, setExtraFacts] = useState<ReviewFact[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [resolvedName, setResolvedName] = useState("");
  const [resolvedLabels, setResolvedLabels] = useState<string[]>([]);
  const [supplementNote, setSupplementNote] = useState<string | null>(null);
  const [supplementError, setSupplementError] = useState<string | null>(null);
  const [supplementing, setSupplementing] = useState(false);
  const [traces, setTraces] = useState<Record<string, EpisodeTrace>>({});
  const [traceBusy, setTraceBusy] = useState<string | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);

  useEffect(() => {
    if (!bundle) return;
    let cancelled = false;
    setExtraFacts([]);
    setNames(new Map());
    setResolvedName(bundle.entity.name);
    setResolvedLabels(bundle.entity.labels);
    setSupplementNote(null);
    setSupplementError(null);
    setTraces({});
    setTraceError(null);
    setSupplementing(true);
    api<{ subgraph: Subgraph }>("/api/graph", {
      method: "POST",
      body: JSON.stringify({
        query: bundle.entity.name.trim(),
        groupId: bundle.entity.groupId,
        centerNodeUuid: bundle.entity.uuid,
        limit: 70,
        focus: { kind: "node", uuid: bundle.entity.uuid },
      }),
    })
      .then((body) => {
        if (cancelled) return;
        const foundNames = new Map(body.subgraph.nodes.map((node) => [node.id, node.name]));
        const touching = selectEntityTimelineFacts(
          body.subgraph.links.map((link) => reviewFactFromLink(link, foundNames)),
          bundle.entity.uuid,
          bundle.entity.groupId,
        );
        setNames(foundNames);
        setExtraFacts(touching);
        const node = body.subgraph.nodes.find((item) => item.id === bundle.entity.uuid);
        if (node) {
          if (!bundle.entity.name.trim()) setResolvedName(node.name);
          if (bundle.entity.labels.length === 0 && node.labels.length > 0) setResolvedLabels(node.labels);
        }
        setSupplementNote(
          touching.length > 0
            ? "已用现有图谱接口按这个实体补过一次邻域，并保留打开时间线时已经加载的事实。不同 UUID 不会被合并。"
            : "图谱接口这次没有带回更多连到这个实体的关系。时间线仍使用打开时已经加载的事实。",
        );
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setSupplementError(caught instanceof Error ? caught.message : "没能用图谱接口补齐关系");
      })
      .finally(() => {
        if (!cancelled) setSupplementing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bundle]);

  const now = useMemo(() => new Date(), [bundle?.nonce, extraFacts]);
  const timeline = useMemo(() => {
    if (!bundle) return null;
    const merged = mergeTimelineFacts(withDisplayNames(bundle.facts, names), extraFacts);
    return buildEntityTimeline({
      entityUuid: bundle.entity.uuid,
      facts: merged,
      now,
      groupId: bundle.entity.groupId,
    });
  }, [bundle, extraFacts, names, now]);

  async function traceFact(fact: ReviewFact) {
    const request = timelineTraceRequest(fact);
    if (request.uuids.length === 0) {
      setTraces((current) => ({
        ...current,
        [fact.uuid]: { episodes: [], missing: [], rangeNote: "这条事实没有来源 UUID。" },
      }));
      return;
    }
    setTraceBusy(fact.uuid);
    setTraceError(null);
    try {
      const body = await api<EpisodeTrace>("/api/episodes/trace", {
        method: "POST",
        body: JSON.stringify(request),
      });
      setTraces((current) => ({ ...current, [fact.uuid]: body }));
    } catch (caught) {
      setTraceError(caught instanceof Error ? caught.message : "溯源失败");
    } finally {
      setTraceBusy(null);
    }
  }

  function openFact(fact: ReviewFact) {
    const memoryFact: MemoryFact = {
      uuid: fact.uuid,
      name: fact.name,
      fact: fact.fact,
      source_node_uuid: fact.source_node_uuid,
      target_node_uuid: fact.target_node_uuid,
      group_id: fact.group_id,
      created_at: fact.created_at ?? null,
      valid_at: fact.valid_at,
      invalid_at: fact.invalid_at,
      expired_at: fact.expired_at ?? null,
      episodes: [...fact.episodes],
      attributes: {},
    };
    onOpenGraph({
      kind: "fact",
      query: fact.fact,
      highlight: fact.uuid,
      groupId: fact.group_id,
      fact: memoryFact,
    });
  }

  const entityLabel = resolvedName.trim() || bundle?.entity.name || bundle?.entity.uuid || "";

  return (
    <section className="page timeline-page">
      <div className="page-head split">
        <div>
          <h2>时间线</h2>
          <p>看一个人、项目或设备的关系从何时开始、何时失效，以及哪条片段把它记进来。时间都是北京时间。</p>
        </div>
        {bundle?.origin === "query" ? (
          <Button variant="secondary" onClick={onReturnQuery}>
            返回查询
          </Button>
        ) : null}
        {bundle?.origin === "graph" ? (
          <Button variant="secondary" onClick={onReturnGraph}>
            返回图谱
          </Button>
        ) : null}
      </div>

      {supplementError ? <div className="banner banner-danger">{supplementError}</div> : null}
      {traceError ? <div className="banner banner-danger">{traceError}</div> : null}

      {bundle == null || timeline == null ? (
        <Feedback tone="empty" title="还没有选中实体" action={<Button onClick={onGoQuery}>去查询</Button>}>
          在查询结果里打开出发实体或目标实体的时间线。样例可搜索「待核对样例」，再从一条事实进入。
        </Feedback>
      ) : (
        <>
          <article className="card timeline-entity">
            <div className="badge-row">
              {(resolvedLabels.length > 0 ? resolvedLabels : ["Entity"]).map((label) => (
                <span key={label} className="tag-pill">
                  {label}
                </span>
              ))}
              <span className="tag-pill tag-muted">分组 {bundle.entity.groupId}</span>
            </div>
            <h3>{entityLabel}</h3>
            <p className="timeline-uuid">{bundle.entity.uuid}</p>
            <p className="meta">
              {bundle.origin === "graph" ? "从当前子图打开，含当时已加载、但默认不画的已失效边。" : "从查询结果打开。"}
              {supplementing ? " 正在用现有图谱接口补齐。" : ""}
            </p>
            {supplementNote ? <p className="hint">{supplementNote}</p> : null}
          </article>

          {timeline.groups.length === 0 ? (
            <p className="hint">这次加载的事实里，没有连到这个实体的关系。没被查询或子图带出来的历史边不会出现在这里。</p>
          ) : (
            timeline.groups.map((group) => (
              <section key={group.name || "unnamed"} className="card timeline-group">
                <h3>{group.name.trim() || "（未命名关系）"}</h3>
                <p className="meta">{group.entries.length} 条，按起始时间排列。时间均为北京时间。</p>
                <div className="timeline-readout">
                  {handoverSentences(group.entries).map((line) => (
                    <p key={line} className="hint">
                      {line}
                    </p>
                  ))}
                  {overlapSentences(group.entries).map((line) => (
                    <p key={line} className="hint">
                      {line}
                    </p>
                  ))}
                </div>
                <ol className="timeline-rail">
                  {group.entries.map((item) => (
                    <li key={item.fact.uuid} className="timeline-item">
                      <div className="timeline-spine" aria-hidden="true">
                        <span className="timeline-dot" />
                      </div>
                      <TimelineCard
                        entry={item}
                        trace={traces[item.fact.uuid]}
                        traceBusy={traceBusy === item.fact.uuid}
                        onOpen={() => openFact(item.fact)}
                        onTrace={() => void traceFact(item.fact)}
                      />
                    </li>
                  ))}
                </ol>
              </section>
            ))
          )}
        </>
      )}

      <details className="fold">
        <summary>时间线怎么排</summary>
        <p>{ENTITY_TIMELINE_SCOPE}</p>
        <p>{ENTITY_TIMELINE_RULE}</p>
      </details>
    </section>
  );
}

function TimelineCard({
  entry,
  trace,
  traceBusy,
  onOpen,
  onTrace,
}: {
  entry: TimelineEntry;
  trace: EpisodeTrace | undefined;
  traceBusy: boolean;
  onOpen: () => void;
  onTrace: () => void;
}) {
  const counterpart = entry.counterpartName?.trim() || entry.counterpartUuid;
  return (
    <article className="card timeline-card">
      <div className="badge-row">
        <span className={`state-pill state-${entry.phase}`}>{TEMPORAL_LABEL[entry.phase]}</span>
        <span className="tag-pill">{entry.direction === "outgoing" ? "指向对端" : "来自对端"}</span>
        {entry.handoverFrom.length > 0 || entry.handoverTo.length > 0 ? (
          <span className="timeline-kind">清晰交接</span>
        ) : null}
        {entry.overlapUuids.length > 0 ? <span className="timeline-kind timeline-kind-overlap">有效期重叠</span> : null}
      </div>
      <h3>{counterpart}</h3>
      <p className="meta">对端</p>
      <p className="timeline-uuid">{entry.counterpartUuid}</p>
      <p className="meta">起始 {formatBeijing(entry.fact.valid_at)}</p>
      <p className="meta">
        失效 {entry.remainsOpen ? TIMELINE_OPEN_LABEL : formatBeijing(entry.fact.invalid_at)}
      </p>
      {entry.fact.expired_at ? (
        <p className="hint">expired_at {formatBeijing(entry.fact.expired_at)}。单独出现不表示这条事实已失效。</p>
      ) : null}
      <h3>
        <button type="button" className="text-button" onClick={onOpen}>
          {entry.fact.fact}
        </button>
      </h3>
      <p className="timeline-uuid">{entry.fact.uuid}</p>
      <div>
        <p className="meta">引入片段</p>
        {entry.fact.episodes.length === 0 ? <p className="hint">没有来源 UUID</p> : null}
        {entry.fact.episodes.map((uuid) => (
          <p key={uuid} className="timeline-uuid">
            {uuid}
          </p>
        ))}
      </div>
      <div className="button-row">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpen}>
          在图谱中查看
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={traceBusy} onClick={onTrace}>
          {traceBusy ? "读取来源…" : "查看来源"}
        </button>
      </div>
      {trace ? <TraceList trace={trace} /> : null}
    </article>
  );
}

function TraceList({ trace }: { trace: EpisodeTrace }) {
  return (
    <div className="timeline-source">
      {trace.episodes.map((episode) => (
        <article key={episode.uuid}>
          <strong>{episode.name || "未命名片段"}</strong>
          <p className="timeline-uuid">{episode.uuid}</p>
          <p className="meta">
            {formatBeijing(episode.created_at)} · {episode.source_description || "无来源说明"}
          </p>
          <p>{episode.content || "这次没有读到正文。"}</p>
        </article>
      ))}
      {trace.missing.map((uuid) => (
        <p key={uuid} className="timeline-uuid">
          读不到正文：{uuid}
        </p>
      ))}
      {trace.rangeNote ? <p className="hint">{trace.rangeNote}</p> : null}
    </div>
  );
}

function withDisplayNames(facts: readonly ReviewFact[], names: ReadonlyMap<string, string>): ReviewFact[] {
  return facts.map((fact) => ({
    ...fact,
    sourceName: fact.sourceName?.trim() ? fact.sourceName : names.get(fact.source_node_uuid) ?? fact.sourceName ?? null,
    targetName: fact.targetName?.trim() ? fact.targetName : names.get(fact.target_node_uuid) ?? fact.targetName ?? null,
  }));
}

function counterpartLabel(entry: TimelineEntry): string {
  return entry.counterpartName?.trim() || entry.counterpartUuid;
}

function handoverSentences(entries: readonly TimelineEntry[]): string[] {
  const byId = new Map(entries.map((entry) => [entry.fact.uuid, entry]));
  const lines: string[] = [];
  for (const entry of entries) {
    for (const nextId of entry.handoverTo) {
      const next = byId.get(nextId);
      if (!next) continue;
      const moment = formatBeijing(entry.fact.invalid_at);
      lines.push(
        `${counterpartLabel(entry)} 在 ${moment} 这一刻起不再有效，${counterpartLabel(next)} 从同一时刻接手。这一刻之前是 ${counterpartLabel(entry)}。这是清晰交接，不是重叠。`,
      );
    }
  }
  return lines;
}

function overlapSentences(entries: readonly TimelineEntry[]): string[] {
  const byId = new Map(entries.map((entry) => [entry.fact.uuid, entry]));
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const entry of entries) {
    for (const otherId of entry.overlapUuids) {
      const key = [entry.fact.uuid, otherId].sort().join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const other = byId.get(otherId);
      if (!other) continue;
      lines.push(`${counterpartLabel(entry)} 与 ${counterpartLabel(other)} 的有效期重叠，两段都保留，不会合并。`);
    }
  }
  return lines;
}
