import { useEffect, useState } from "react";
import {
  REGRESSION_STATUS_LABEL,
  RETRIEVAL_VERDICT_LABEL,
  groupRetrievalCases,
  retrievalVerdict,
  summarizeRegression,
  type RetrievalCase,
  type RetrievalSuiteView,
} from "@graphiti-ui/domain";
import { Button, Feedback, SelectableList, StatusLabel, Workspace } from "../ui";
import { RegressionCaseDetail, toneFor, type RegressionResponse } from "./RetrievalRegressionPanel";
import { saveRetrievalSuiteDownload } from "./retrievalSuiteClient";

function scopeModeLabel(mode: RetrievalSuiteView["scope"]["mode"]): string {
  if (mode === "group") return "整个分组";
  if (mode === "cases") return "所选用例";
  return "空范围";
}

export function RetrievalSuitePanel({
  cases,
  extraGroupId,
  running,
  result,
  regression,
  savingId,
  onRun,
  onSave,
}: {
  cases: RetrievalCase[];
  extraGroupId: string | null;
  running: boolean;
  result: RetrievalSuiteView | null;
  regression: RegressionResponse | null;
  savingId: string | null;
  onRun: (body: { groupId: string; caseIds?: string[] }) => void;
  onSave: (item: RetrievalCase) => void;
}) {
  const grouped = groupRetrievalCases(cases);
  const options =
    extraGroupId && !grouped.some((group) => group.groupId === extraGroupId)
      ? [...grouped, { groupId: extraGroupId, cases: [] as RetrievalCase[] }]
      : grouped;
  const optionKey = options.map((group) => group.groupId).join("\n");
  const [groupId, setGroupId] = useState(options[0]?.groupId ?? extraGroupId ?? "main");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [pending, setPending] = useState<"one" | "picked" | "group" | null>(null);

  useEffect(() => {
    const ids = optionKey.split("\n").filter(Boolean);
    if (ids.includes(groupId)) return;
    setGroupId(ids[0] ?? extraGroupId ?? "main");
  }, [optionKey, groupId, extraGroupId]);

  const groupCases = options.find((group) => group.groupId === groupId)?.cases ?? [];
  const groupKey = groupCases.map((item) => item.id).join("\n");

  useEffect(() => {
    const allowed = new Set(groupKey.split("\n").filter(Boolean));
    setPicked((current) => current.filter((id) => allowed.has(id)));
    setFocusId((current) => (current && allowed.has(current) ? current : null));
  }, [groupKey]);

  useEffect(() => {
    if (!running) setPending(null);
  }, [running]);

  const focus = groupCases.find((item) => item.id === focusId) ?? null;
  const liveFocus = focus ? (cases.find((item) => item.id === focus.id) ?? focus) : null;
  const shown = result ? withLatestReports(result, regression) : null;
  const focusReport = liveFocus ? (shown?.reports.find((item) => item.caseId === liveFocus.id) ?? null) : null;
  const selectedGroup = options.some((group) => group.groupId === groupId) ? groupId : (options[0]?.groupId ?? "");

  function togglePick(id: string) {
    setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  function runOne() {
    if (!liveFocus) return;
    setPending("one");
    setDetailOpen(true);
    onRun({ groupId: selectedGroup, caseIds: [liveFocus.id] });
  }

  function runPicked() {
    if (picked.length === 0) return;
    setPending("picked");
    setDetailOpen(true);
    onRun({ groupId: selectedGroup, caseIds: picked });
  }

  function runGroup() {
    if (!selectedGroup) return;
    setPending("group");
    setDetailOpen(true);
    onRun({ groupId: selectedGroup });
  }

  return (
    <section className="retrieval-suite" aria-label="按分组运行">
      <div className="split">
        <h3>按分组运行</h3>
        <p className="hint">已选 {picked.length} 条</p>
      </div>
      <p className="hint">
        选择分组后，可以只跑当前这一条、跑纳入的几条，或跑这个分组里的全部。标题和查询词相同、分组不同的用例不会一起跑。请求失败会留下上次成功的结果。
      </p>
      {options.length === 0 ? (
        <Feedback tone="empty" title="还没有可以运行的分组">
          载入样例或保存用例之后，可以选择分组，再跑一条、几条或整个分组。
        </Feedback>
      ) : (
        <>
          <div className="retrieval-suite-toolbar">
            <label className="retrieval-suite-group">
              分组
              <select
                aria-label="运行分组"
                value={selectedGroup}
                onChange={(event) => {
                  setGroupId(event.target.value);
                  setDetailOpen(false);
                }}
              >
                {options.map((group) => (
                  <option key={group.groupId} value={group.groupId}>
                    {group.groupId}（{group.cases.length} 条）
                  </option>
                ))}
              </select>
            </label>
            <div className="button-row retrieval-suite-actions">
              <Button variant="text" disabled={running || groupCases.length === 0} onClick={() => setPicked(groupCases.map((item) => item.id))}>
                全选
              </Button>
              <Button variant="text" disabled={running || picked.length === 0} onClick={() => setPicked([])}>
                清空
              </Button>
              <Button variant="secondary" disabled={running || picked.length === 0} loading={pending === "picked"} onClick={runPicked}>
                {pending === "picked" ? "运行中…" : `跑选中的 ${picked.length} 条`}
              </Button>
              <Button disabled={running || !selectedGroup} loading={pending === "group"} onClick={runGroup}>
                {pending === "group" ? "运行中…" : "跑这个分组"}
              </Button>
              <Button variant="text" disabled={!result} onClick={() => result && saveRetrievalSuiteDownload(result.download)}>
                下载本次结果
              </Button>
            </div>
          </div>
          <Workspace
            listLabel="这个分组里的用例"
            detailLabel="这次范围的结果"
            listTitle={`分组 ${selectedGroup || "未选择"}`}
            detailTitle={liveFocus ? liveFocus.title || `「${liveFocus.query}」` : "这次范围的结果"}
            detailOpen={detailOpen}
            onCloseDetail={() => setDetailOpen(false)}
            list={
              groupCases.length === 0 ? (
                <Feedback tone="empty" title="这个分组还没有用例">
                  跑这个分组会得到空范围，不会改动其他分组里的用例。
                </Feedback>
              ) : (
                <SelectableList
                  items={groupCases}
                  label="这个分组里的用例"
                  getKey={(item) => item.id}
                  selectedKey={liveFocus?.id ?? null}
                  onSelect={(item) => {
                    setFocusId(item.id);
                    setDetailOpen(true);
                  }}
                  renderItem={(item) => {
                    const report = shown?.reports.find((entry) => entry.caseId === item.id) ?? null;
                    return (
                      <span className="retrieval-suite-row">
                        <span className="ui-row-title">{item.title || item.query}</span>
                        <span className="ui-row-meta">
                          {item.title ? <span>{item.query}</span> : null}
                          {picked.includes(item.id) ? <StatusLabel tone="neutral">已选</StatusLabel> : null}
                          {report ? (
                            <StatusLabel tone={toneFor(report.status)}>{REGRESSION_STATUS_LABEL[report.status]}</StatusLabel>
                          ) : null}
                        </span>
                      </span>
                    );
                  }}
                />
              )
            }
            detail={
              <div className="retrieval-suite-result">
                {liveFocus ? (
                  <div className="button-row">
                    <Button variant="secondary" disabled={running} onClick={() => togglePick(liveFocus.id)}>
                      {picked.includes(liveFocus.id) ? "移出所选" : "纳入所选"}
                    </Button>
                    <Button disabled={running} loading={pending === "one"} onClick={runOne}>
                      {pending === "one" ? "运行中…" : "跑这一条"}
                    </Button>
                    <StatusLabel tone="neutral">{RETRIEVAL_VERDICT_LABEL[retrievalVerdict(liveFocus)]}</StatusLabel>
                  </div>
                ) : (
                  <p className="hint">点一条用例，可以只跑它，或把它纳入所选。</p>
                )}
                {shown ? <SuiteResult result={shown} /> : (
                  <Feedback tone="empty" title="还没有这次范围的结果">
                    跑一条、跑选中的几条，或跑整个分组之后，这里对照基线，并可以下载去掉正文的 JSON。
                  </Feedback>
                )}
                {liveFocus?.lastError && liveFocus.lastSuccess ? (
                  <p className="hint">请求失败没有覆盖上次成功的结果。</p>
                ) : null}
                {focusReport && liveFocus ? (
                  <RegressionCaseDetail
                    row={{ report: focusReport, item: liveFocus }}
                    saving={savingId === liveFocus.id}
                    onSave={() => onSave(liveFocus)}
                  />
                ) : liveFocus && result ? (
                  <p className="hint">这一条不在上次的范围结果里。</p>
                ) : null}
              </div>
            }
          />
        </>
      )}
    </section>
  );
}

function withLatestReports(result: RetrievalSuiteView, regression: RegressionResponse | null): RetrievalSuiteView {
  if (!regression) return result;
  const reports = result.scope.caseIds.flatMap((id) => {
    const live = regression.reports.find((item) => item.caseId === id);
    return live ? [live] : [];
  });
  if (reports.length !== result.scope.caseIds.length) return result;
  return { ...result, reports, summary: summarizeRegression(reports) };
}

function SuiteResult({ result }: { result: RetrievalSuiteView }) {
  return (
    <div aria-label="这次范围的结果">
      <div className="regression-metrics">
        <StatusLabel tone={toneFor(result.summary.status)}>{REGRESSION_STATUS_LABEL[result.summary.status]}</StatusLabel>
        <span className="hint">
          {scopeModeLabel(result.scope.mode)} · 分组 {result.scope.groupId} · {result.scope.caseIds.length} 条
        </span>
        <span className="hint">一致 {result.summary.match}</span>
        <span className="hint">还没有基线 {result.summary.none}</span>
        <span className="hint">回退 {result.summary.regression}</span>
        <span className="hint">没跑完 {result.summary.partial}</span>
      </div>
      {result.summary.partial > 0 ? (
        <Feedback tone="error" title="这次范围内有用例没有跑完">
          请求失败不记成回退，也不会覆盖上次成功的结果。已经跑完的用例仍按自己的基线对照。
        </Feedback>
      ) : null}
      {result.scope.mode === "empty" ? (
        <Feedback tone="empty" title="这次范围是空的">
          没有运行用例，其他分组保持原样。
        </Feedback>
      ) : null}
      {result.scoped.length > 0 ? (
        <ul className="retrieval-uuid-list">
          {result.scoped.map((item) => {
            const report = result.reports.find((entry) => entry.caseId === item.id) ?? null;
            return (
              <li key={item.id}>
                <span>{item.title || item.query}</span>
                {report ? <StatusLabel tone={toneFor(report.status)}>{REGRESSION_STATUS_LABEL[report.status]}</StatusLabel> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
