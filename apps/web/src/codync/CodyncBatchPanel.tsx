import {
  CODYNC_BATCH_OUTCOME_LABEL,
  CODYNC_BOT_REVOKED_MESSAGE,
  summarizeCodyncBatch,
  type CodyncTaskSummary,
} from "@graphiti-ui/domain";
import { formatBeijing } from "../format";
import { Button, Feedback, StatusLabel, type StatusTone } from "../ui";
import type { CodyncBatchRow } from "./codyncClient";

export interface CodyncBatchDraft {
  name: string;
  body: string;
  title: string;
  botName: string;
  error: string;
}

export function CodyncBatchPanel({
  tasks,
  drafts,
  loading,
  groupId,
  confirmed,
  busy,
  error,
  summary,
  partial,
  rows,
  rowBusyKey,
  composing = true,
  recoveryNote = null,
  recoveryError = null,
  showCheckUnconfirmed = false,
  checkUnconfirmedBusy = false,
  onGroupId,
  onConfirmed,
  onEdit,
  onSubmit,
  onClose,
  onRetry,
  onCheck,
  onCheckUnconfirmed,
  onOpenDiagnostic,
}: {
  tasks: CodyncTaskSummary[];
  drafts: Record<string, CodyncBatchDraft>;
  loading: boolean;
  groupId: string;
  confirmed: boolean;
  busy: boolean;
  error: string | null;
  summary: string | null;
  partial: boolean;
  rows: CodyncBatchRow[] | null;
  rowBusyKey: string | null;
  /** 为 false 时只展示恢复出来的逐条进度，不再排一次新的写入。 */
  composing?: boolean;
  recoveryNote?: string | null;
  recoveryError?: string | null;
  showCheckUnconfirmed?: boolean;
  checkUnconfirmedBusy?: boolean;
  onGroupId: (value: string) => void;
  onConfirmed: (value: boolean) => void;
  onEdit: (key: string, patch: { name?: string; body?: string }) => void;
  onSubmit: () => void;
  onClose: () => void;
  onRetry: (row: CodyncBatchRow) => void;
  onCheck: (row: CodyncBatchRow) => void;
  onCheckUnconfirmed?: () => void;
  onOpenDiagnostic?: (submissionId: string) => void;
}) {
  const blocked = tasks.some((task) => drafts[taskKey(task)]?.error);
  const banner = bannerOf(rows, partial);
  return (
    <div className="codync-batch">
      <p className="ui-meta">
        {composing
          ? "一次写入同一个分组。逐条调用现有的单条导入，某条失败不会取消已经写入的结果。"
          : "这是当前连接模式和分组下恢复的进度。核对只读取已落库回执，重试要另外点。"}
      </p>
      {recoveryNote ? <p className="hint">{recoveryNote}</p> : null}
      {recoveryError ? (
        <Feedback tone="error" title={recoveryErrorTitle(recoveryError)}>
          {recoveryError}
        </Feedback>
      ) : null}
      {loading ? <Feedback tone="loading" title="正在读取选中任务的结论" /> : null}
      {busy && !composing ? <Feedback tone="loading" title="正在按顺序写入" /> : null}
      <label>
        Graphiti 分组
        <input
          aria-label="批量导入分组"
          value={groupId}
          disabled={busy}
          onChange={(event) => onGroupId(event.target.value)}
        />
      </label>
      {composing ? (
        <label className="check">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={busy || !groupId.trim()}
            onChange={(event) => onConfirmed(event.target.checked)}
          />
          确认写入这个 Graphiti 分组
        </label>
      ) : null}
      {composing && !confirmed ? <p className="hint">还没有确认分组。确认前不会写入。</p> : null}
      {composing
        ? tasks.map((task) => {
            const key = taskKey(task);
            const draft = drafts[key];
            return (
              <article key={key} className="codync-batch-item">
                <h4 className="ui-row-title">{draft?.title || task.title}</h4>
                <p className="ui-row-meta">
                  <span>{draft?.botName || task.botName}</span>
                  <span className="ui-mono">{formatBeijing(task.completedAt)}</span>
                </p>
                {draft?.error ? (
                  <Feedback tone="error" title="结论读取失败">
                    {draft.error}
                  </Feedback>
                ) : (
                  <>
                    <label>
                      名称
                      <input
                        aria-label={`${task.title}的名称`}
                        value={draft?.name ?? ""}
                        disabled={busy || !draft}
                        onChange={(event) => onEdit(key, { name: event.target.value })}
                      />
                    </label>
                    <label>
                      正文
                      <textarea
                        aria-label={`${task.title}的正文`}
                        rows={5}
                        value={draft?.body ?? ""}
                        disabled={busy || !draft}
                        onChange={(event) => onEdit(key, { body: event.target.value })}
                      />
                    </label>
                  </>
                )}
              </article>
            );
          })
        : null}
      <div className="button-row end">
        <Button variant="text" disabled={busy} onClick={onClose}>
          返回单条导入
        </Button>
        {composing ? (
          <Button disabled={busy || loading || !confirmed || blocked || tasks.length === 0} loading={busy} onClick={onSubmit}>
            {busy ? "正在按顺序写入" : "按顺序写入"}
          </Button>
        ) : null}
        {showCheckUnconfirmed ? (
          <Button variant="secondary" disabled={checkUnconfirmedBusy || busy} onClick={onCheckUnconfirmed}>
            {checkUnconfirmedBusy ? "正在核对未确认项" : "核对未确认项"}
          </Button>
        ) : null}
      </div>
      {error ? (
        <Feedback tone="error" title="批量导入没有完成">
          {error}
        </Feedback>
      ) : null}
      {summary ? (
        <div className={`banner ${banner.banner} codync-receipt`} role="status">
          <StatusLabel tone={banner.tone}>{banner.label}</StatusLabel>
          <p>{summary}</p>
        </div>
      ) : null}
      {rows?.map((row) => (
        <BatchRowResult
          key={`${row.botId}/${row.taskId}`}
          row={row}
          busy={rowBusyKey === `${row.botId}/${row.taskId}`}
          onRetry={() => onRetry(row)}
          onCheck={() => onCheck(row)}
          onOpenDiagnostic={onOpenDiagnostic}
        />
      ))}
      {!composing && !busy && !loading && !rows?.length ? (
        <Feedback tone="empty" title="这个分组还没有可恢复的批量进度" />
      ) : null}
    </div>
  );
}

export function CodyncBatchRecoveryCard({
  groupId,
  modeLabel,
  rows,
  needsCheck,
  persistent,
  error,
  checkBusy,
  onOpen,
  onCheck,
}: {
  groupId: string;
  modeLabel: string;
  rows: CodyncBatchRow[];
  needsCheck: boolean;
  persistent: boolean;
  error: string | null;
  checkBusy: boolean;
  onOpen: () => void;
  onCheck: () => void;
}) {
  if (rows.length === 0) return null;
  const summary = summarizeCodyncBatch(rows);
  const banner = bannerOf(rows, summary.partial);
  return (
    <section className="codync-batch-recovery" aria-label="最近一次批量导入">
      <div className={`banner ${banner.banner} codync-receipt`} role="status">
        <StatusLabel tone={banner.tone}>{banner.label}</StatusLabel>
        <p>
          最近一次批量导入 · 分组 {groupId} · {modeLabel}
        </p>
        <p>{summary.text}</p>
      </div>
      <p className="hint">刷新或离开后再打开，仍可看这一批的逐条进度。核对只读取已落库回执，不会重新提交。</p>
      {persistent ? null : <p className="hint">当前无法使用本地存储，批量进度只留在这次打开的页面里。</p>}
      <ul className="codync-batch-recovery-list">
        {rows.map((row) => {
          const submissionId = row.receipt?.submissionId || row.import?.submissionId || "";
          const tone: StatusTone = row.outcome === "imported" ? "success" : row.outcome === "failed" ? "danger" : "warning";
          const label = row.permissionRevoked ? "授权已撤销" : CODYNC_BATCH_OUTCOME_LABEL[row.outcome];
          return (
            <li key={`${row.botId}/${row.taskId}`} className="codync-batch-recovery-row">
              <StatusLabel tone={tone}>{label}</StatusLabel>
              <span>{row.name || row.taskId}</span>
              {submissionId ? <span className="ui-mono">{submissionId}</span> : null}
            </li>
          );
        })}
      </ul>
      {error ? (
        <Feedback tone="error" title={recoveryErrorTitle(error)}>
          {error}
        </Feedback>
      ) : null}
      <div className="button-row">
        <Button variant="secondary" onClick={onOpen}>
          查看逐条进度
        </Button>
        {needsCheck ? (
          <Button variant="secondary" disabled={checkBusy} onClick={onCheck}>
            {checkBusy ? "正在核对未确认项" : "核对未确认项"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function BatchRowResult({
  row,
  busy,
  onRetry,
  onCheck,
  onOpenDiagnostic,
}: {
  row: CodyncBatchRow;
  busy: boolean;
  onRetry: () => void;
  onCheck: () => void;
  onOpenDiagnostic?: (submissionId: string) => void;
}) {
  const submissionId = row.receipt?.submissionId || row.import?.submissionId || "";
  const tone: StatusTone = row.outcome === "imported" ? "success" : row.outcome === "failed" ? "danger" : "warning";
  const label = row.permissionRevoked ? "授权已撤销" : CODYNC_BATCH_OUTCOME_LABEL[row.outcome];
  return (
    <article className="codync-batch-item" aria-label={label}>
      <p className="ui-row-meta">
        <StatusLabel tone={tone}>{label}</StatusLabel>
        <span>{row.name || row.taskId}</span>
      </p>
      {row.receipt?.statusLabel ? <p>回执状态 {row.receipt.statusLabel}</p> : null}
      {submissionId ? <p className="ui-mono">提交标识 {submissionId}</p> : null}
      {row.message ? <p>{row.message}</p> : null}
      {row.error && row.error !== CODYNC_BOT_REVOKED_MESSAGE ? <p>{row.error}</p> : null}
      {row.duplicate && row.outcome === "duplicate" ? <p>这是已有回执，不是新的一次写入。</p> : null}
      {row.permissionRevoked ? <p>{CODYNC_BOT_REVOKED_MESSAGE}</p> : null}
      {row.outcome === "unconfirmed" ? <p>还不能确定是否入队。核对只读，不会重新提交。</p> : null}
      <div className="button-row">
        {row.reconcile && submissionId ? (
          <Button variant="secondary" disabled={busy} onClick={onCheck}>
            {busy ? "正在核对" : row.checkHint || "查一下是否已提交"}
          </Button>
        ) : null}
        {row.reconcile && submissionId && onOpenDiagnostic ? (
          <Button variant="secondary" onClick={() => onOpenDiagnostic(submissionId)}>
            到集成诊断核对
          </Button>
        ) : null}
        {row.retryable ? (
          <Button variant="secondary" disabled={busy} onClick={onRetry}>
            {busy ? "正在重试" : "重试这一条"}
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function bannerOf(rows: CodyncBatchRow[] | null, partial: boolean): { tone: StatusTone; label: string; banner: string } {
  if (partial) return { tone: "warning", label: "部分完成", banner: "banner-amber" };
  if (rows && rows.length > 0 && rows.every((row) => row.outcome === "duplicate")) {
    return { tone: "warning", label: "都已有回执", banner: "banner-amber" };
  }
  if (rows && rows.length > 0 && rows.every((row) => row.outcome === "unconfirmed")) {
    return { tone: "warning", label: "都尚未确认", banner: "banner-amber" };
  }
  if (rows && rows.length > 0 && rows.every((row) => row.outcome === "failed")) {
    return { tone: "danger", label: "都没有写入", banner: "banner-danger" };
  }
  return { tone: "success", label: "已写完", banner: "banner-green" };
}

function taskKey(task: Pick<CodyncTaskSummary, "botId" | "taskId">): string {
  return `${task.botId}/${task.taskId}`;
}

function recoveryErrorTitle(error: string): string {
  return error.startsWith("暂时读不到已落库回执") ? "暂时读不到已落库回执" : "核对没有完成";
}
