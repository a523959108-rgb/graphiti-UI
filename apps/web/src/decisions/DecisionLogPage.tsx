import { useEffect, useState } from "react";
import type { DecisionTaskRef, ProjectDecision, ReceiptStatus } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone } from "../ui";

interface DecisionLogResponse {
  projectId: string;
  groupId: string;
  decisions: ProjectDecision[];
}

export function DecisionLogPage({
  projectId,
  projectName,
  groupId,
  onOpenDiagnostic,
  onOpenHandoff,
}: {
  projectId: string;
  projectName: string;
  groupId: string;
  onOpenDiagnostic: (submissionId: string) => void;
  onOpenHandoff: (runId: string, draftId: string | null) => void;
}) {
  const [decisions, setDecisions] = useState<ProjectDecision[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCopied(false);
    const query = new URLSearchParams({ projectId, groupId });
    api<DecisionLogResponse>(`/api/decision-log?${query}`)
      .then((body) => {
        if (cancelled) return;
        setDecisions(body.decisions);
        setSelectedId((current) => (current && body.decisions.some((item) => item.submissionId === current) ? current : body.decisions[0]?.submissionId ?? null));
        setDetailOpen(false);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setDecisions(null);
        setError(caught instanceof Error ? caught.message : "决策日志没有读出来");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, groupId, reloadToken]);

  const selected = decisions?.find((item) => item.submissionId === selectedId) ?? null;
  const handoffRunId = selected?.handoffRunId ?? null;

  return (
    <section className="decision-log">
      <p className="hint">
        项目 {projectName}（{projectId}）· 分组 {groupId}。这里只列出这份草稿冻结的项目和分组里已经开始回写，或已经有回执的决定。同名项目的其他分组不会出现。读取时不连接 Codync 或 Graphiti。
      </p>
      {loading ? <Feedback tone="loading" title="正在读取决策日志" /> : null}
      {!loading && error ? (
        <Feedback
          tone="error"
          title="决策日志没有读出来"
          action={
            <Button variant="secondary" onClick={() => setReloadToken((token) => token + 1)}>
              再读一次
            </Button>
          }
        >
          {error}
        </Feedback>
      ) : null}
      {!loading && !error && decisions && decisions.length === 0 ? (
        <Feedback tone="empty" title="这个项目分组还没有已回写的决定">
          派单回写或交接单确认之后，决定会出现在这里。还没开始回写、也没有回执的任务不会列出。
        </Feedback>
      ) : null}
      {!loading && !error && decisions && decisions.length > 0 ? (
        <Workspace
          listLabel="决策日志"
          detailLabel="决定详情"
          listTitle={`决定 ${decisions.length}`}
          detailTitle="这条决定"
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <SelectableList
              items={decisions}
              label="已回写的决定"
              getKey={(item) => item.submissionId}
              selectedKey={selectedId}
              onSelect={(item) => {
                setSelectedId(item.submissionId);
                setDetailOpen(true);
                setCopied(false);
              }}
              renderItem={(item) => <DecisionRow item={item} />}
            />
          }
          detail={
            selected ? (
              <DecisionDetail
                item={selected}
                copied={copied}
                onCopy={() => {
                  void navigator.clipboard.writeText(selected.submissionId).then(
                    () => setCopied(true),
                    () => setCopied(false),
                  );
                }}
                onOpenDiagnostic={() => onOpenDiagnostic(selected.submissionId)}
                onOpenHandoff={handoffRunId ? () => onOpenHandoff(handoffRunId, selected.draftId) : null}
              />
            ) : (
              <Feedback tone="empty" title="还没有选中">
                在左侧选择一条决定。
              </Feedback>
            )
          }
        />
      ) : null}
    </section>
  );
}

function DecisionRow({ item }: { item: ProjectDecision }) {
  return (
    <>
      <span className="ui-row-title">{item.decision}</span>
      <span className="ui-row-meta">
        <StatusLabel tone={receiptTone(item.receiptStatus)}>{item.receiptStatusLabel}</StatusLabel>
        <span>{formatBeijing(item.recordedAt)}</span>
      </span>
    </>
  );
}

function DecisionDetail({
  item,
  copied,
  onCopy,
  onOpenDiagnostic,
  onOpenHandoff,
}: {
  item: ProjectDecision;
  copied: boolean;
  onCopy: () => void;
  onOpenDiagnostic: () => void;
  onOpenHandoff: (() => void) | null;
}) {
  return (
    <div className="decision-detail">
      <div className="decision-meta">
        <StatusLabel tone={receiptTone(item.receiptStatus)}>{item.receiptStatusLabel}</StatusLabel>
        <StatusLabel tone={retrievalTone(item.retrievalOutcome)}>检索 {item.retrievalLabel}</StatusLabel>
      </div>
      <Field label="决定">{item.decision}</Field>
      <Field label="理由">{item.rationale || "没有记下"}</Field>
      <Field label="适用范围">{item.scope || "没有记下"}</Field>
      <Field label="分组">{item.groupId}</Field>
      <Field label="项目">{`${item.projectName}（${item.projectId}）`}</Field>
      <Field label="实现任务">{taskLine(item.implementation)}</Field>
      <Field label="评审任务">{taskLine(item.review)}</Field>
      <Field label="时间">{formatBeijing(item.recordedAt)}</Field>
      {item.factUuid ? <Field label="事实">{item.factUuid}</Field> : null}
      {item.retrievalCaseId ? <Field label="检索记录">{item.retrievalCaseId}</Field> : null}
      {item.questionId ? <Field label="来源问题">{item.questionId}</Field> : null}
      <div>
        <h4 className="decision-kicker">提交标识</h4>
        <p className="ui-mono">{item.submissionId}</p>
      </div>
      <div className="button-row">
        <Button variant="secondary" onClick={onOpenDiagnostic}>
          在集成诊断查看回执
        </Button>
        {onOpenHandoff ? (
          <Button variant="secondary" onClick={onOpenHandoff}>
            打开原交接单
          </Button>
        ) : null}
        <Button variant="text" onClick={onCopy}>
          {copied ? "已复制提交标识" : "复制提交标识"}
        </Button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <h4 className="decision-kicker">{label}</h4>
      <p>{children}</p>
    </div>
  );
}

function taskLine(task: DecisionTaskRef | null): string {
  if (!task) return "没有记下";
  if (task.botName && task.taskId) return `${task.botName} · ${task.taskId}`;
  return task.botName || task.taskId || "没有记下";
}

function receiptTone(status: ReceiptStatus | null): StatusTone {
  if (status === "matched") return "success";
  if (status === "queued" || status === "unconfirmed") return "warning";
  return "neutral";
}

function retrievalTone(outcome: ProjectDecision["retrievalOutcome"]): StatusTone {
  if (outcome === "hit") return "success";
  if (outcome === "failed") return "danger";
  return "neutral";
}
