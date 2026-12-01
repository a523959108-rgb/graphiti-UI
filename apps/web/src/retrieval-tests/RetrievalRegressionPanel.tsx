import { useState } from "react";
import {
  RANK_DIRECTION_LABEL,
  REGRESSION_DRIFT_LABEL,
  REGRESSION_STATUS_LABEL,
  TEMPORAL_LABEL,
  type RegressionReport,
  type RegressionStatus,
  type RegressionSuiteSummary,
  type RetrievalCase,
  type RetrievalConnectionIdentity,
} from "@graphiti-ui/domain";
import { formatBeijing } from "../format";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone } from "../ui";

export interface RegressionResponse {
  connection: RetrievalConnectionIdentity;
  reports: RegressionReport[];
  summary: RegressionSuiteSummary;
}

export function RetrievalRegressionPanel({
  cases,
  regression,
  savingId,
  onSave,
}: {
  cases: RetrievalCase[];
  regression: RegressionResponse | null;
  savingId: string | null;
  onSave: (item: RetrievalCase) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const reports = regression?.reports ?? [];
  const rows = reports.flatMap((report) => {
    const item = cases.find((candidate) => candidate.id === report.caseId);
    return item ? [{ report, item }] : [];
  });
  const selected = rows.find((row) => row.item.id === selectedId) ?? rows[0] ?? null;

  if (!regression) return null;
  return (
    <section className="regression-panel" aria-label="回归对照">
      <div className="split">
        <h3>回归对照</h3>
        <p className="hint">
          {regression.connection.mode === "sample" ? "样例" : "实时"} · {regression.connection.endpoint}
        </p>
      </div>
      <p className="hint">
        基线按连接、项目和分组分开。只保存事实 UUID、排名和有效期状态，不保存正文、来源原文或凭证。
      </p>
      <div className="regression-metrics">
        <StatusLabel tone={toneFor(regression.summary.status)}>{REGRESSION_STATUS_LABEL[regression.summary.status]}</StatusLabel>
        <span className="hint">回退 {regression.summary.regression}</span>
        <span className="hint">已恢复 {regression.summary.recovered}</span>
        <span className="hint">没跑完 {regression.summary.partial}</span>
        <span className="hint">配置漂移 {regression.summary.drift}</span>
        <span className="hint">范围不符 {regression.summary.isolated}</span>
      </div>
      {regression.summary.partial > 0 ? (
        <Feedback tone="error" title="有用例这次没有跑完">
          请求失败不记成回退，也不会覆盖基线。已经跑完的用例仍按自己的基线对照。
        </Feedback>
      ) : null}
      {rows.length === 0 ? (
        <Feedback tone="empty" title="还没有用例可以对照">
          载入样例并重跑之后，可以把一次跑完的结果存成基线。
        </Feedback>
      ) : (
        <Workspace
          listLabel="回归用例"
          detailLabel="对照详情"
          listTitle={`用例 ${rows.length}`}
          detailTitle={selected ? selected.item.title || `「${selected.item.query}」` : "对照详情"}
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <SelectableList
              items={rows}
              label="回归用例"
              getKey={(row) => row.item.id}
              selectedKey={selected?.item.id ?? null}
              onSelect={(row) => {
                setSelectedId(row.item.id);
                setDetailOpen(true);
              }}
              renderItem={(row) => (
                <span className="regression-row">
                  <span>{row.item.title || row.item.query}</span>
                  <StatusLabel tone={toneFor(row.report.status)}>{REGRESSION_STATUS_LABEL[row.report.status]}</StatusLabel>
                </span>
              )}
            />
          }
          detail={selected ? <RegressionCaseDetail row={selected} saving={savingId === selected.item.id} onSave={() => onSave(selected.item)} /> : null}
        />
      )}
    </section>
  );
}

export function RegressionCaseDetail({
  row,
  saving,
  onSave,
}: {
  row: { report: RegressionReport; item: RetrievalCase };
  saving: boolean;
  onSave: () => void;
}) {
  const { report, item } = row;
  const completed = item.lastRun != null && !item.expectations.some((exp) => exp.outcome === "failed" || exp.decisionOutcome === "failed");
  return (
    <div className="stack">
      <div className="regression-metrics">
        <StatusLabel tone={toneFor(report.status)}>{REGRESSION_STATUS_LABEL[report.status]}</StatusLabel>
        {report.regressed && report.status !== "regression" ? <StatusLabel tone="danger">有回退</StatusLabel> : null}
      </div>
      <p className="hint">
        项目 {report.project} · 分组 {report.groupId}
        {report.savedAt ? ` · 基线 ${formatBeijing(report.savedAt)}` : ""}
      </p>
      {report.drift.length > 0 ? (
        <p className="hint">配置与基线不一致：{report.drift.map((item) => REGRESSION_DRIFT_LABEL[item]).join("、")}。</p>
      ) : null}
      {report.status === "isolated" && report.otherScope ? (
        <Feedback tone="empty" title="这条基线不参与当前对照">
          它属于{report.otherScope.connection.mode === "sample" ? "样例" : "实时"}连接 {report.otherScope.connection.endpoint}，项目 {report.otherScope.project}，分组 {report.otherScope.groupId}。排名和证据不会拿来判回退。
        </Feedback>
      ) : null}
      {report.status === "partial" ? <p className="hint">这次请求没有完成，不把它记成漏召回或回退。</p> : null}
      {report.status === "none" ? <p className="hint">这次还没有基线。跑完后可以存下当前结果。</p> : null}
      {report.status === "waiting" ? <p className="hint">基线还在。再跑一次才会对照必要证据、有效期、排名和跨分组误召回。</p> : null}
      {report.baselineId && report.status !== "isolated" && report.status !== "partial" && report.status !== "waiting" && report.status !== "none" ? (
        <>
          <h4>必要证据</h4>
          <ul className="retrieval-uuid-list">
            {report.requiredEvidence.held.map((uuid) => (
              <li key={`held-${uuid}`}>仍在 <span className="mono">{uuid}</span></li>
            ))}
            {report.requiredEvidence.lost.map((uuid) => (
              <li key={`lost-${uuid}`}>丢失 <span className="mono">{uuid}</span></li>
            ))}
            {report.requiredEvidence.unexpected.map((uuid) => (
              <li key={`unexpected-${uuid}`}>不该出现 <span className="mono">{uuid}</span></li>
            ))}
            {report.requiredEvidence.held.length + report.requiredEvidence.lost.length + report.requiredEvidence.unexpected.length === 0 ? (
              <li>基线没有冻结必要证据</li>
            ) : null}
          </ul>
          <h4>有效与失效</h4>
          <p className="hint">
            基线：有效 {report.activity.baseline.current}，失效 {report.activity.baseline.expired}，尚未生效 {report.activity.baseline.pending}。这次：有效 {report.activity.current.current}，失效 {report.activity.current.expired}，尚未生效 {report.activity.current.pending}。
          </p>
          <ul className="retrieval-uuid-list">
            {report.activity.changed.length === 0 ? <li>有效期状态没有变化</li> : null}
            {report.activity.changed.map((change) => (
              <li key={change.uuid}>
                <span className="mono">{change.uuid}</span> {TEMPORAL_LABEL[change.from]} → {TEMPORAL_LABEL[change.to]}
              </li>
            ))}
          </ul>
          <h4>Top K 排名</h4>
          <ul className="retrieval-uuid-list">
            {report.ranking.map((row) => (
              <li key={`${row.direction}-${row.uuid}`}>
                <span className="mono">{row.uuid}</span> {RANK_DIRECTION_LABEL[row.direction]}
                {row.baselineRank ? `，基线第 ${row.baselineRank} 名` : ""}
                {row.rank ? `，这次第 ${row.rank} 名` : ""}
              </li>
            ))}
          </ul>
          <h4>跨分组误召回</h4>
          <ul className="retrieval-uuid-list">
            {report.crossGroup.length === 0 ? <li>没有别的分组的事实混进这次 Top K</li> : null}
            {report.crossGroup.map((fact) => (
              <li key={fact.uuid}>
                <span className="mono">{fact.uuid}</span> 属于分组 {fact.groupId}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <Button variant="secondary" disabled={!completed} loading={saving} onClick={onSave}>
        把这次运行存为基线
      </Button>
      {!completed ? <p className="hint">只有请求已经跑完的结果才能存成基线。</p> : null}
    </div>
  );
}

export function toneFor(status: RegressionStatus): StatusTone {
  if (status === "match" || status === "recovered") return "success";
  if (status === "regression") return "danger";
  if (status === "partial" || status === "drift") return "warning";
  return "neutral";
}
