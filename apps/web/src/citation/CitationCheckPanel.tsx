import { useMemo, useState } from "react";
import {
  CITATION_BUCKET_LABEL,
  CITATION_CHECK_SCOPE,
  citationKey,
  type CitationBucket,
  type CitationCheckItem,
  type CitationEvidence,
  type CitationSourceRow,
  type TaskCitationSnapshot,
} from "@graphiti-ui/domain";
import { formatBeijing } from "../format";
import { applyTaskCitations, checkTaskCitations, type CitationCheckResponse } from "./citationClient";
import "./citation.css";

const BUCKETS: CitationBucket[] = ["current", "expired", "historical", "unverifiable"];

/**
 * 派单前引用检查。任务预览页传入保存草稿时的事实快照，并用 onDraftChange 收回用户确认后的快照。
 * 无法核实的引用不会被改写。本组件不写导航，也不自己持久化草稿。
 */
export function CitationCheckPanel({
  snapshots,
  onDraftChange,
}: {
  snapshots: TaskCitationSnapshot[];
  onDraftChange: (next: TaskCitationSnapshot[]) => void;
}) {
  const [report, setReport] = useState<CitationCheckResponse | null>(null);
  const [checkedFingerprint, setCheckedFingerprint] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"check" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const fingerprint = JSON.stringify(snapshots);
  const stale = Boolean(report && checkedFingerprint !== fingerprint);
  const grouped = useMemo(() => groupItems(report?.items ?? []), [report]);

  async function check() {
    setBusy("check");
    setError(null);
    setStatus(null);
    try {
      const next = await checkTaskCitations(snapshots);
      setReport(next);
      setCheckedFingerprint(fingerprint);
      setSelected(new Set());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "核实失败");
    } finally {
      setBusy(null);
    }
  }

  async function applySelected() {
    if (!report || stale) return;
    const update = report.items
      .filter((item) => selected.has(citationKey(item.groupId, item.factUuid)) && item.changed && !item.keepSnapshot)
      .map((item) => ({ groupId: item.groupId, factUuid: item.factUuid }));
    if (update.length === 0) return;
    setBusy("apply");
    setError(null);
    try {
      const applied = await applyTaskCitations(snapshots, update);
      onDraftChange(applied.citations);
      const next = await checkTaskCitations(applied.citations);
      setReport(next);
      setCheckedFingerprint(JSON.stringify(applied.citations));
      setSelected(new Set());
      const kept = applied.kept.length;
      setStatus(
        kept > 0
          ? `已按当前依据更新 ${applied.updated.length} 条。${kept} 条暂时无法核实，仍保留旧快照。`
          : `已按当前依据更新 ${applied.updated.length} 条。`,
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "更新草稿失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="citation-panel" aria-label="派单前引用检查">
      <div className="page-head">
        <h2>派单前引用检查</h2>
        <p>{CITATION_CHECK_SCOPE}</p>
      </div>
      <div className="citation-actions">
        <button type="button" className="btn" onClick={() => void check()} disabled={busy !== null || snapshots.length === 0}>
          {busy === "check" ? "正在核实…" : "按分组和 UUID 核实"}
        </button>
        <span className="citation-meta">草稿里 {snapshots.length} 条引用</span>
      </div>
      {error ? (
        <p className="banner banner-danger" role="alert">
          {error}
        </p>
      ) : null}
      {status ? <p className="citation-status">{status}</p> : null}
      {stale ? <p className="citation-status">草稿已经变了，请再核实一次。</p> : null}
      {report && !stale ? (
        <>
          <div className="citation-summary" aria-label="核实结果">
            {BUCKETS.map((bucket) => (
              <span key={bucket} className={`citation-badge citation-badge-${bucket}`}>
                {CITATION_BUCKET_LABEL[bucket]} {report.summary[bucket]}
              </span>
            ))}
            <span className="citation-meta">核实时间 {formatBeijing(report.checkedAt)}</span>
          </div>
          {BUCKETS.map((bucket) => (
            <section key={bucket} className="citation-section" aria-label={CITATION_BUCKET_LABEL[bucket]}>
              <h3>{CITATION_BUCKET_LABEL[bucket]}</h3>
              {grouped[bucket].length === 0 ? <p className="citation-meta">这一类里没有引用。</p> : null}
              {grouped[bucket].map((item) => (
                <CitationCard
                  key={citationKey(item.groupId, item.factUuid)}
                  item={item}
                  selected={selected.has(citationKey(item.groupId, item.factUuid))}
                  disabled={busy !== null}
                  onToggle={() => {
                    const id = citationKey(item.groupId, item.factUuid);
                    setSelected((current) => {
                      const next = new Set(current);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    });
                  }}
                />
              ))}
            </section>
          ))}
          <div className="citation-actions">
            <button type="button" className="btn" onClick={() => void applySelected()} disabled={busy !== null || selected.size === 0}>
              {busy === "apply" ? "正在更新草稿…" : `用所选事实更新草稿（${selected.size}）`}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSelected(new Set());
                setStatus("这次没有更新草稿，旧快照都还在。");
              }}
              disabled={busy !== null || selected.size === 0}
            >
              这次不更新草稿
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

function CitationCard({
  item,
  selected,
  disabled,
  onToggle,
}: {
  item: CitationCheckItem;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const canUpdate = item.changed && !item.keepSnapshot && item.current !== null;
  return (
    <article className="card citation-card" data-bucket={item.bucket} data-fact-uuid={item.factUuid}>
      <div className="citation-card-head">
        <div className="citation-badges">
          <span className={`citation-badge citation-badge-${item.bucket}`}>{item.bucketLabel}</span>
          {item.historicalLabel && item.bucket !== "historical" ? (
            <span className="citation-badge citation-badge-historical">{item.historicalLabel}</span>
          ) : null}
          {item.current ? <span className="citation-badge">{item.current.temporalLabel}</span> : null}
        </div>
        <p className="mono citation-uuid">
          {item.groupId} · {item.factUuid}
        </p>
      </div>
      <p className="citation-detail">{item.detail}</p>
      {item.expiredAtNote ? <p className="citation-meta">{item.expiredAtNote}</p> : null}
      <div className="citation-compare">
        <EvidenceColumn title="草稿依据" evidence={item.previous} sources={item.previousSources} changed={false} />
        {item.current ? (
          <EvidenceColumn title="当前依据" evidence={item.current} sources={item.currentSources} changed={item.changed} />
        ) : (
          <div className="citation-col">
            <h4>当前依据</h4>
            <p className="citation-fact">当前无法核实</p>
            <p className="citation-meta">旧快照留在左边，这次不会改草稿。</p>
          </div>
        )}
      </div>
      {canUpdate ? (
        <label className="citation-check">
          <input type="checkbox" checked={selected} disabled={disabled} onChange={onToggle} />
          <span>用当前依据和来源更新这条草稿</span>
        </label>
      ) : (
        <p className="citation-meta">{item.keepSnapshot ? "暂时无法核实，保留旧快照。" : "依据和来源与草稿快照一致，不必更新。"}</p>
      )}
    </article>
  );
}

function EvidenceColumn({
  title,
  evidence,
  sources,
  changed,
}: {
  title: string;
  evidence: CitationEvidence;
  sources: CitationSourceRow[];
  changed: boolean;
}) {
  return (
    <div className={changed ? "citation-col is-changed" : "citation-col"}>
      <h4>{title}</h4>
      {evidence.name ? <p className="citation-meta">{evidence.name}</p> : null}
      <p className="citation-fact">{evidence.fact || "原文是空的"}</p>
      <p className="citation-meta">
        有效期 {period(evidence.validAt, evidence.invalidAt)} · {evidence.temporalLabel}
      </p>
      <h4>来源</h4>
      <SourceList rows={sources} />
    </div>
  );
}

function SourceList({ rows }: { rows: CitationSourceRow[] }) {
  if (rows.length === 0) return <p className="citation-meta">没有来源 UUID。</p>;
  return (
    <div className="citation-sources">
      {rows.map((row) => (
        <div key={row.uuid} className="citation-source">
          <p className="mono citation-uuid">{row.uuid}</p>
          {row.name ? <p className="citation-meta">{row.name}</p> : null}
          {row.sourceDescription ? <p className="citation-meta">{row.sourceDescription}</p> : null}
          {row.content ? <p>{row.content}</p> : null}
          {row.missingNote ? <p className="citation-meta">{row.missingNote}</p> : null}
          {row.createdAt ? <p className="citation-meta">入库 {formatBeijing(row.createdAt)}</p> : null}
        </div>
      ))}
    </div>
  );
}

function period(validAt: string | null, invalidAt: string | null): string {
  const start = validAt ? formatBeijing(validAt) : "没有生效时间";
  const end = invalidAt ? formatBeijing(invalidAt) : "没有失效时间";
  return `${start} 至 ${end}`;
}

function groupItems(items: CitationCheckItem[]): Record<CitationBucket, CitationCheckItem[]> {
  const grouped: Record<CitationBucket, CitationCheckItem[]> = {
    current: [],
    expired: [],
    historical: [],
    unverifiable: [],
  };
  for (const item of items) grouped[item.bucket].push(item);
  return grouped;
}
