import { useMemo, useState } from "react";
import {
  HANDOFF_CITATION_DRIFT_SCOPE,
  HANDOFF_DRIFT_MARK_LABEL,
  citationKey,
  handoffDriftDifference,
  handoffDriftMarks,
  handoffDriftRank,
  handoffSourceDelta,
  type CitationCheckItem,
  type HandoffCitationDriftView,
  type HandoffDriftMark,
} from "@graphiti-ui/domain";
import { EvidenceColumn } from "../citation/citationView";
import "../citation/citation.css";
import { formatBeijing } from "../format";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone as UiStatusTone } from "../ui";
import { loadHandoffCitationDrift } from "./handoffClient";

/**
 * 从这次 run 的交接里手动复核派单时冻结的事实。
 * 不接收分组：服务端只读 DispatchHandoff 上的原任务快照。
 */
export function HandoffCitationDrift({ runId }: { runId: string }) {
  const [report, setReport] = useState<HandoffCitationDriftView | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = useMemo(() => [...(report?.items ?? [])].sort((left, right) => handoffDriftRank(left) - handoffDriftRank(right)), [report]);
  const selected = items.find((item) => citationKey(item.groupId, item.factUuid) === selectedKey) ?? null;

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const next = await loadHandoffCitationDrift(runId);
      setReport(next);
      const ordered = [...next.items].sort((left, right) => handoffDriftRank(left) - handoffDriftRank(right));
      const first = ordered[0];
      setSelectedKey(first ? citationKey(first.groupId, first.factUuid) : null);
      setDetailOpen(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "这次没有复核成");
    } finally {
      setBusy(false);
    }
  }

  const markCount = { current: 0, expired: 0, historical: 0, unverifiable: 0, timeout: 0 };
  for (const item of report?.items ?? []) {
    for (const mark of handoffDriftMarks(item)) markCount[mark] += 1;
  }

  return (
    <section className="handoff-drift" aria-label="引用变化">
      <div className="handoff-drift-head">
        <div>
          <h3 className="ui-section-title">引用变化</h3>
          <p className="ui-meta">{HANDOFF_CITATION_DRIFT_SCOPE}</p>
        </div>
        <Button loading={busy} onClick={() => void check()}>
          {busy ? "正在复核…" : report ? "再查一次" : "按冻结快照复核"}
        </Button>
      </div>
      {busy && !report ? <Feedback tone="loading" title="正在按 UUID 复核" /> : null}
      {error ? (
        <Feedback
          tone="error"
          title="这次没有复核成"
          action={
            <Button variant="secondary" onClick={() => void check()} disabled={busy}>
              再查一次
            </Button>
          }
        >
          {error} 派单、草稿和交接单都还是原样。
        </Feedback>
      ) : null}
      {report?.emptyReason ? (
        <Feedback
          tone="empty"
          title="没有可复核的冻结引用"
          action={
            <Button variant="secondary" loading={busy} onClick={() => void check()}>
              再查一次
            </Button>
          }
        >
          {report.emptyReason}
          {report.groupId ? ` 分组 ${report.groupId} 来自派单时的任务快照。` : ""}
        </Feedback>
      ) : null}
      {report && !report.emptyReason ? (
        <>
          <div className="handoff-origin-row" aria-label="复核结果">
            <StatusLabel tone="neutral">分组 {report.groupId}</StatusLabel>
            <StatusLabel tone="success">仍有效 {markCount.current}</StatusLabel>
            <StatusLabel tone="danger">已失效 {markCount.expired}</StatusLabel>
            <StatusLabel tone="warning">历史引用 {markCount.historical}</StatusLabel>
            <StatusLabel tone="warning">超时 {markCount.timeout}</StatusLabel>
            <StatusLabel tone="neutral">无法核实 {markCount.unverifiable}</StatusLabel>
            <span className="ui-meta">复核时间 {formatBeijing(report.checkedAt)}</span>
          </div>
          <div className="ui-evidence-block">
            <p className="ui-meta">实现结论</p>
            <p className="ui-evidence-body">{report.implementationConclusion || "实现结论还没有记下。"}</p>
            <p className="ui-meta">对照冻结快照和现在读到的事实，判断这句结论是否已经过时。这次复核不会改它，也不会写入 Graphiti。</p>
          </div>
          <Workspace
            listLabel="冻结引用"
            detailLabel="和现在的区别"
            listTitle="派单时的事实"
            detailTitle={selected ? "关键区别" : "选择一条引用"}
            detailOpen={detailOpen}
            onCloseDetail={() => setDetailOpen(false)}
            list={
              <SelectableList
                label="冻结引用"
                items={items}
                selectedKey={selectedKey}
                getKey={(item) => citationKey(item.groupId, item.factUuid)}
                onSelect={(item) => {
                  setSelectedKey(citationKey(item.groupId, item.factUuid));
                  setDetailOpen(true);
                }}
                renderItem={(item) => <DriftRow item={item} />}
              />
            }
            detail={selected ? <DriftDetail item={selected} /> : <p className="ui-meta">选择左边一条，查看正文、有效期和来源 UUID 的前后差别。</p>}
          />
        </>
      ) : null}
    </section>
  );
}

function DriftRow({ item }: { item: CitationCheckItem }) {
  return (
    <>
      <span className="ui-row-title">{item.previous.fact || item.factUuid}</span>
      <span className="ui-row-meta">
        {handoffDriftMarks(item).map((mark) => (
          <StatusLabel key={mark} tone={markTone(mark)}>
            {HANDOFF_DRIFT_MARK_LABEL[mark]}
          </StatusLabel>
        ))}
        {item.textChanged ? <StatusLabel tone="warning">正文变化</StatusLabel> : null}
        {item.validityChanged ? <StatusLabel tone="warning">有效期变化</StatusLabel> : null}
        {item.sourcesChanged ? <StatusLabel tone="warning">来源变化</StatusLabel> : null}
      </span>
    </>
  );
}

function DriftDetail({ item }: { item: CitationCheckItem }) {
  const delta = handoffSourceDelta(item);
  const [copied, setCopied] = useState(false);
  return (
    <div className="handoff-drift-detail">
      <div className="handoff-origin-row">
        {handoffDriftMarks(item).map((mark) => (
          <StatusLabel key={mark} tone={markTone(mark)}>
            {HANDOFF_DRIFT_MARK_LABEL[mark]}
          </StatusLabel>
        ))}
      </div>
      <p>{handoffDriftDifference(item)}</p>
      <dl className="ui-definition">
        <dt>事实</dt>
        <dd className="ui-mono">{item.factUuid}</dd>
        <dt>派单来源</dt>
        <dd className="ui-mono">{delta.previous.join("、") || "没有来源 UUID"}</dd>
        <dt>现在来源</dt>
        <dd className="ui-mono">{item.current ? delta.current.join("、") || "没有来源 UUID" : "无法核实"}</dd>
      </dl>
      {delta.added.length > 0 ? <p className="ui-meta">新增来源 {delta.added.join("、")}</p> : null}
      {delta.removed.length > 0 ? <p className="ui-meta">不再引用 {delta.removed.join("、")}</p> : null}
      <Button
        variant="text"
        onClick={() => {
          const write = navigator.clipboard?.writeText.bind(navigator.clipboard);
          if (!write) return;
          void write(item.factUuid).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? "已复制事实 UUID" : "复制事实 UUID"}
      </Button>
      <div className="citation-compare">
        <EvidenceColumn title="派单时冻结" evidence={item.previous} sources={item.previousSources} changed={false} />
        {item.current ? (
          <EvidenceColumn title="现在读到" evidence={item.current} sources={item.currentSources} changed={item.changed} />
        ) : (
          <div className="citation-col">
            <h4>现在读到</h4>
            <p className="citation-fact">{item.lookupFailure === "timeout" ? "复核超时" : "当前无法核实"}</p>
            <p className="citation-meta">左边仍是派单时的快照。可以重新打开后再查。</p>
          </div>
        )}
      </div>
    </div>
  );
}

function markTone(mark: HandoffDriftMark): UiStatusTone {
  if (mark === "expired") return "danger";
  if (mark === "timeout" || mark === "historical") return "warning";
  if (mark === "unverifiable") return "neutral";
  return "success";
}
