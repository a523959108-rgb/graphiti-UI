import { useEffect, useMemo, useState } from "react";
import {
  MEMORY_REVIEW_CONFLICT_RULE,
  MEMORY_REVIEW_DUPLICATE_RULE,
  MEMORY_REVIEW_SCOPE,
  TEMPORAL_LABEL,
  findMemoryReviewGroups,
  splitReviewedGroups,
  temporalPhase,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryReview,
  type ReviewFact,
  type ReviewGroup,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import type { GraphIntent } from "../intent";
import { CorrectionForm, CorrectionLaunchButton } from "../receipts";
import { Button, Feedback } from "../ui";
import type { ReviewBundle } from "./handoff";
import { loadMemoryReviews, markMemoryReview, unmarkMemoryReview } from "./reviewClient";
import "./review.css";

interface EpisodeTrace {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
}

export function ReviewPage({
  bundle,
  onOpenGraph,
  onReturnQuery,
  onReturnGraph,
  onGoQuery,
}: {
  bundle: ReviewBundle | null;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
  onReturnQuery: () => void;
  onReturnGraph: () => void;
  onGoQuery: () => void;
}) {
  const [reviews, setReviews] = useState<MemoryReview[]>([]);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [traces, setTraces] = useState<Record<string, EpisodeTrace>>({});
  const [traceBusy, setTraceBusy] = useState<string | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadMemoryReviews()
      .then((next) => {
        if (!cancelled) {
          setReviews(next);
          setReviewError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) setReviewError(caught instanceof Error ? caught.message : "读不到已核对记录");
      });
    return () => {
      cancelled = true;
    };
  }, [bundle?.nonce]);

  const groups = useMemo(() => findMemoryReviewGroups(bundle?.facts ?? []), [bundle]);
  const split = useMemo(() => splitReviewedGroups(groups, reviews), [groups, reviews]);
  const now = new Date();

  async function changeReview(group: ReviewGroup, action: "mark" | "unmark") {
    setBusyId(group.id);
    setReviewError(null);
    try {
      const next =
        action === "mark"
          ? await markMemoryReview(group.groupId, group.factUuids)
          : await unmarkMemoryReview(group.groupId, group.factUuids);
      setReviews(next);
    } catch (caught) {
      setReviewError(caught instanceof Error ? caught.message : "保存已核对记录失败");
    } finally {
      setBusyId(null);
    }
  }

  async function traceFact(fact: ReviewFact) {
    if (fact.episodes.length === 0) {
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
        body: JSON.stringify({ groupId: fact.group_id, uuids: fact.episodes }),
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
      episodes: [...(fact.episodes ?? [])],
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

  return (
    <section className="page review-page">
      <div className="page-head split">
        <div>
          <h2>待核对</h2>
          <p>在已经加载的事实里找出可能冲突或可能重复的一组，并排看有效期和来源。时间都是北京时间。</p>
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

      {reviewError ? <div className="banner banner-danger">{reviewError}</div> : null}
      {traceError ? <div className="banner banner-danger">{traceError}</div> : null}

      {bundle == null ? (
        <Feedback
          tone="empty"
          title="还没有交来事实"
          action={
            <Button onClick={onGoQuery}>去查询</Button>
          }
        >
          先搜索事实，再点「待核对这些事实」。样例模式可以搜索「待核对样例」。
        </Feedback>
      ) : (
        <>
          <p className="meta">
            本次分析 {bundle.facts.length} 条已加载事实
            {bundle.origin === "query" ? "（当次事实查询结果，不按截至日期再筛）" : "（当前子图里已经画出的边）"}
            。
          </p>
          {bundle.facts.length === 0 ? <p className="hint">这次没有交来事实。</p> : null}
          {bundle.facts.length > 0 && split.pending.length === 0 && split.reviewed.length === 0 ? (
            <p className="hint">这批事实里没有冲突，也没有可能重复。</p>
          ) : null}
          {split.pending.length > 0 || split.reviewed.length > 0 ? (
            <>
              <GroupSection
                title="待处理"
                empty="待处理里没有分组。"
                groups={split.pending}
                now={now}
                busyId={busyId}
                correctingId={correctingId}
                traces={traces}
                traceBusy={traceBusy}
                actionLabel="标记已核对"
                onAction={(group) => void changeReview(group, "mark")}
                onOpenFact={openFact}
                onTrace={(fact) => void traceFact(fact)}
                onCorrect={setCorrectingId}
              />
              {split.reviewed.length > 0 ? (
                <GroupSection
                  title="已核对"
                  empty=""
                  groups={split.reviewed}
                  now={now}
                  busyId={busyId}
                  correctingId={correctingId}
                  traces={traces}
                  traceBusy={traceBusy}
                  actionLabel="取消核对"
                  reviewed
                  onAction={(group) => void changeReview(group, "unmark")}
                  onOpenFact={openFact}
                  onTrace={(fact) => void traceFact(fact)}
                  onCorrect={setCorrectingId}
                />
              ) : null}
            </>
          ) : null}
        </>
      )}

      <details className="fold">
        <summary>匹配规则</summary>
        <p>{MEMORY_REVIEW_SCOPE}</p>
        <p>{MEMORY_REVIEW_CONFLICT_RULE}</p>
        <p>{MEMORY_REVIEW_DUPLICATE_RULE}</p>
      </details>
    </section>
  );
}

function GroupSection({
  title,
  empty,
  groups,
  now,
  busyId,
  correctingId,
  traces,
  traceBusy,
  actionLabel,
  reviewed,
  onAction,
  onOpenFact,
  onTrace,
  onCorrect,
}: {
  title: string;
  empty: string;
  groups: ReviewGroup[];
  now: Date;
  busyId: string | null;
  correctingId: string | null;
  traces: Record<string, EpisodeTrace>;
  traceBusy: string | null;
  actionLabel: string;
  reviewed?: boolean;
  onAction: (group: ReviewGroup) => void;
  onOpenFact: (fact: ReviewFact) => void;
  onTrace: (fact: ReviewFact) => void;
  onCorrect: (uuid: string | null) => void;
}) {
  return (
    <div className="review-section">
      <h3>{title}</h3>
      {groups.length === 0 && empty ? <p className="hint">{empty}</p> : null}
      {groups.map((group) => (
        <article key={group.id} className="card review-group">
          <div className="review-group-head">
            <div className="badge-row">
              <span className={reviewed ? "review-kind review-kind-done" : group.kind === "conflict" ? "review-kind review-kind-conflict" : "review-kind review-kind-duplicate"}>
                {reviewed ? "已核对" : group.kind === "conflict" ? "冲突" : "可能重复"}
              </span>
              <span className="tag-pill">分组 {group.groupId}</span>
              <span className="tag-pill tag-muted">{group.facts.length} 条</span>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === group.id} onClick={() => onAction(group)}>
              {busyId === group.id ? "保存中…" : actionLabel}
            </button>
          </div>
          <p className="hint">{group.reason}</p>
          <div className="review-facts">
            {group.facts.map((fact) => {
              const phase = temporalPhase(fact.valid_at, fact.invalid_at, now);
              const trace = traces[fact.uuid];
              return (
                <article key={fact.uuid} className="card review-fact">
                  <div className="badge-row">
                    <span className={`state-pill state-${phase}`}>{TEMPORAL_LABEL[phase]}</span>
                    <span className="tag-pill">{fact.name}</span>
                  </div>
                  <h3>
                    <button type="button" className="text-button" onClick={() => onOpenFact(fact)}>
                      {fact.fact}
                    </button>
                  </h3>
                  <p className="review-uuid">{fact.uuid}</p>
                  <p className="meta">
                    有效自 {formatBeijing(fact.valid_at)} · 失效于 {formatBeijing(fact.invalid_at)}
                  </p>
                  {fact.expired_at ? (
                    <p className="hint">expired_at {formatBeijing(fact.expired_at)}。单独出现不表示这条事实已失效。</p>
                  ) : null}
                  <p className="meta">
                    出发 {fact.sourceName ? `${fact.sourceName} · ` : null}
                    <span className="review-uuid">{fact.source_node_uuid}</span>
                  </p>
                  <p className="meta">
                    目标 {fact.targetName ? `${fact.targetName} · ` : null}
                    <span className="review-uuid">{fact.target_node_uuid}</span>
                  </p>
                  <div>
                    <p className="meta">来源</p>
                    {fact.episodes.length === 0 ? <p className="hint">没有来源 UUID</p> : null}
                    {fact.episodes.map((uuid) => (
                      <p key={uuid} className="review-uuid">
                        {uuid}
                      </p>
                    ))}
                  </div>
                  <div className="button-row">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenFact(fact)}>
                      在图谱中查看
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={traceBusy === fact.uuid} onClick={() => onTrace(fact)}>
                      {traceBusy === fact.uuid ? "读取来源…" : "查看来源"}
                    </button>
                    <CorrectionLaunchButton onLaunch={() => onCorrect(correctingId === fact.uuid ? null : fact.uuid)} />
                  </div>
                  {trace ? <TraceList trace={trace} /> : null}
                  {correctingId === fact.uuid ? (
                    <CorrectionForm
                      target={{
                        uuid: fact.uuid,
                        name: fact.name,
                        fact: fact.fact,
                        groupId: fact.group_id,
                        validAt: fact.valid_at,
                        invalidAt: fact.invalid_at,
                      }}
                      onCancel={() => onCorrect(null)}
                    />
                  ) : null}
                </article>
              );
            })}
          </div>
        </article>
      ))}
    </div>
  );
}

function TraceList({ trace }: { trace: EpisodeTrace }) {
  return (
    <div className="review-source">
      {trace.episodes.map((episode) => (
        <article key={episode.uuid}>
          <strong>{episode.name || "未命名片段"}</strong>
          <p className="review-uuid">{episode.uuid}</p>
          <p className="meta">
            {formatBeijing(episode.created_at)} · {episode.source_description || "无来源说明"}
          </p>
          <p>{episode.content || "这次没有读到正文。"}</p>
        </article>
      ))}
      {trace.missing.map((uuid) => (
        <p key={uuid} className="review-uuid">
          读不到正文：{uuid}
        </p>
      ))}
      {trace.rangeNote ? <p className="hint">{trace.rangeNote}</p> : null}
    </div>
  );
}
