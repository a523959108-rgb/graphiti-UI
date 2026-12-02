import { useEffect, useRef, useState } from "react";
import {
  RECEIPT_STATUS_LABEL,
  type MemoryEpisode,
  type PublicReceipt,
  type CodyncImportRecord,
  type ReceiptStatus,
  type Settings,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { fetchCodyncTaskByReceipt } from "../codync/codyncClient";
import { formatBeijing } from "../format";
import type { GraphIntent } from "../intent";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone } from "../ui";
import {
  checkReceipt,
  loadReceiptDetail,
  loadReceiptHistory,
  receiptDetailRequestId,
  receiptListInScope,
  receiptResponseCurrent,
  receiptTraceTarget,
  type ReceiptHistoryPage,
  type ReceiptScope,
} from "./receiptClient";
import "./receiptHistory.css";

interface AppliedFilters {
  groupId: string;
  status: string;
  kind: string;
  query: string;
}

interface EpisodeTraceBody {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
}

export function ReceiptHistory({
  settings,
  refreshKey = 0,
  onOpenGraph,
  onOpenTask,
}: {
  settings: Settings | null;
  refreshKey?: number;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
  onOpenTask?: (botId: string, taskId: string, groupId: string) => void;
}) {
  const initialGroup = settings?.groupId || "main";
  const [groupDraft, setGroupDraft] = useState(initialGroup);
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [queryDraft, setQueryDraft] = useState("");
  const [groupTouched, setGroupTouched] = useState(false);
  const [applied, setApplied] = useState<AppliedFilters>({
    groupId: initialGroup,
    status: "",
    kind: "",
    query: "",
  });
  const [pageCursors, setPageCursors] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [page, setPage] = useState<ReceiptHistoryPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<PublicReceipt | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [trace, setTrace] = useState<EpisodeTraceBody | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [taskLink, setTaskLink] = useState<CodyncImportRecord | null>(null);
  const cursor = pageCursors[pageIndex] ?? null;
  const seenRefresh = useRef(refreshKey);
  const mode = settings?.mode ?? null;
  const scope: ReceiptScope = { mode, groupId: applied.groupId };
  const scopeKey = `${mode ?? ""}:${applied.groupId}`;
  const [requestScope, setRequestScope] = useState({ key: scopeKey, id: 0 });
  if (requestScope.key !== scopeKey) {
    setRequestScope({ key: scopeKey, id: requestScope.id + 1 });
    setSelectedId(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
    setDetailOpen(false);
    setCheckNote(null);
    setCheckBusy(false);
    setCopied(false);
    setTrace(null);
    setTraceError(null);
    setTraceLoading(false);
    setTaskLink(null);
    setPage(null);
    setListError(null);
    setLoading(true);
    setPageCursors([null]);
    setPageIndex(0);
  }
  const requestIdRef = useRef(requestScope.id);
  requestIdRef.current = requestScope.id;

  useEffect(() => {
    if (seenRefresh.current === refreshKey) return;
    seenRefresh.current = refreshKey;
    setPageCursors([null]);
    setPageIndex(0);
    setCheckNote(null);
  }, [refreshKey]);

  useEffect(() => {
    if (!settings?.groupId || groupTouched) return;
    setGroupDraft(settings.groupId);
    setApplied((current) =>
      current.groupId === settings.groupId ? current : { ...current, groupId: settings.groupId },
    );
  }, [settings?.groupId, groupTouched]);

  const detailId = receiptDetailRequestId(page, selectedId, scope);
  const traceTarget = receiptTraceTarget(detail, selectedId, scope);

  useEffect(() => {
    if (!mode) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const requestedId = requestScope.id;
    const requested = scope;
    setLoading(true);
    setListError(null);
    loadReceiptHistory({
      groupId: applied.groupId,
      status: applied.status,
      kind: applied.kind,
      query: applied.query,
      cursor,
    })
      .then((body) => {
        if (cancelled || !receiptResponseCurrent(requestedId, requestIdRef.current)) return;
        if (!receiptListInScope(body, requested)) return;
        setPage(body);
        setSelectedId((current) =>
          current && body.receipts.some((item) => item.submissionId === current)
            ? current
            : (body.receipts[0]?.submissionId ?? null),
        );
      })
      .catch((caught: unknown) => {
        if (cancelled || !receiptResponseCurrent(requestedId, requestIdRef.current)) return;
        setPage(null);
        setSelectedId(null);
        setDetail(null);
        setDetailError(null);
        setDetailLoading(false);
        setTrace(null);
        setTraceError(null);
        setTraceLoading(false);
        setListError(caught instanceof Error ? caught.message : "回执历史没有读到");
      })
      .finally(() => {
        if (!cancelled && receiptResponseCurrent(requestedId, requestIdRef.current)) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applied, cursor, refreshKey, attempt, mode, requestScope.id]);

  useEffect(() => {
    if (!detailId) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    const requestedId = requestScope.id;
    const requested = scope;
    setDetailLoading(true);
    setDetailError(null);
    setCopied(false);
    loadReceiptDetail(detailId, applied.groupId)
      .then((receipt) => {
        if (cancelled || !receiptResponseCurrent(requestedId, requestIdRef.current)) return;
        if (receipt.submissionId !== detailId || receipt.groupId !== requested.groupId || receipt.mode !== requested.mode) {
          return;
        }
        setDetail(receipt);
      })
      .catch((caught: unknown) => {
        if (cancelled || !receiptResponseCurrent(requestedId, requestIdRef.current)) return;
        setDetail(null);
        setDetailError(caught instanceof Error ? caught.message : "这条回执没有读到");
      })
      .finally(() => {
        if (!cancelled && receiptResponseCurrent(requestedId, requestIdRef.current)) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailId, applied.groupId, refreshKey, attempt, requestScope.id]);

  useEffect(() => {
    if (!traceTarget) {
      setTrace(null);
      setTraceError(null);
      setTraceLoading(false);
      return;
    }
    let cancelled = false;
    const requestedId = requestScope.id;
    const episodeUuid = traceTarget.episodeUuid;
    setTrace(null);
    setTraceError(null);
    setTraceLoading(true);
    api<EpisodeTraceBody>("/api/episodes/trace", {
      method: "POST",
      body: JSON.stringify({ groupId: traceTarget.groupId, uuids: [episodeUuid] }),
    })
      .then((body) => {
        if (cancelled || !receiptResponseCurrent(requestedId, requestIdRef.current)) return;
        setTrace(body);
      })
      .catch((caught: unknown) => {
        if (cancelled || !receiptResponseCurrent(requestedId, requestIdRef.current)) return;
        setTraceError(caught instanceof Error ? caught.message : "片段证据没有读到");
      })
      .finally(() => {
        if (!cancelled && receiptResponseCurrent(requestedId, requestIdRef.current)) setTraceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [traceTarget?.groupId, traceTarget?.episodeUuid, detail?.submissionId, requestScope.id]);

  const submissionId = detail?.submissionId ?? null;
  const detailGroupId = detail?.groupId ?? null;
  const taskJump = Boolean(onOpenTask);
  useEffect(() => {
    if (!taskJump || !submissionId || !detailGroupId) {
      setTaskLink(null);
      return;
    }
    let cancelled = false;
    fetchCodyncTaskByReceipt(submissionId, detailGroupId)
      .then((task) => {
        if (cancelled) return;
        if (!task || task.submissionId !== submissionId || task.groupId !== detailGroupId) {
          setTaskLink(null);
          return;
        }
        setTaskLink(task);
      })
      .catch(() => {
        if (!cancelled) setTaskLink(null);
      });
    return () => {
      cancelled = true;
    };
  }, [submissionId, detailGroupId, taskJump]);

  function commit(next?: Partial<AppliedFilters>) {
    const groupId = (next?.groupId ?? groupDraft).trim() || settings?.groupId || "main";
    const query = (next?.query ?? queryDraft).trim();
    setGroupDraft(groupId);
    setQueryDraft(query);
    setPageCursors([null]);
    setPageIndex(0);
    setDetailOpen(false);
    setCheckNote(null);
    setApplied({
      groupId,
      status: next?.status ?? status,
      kind: next?.kind ?? kind,
      query,
    });
  }

  function selectReceipt(receipt: PublicReceipt) {
    setSelectedId(receipt.submissionId);
    setDetailOpen(true);
    setCheckNote(null);
  }

  async function checkSelected() {
    if (!detail || detail.status === "matched") return;
    const requestedId = requestScope.id;
    const requested = scope;
    const submissionId = detail.submissionId;
    setCheckBusy(true);
    setDetailError(null);
    setCheckNote(null);
    try {
      const result = await checkReceipt(submissionId, requested.groupId);
      if (!receiptResponseCurrent(requestedId, requestIdRef.current)) return;
      if (
        result.receipt.submissionId !== submissionId ||
        result.receipt.groupId !== requested.groupId ||
        result.receipt.mode !== requested.mode
      ) {
        return;
      }
      setDetail(result.receipt);
      setPage((current) =>
        current && receiptListInScope(current, requested)
          ? {
              ...current,
              receipts: current.receipts.map((item) =>
                item.submissionId === result.receipt.submissionId ? result.receipt : item,
              ),
            }
          : current,
      );
      setCheckNote("这次只做了核对，没有重新提交。");
    } catch (caught) {
      if (!receiptResponseCurrent(requestedId, requestIdRef.current)) return;
      setDetailError(caught instanceof Error ? caught.message : "核对失败");
    } finally {
      if (receiptResponseCurrent(requestedId, requestIdRef.current)) setCheckBusy(false);
    }
  }

  async function copySubmissionId(submissionId: string) {
    try {
      await navigator.clipboard.writeText(submissionId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const tracedEpisode = detail?.episodeUuid
    ? (trace?.episodes.find((episode) => episode.uuid === detail.episodeUuid) ?? null)
    : null;

  return (
    <section className="receipt-history" aria-busy={loading || undefined}>
      <div className="receipt-history-head">
        <h3 className="ui-section-title">回执历史</h3>
        <p>
          刷新之后仍可按名称或提交标识找回这次提交，不必事先记下 UUID。这里只列出当前模式下、所选分组中的回执。换模式或换分组后，另一边的旧回执仍留着，只是不会出现在这份列表里。
        </p>
      </div>
      <form
        className="receipt-history-filters"
        aria-label="回执筛选"
        onSubmit={(event) => {
          event.preventDefault();
          commit();
        }}
      >
        <label>
          分组
          <input
            value={groupDraft}
            aria-label="分组"
            onChange={(event) => {
              setGroupTouched(true);
              setGroupDraft(event.target.value);
            }}
          />
        </label>
        <label>
          回执状态
          <select
            aria-label="回执状态"
            value={status}
            onChange={(event) => {
              const value = event.target.value;
              setStatus(value);
              commit({ status: value });
            }}
          >
            <option value="">全部状态</option>
            {(Object.entries(RECEIPT_STATUS_LABEL) as Array<[ReceiptStatus, string]>).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          写入或更正
          <select
            aria-label="写入或更正"
            value={kind}
            onChange={(event) => {
              const value = event.target.value;
              setKind(value);
              commit({ kind: value });
            }}
          >
            <option value="">写入和更正</option>
            <option value="write">写入</option>
            <option value="correction">更正</option>
          </select>
        </label>
        <label>
          名称或提交标识
          <input
            value={queryDraft}
            aria-label="名称或提交标识"
            placeholder="例如：同名备忘"
            autoComplete="off"
            onChange={(event) => setQueryDraft(event.target.value)}
          />
        </label>
        <div className="receipt-history-submit">
          <Button type="submit" variant="secondary">
            筛选
          </Button>
        </div>
      </form>

      {listError ? (
        <Feedback
          tone="error"
          title="回执历史没有读到"
          action={
            <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
              重试
            </Button>
          }
        >
          {listError}
        </Feedback>
      ) : null}

      {!listError && loading && !page ? <Feedback tone="loading" title="正在读取回执历史" /> : null}

      {!listError && page && page.receipts.length === 0 ? (
        <Feedback tone="empty" title="没有符合条件的回执">
          换一个分组、状态或搜索词。已经记下的回执还在，只是这次筛选没有命中。
        </Feedback>
      ) : null}

      {!listError && page && page.receipts.length > 0 ? (
        <Workspace
          listLabel="回执历史"
          detailLabel="回执详情"
          listTitle="提交"
          detailTitle="这条回执"
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <>
              <p className="ui-meta">
                {modeLabel(page.mode)}模式 · 分组 {page.groupId} · 共 {page.total} 条，本页 {page.receipts.length}{" "}
                条。新的在前。用方向键在行间移动。
              </p>
              <SelectableList
                items={page.receipts}
                getKey={(receipt) => receipt.submissionId}
                selectedKey={selectedId}
                onSelect={selectReceipt}
                label="回执"
                renderItem={(receipt) => (
                  <>
                    <span className="ui-row-title">{receipt.name || "未命名提交"}</span>
                    <span className="ui-row-meta">
                      <StatusLabel tone={statusTone(receipt.status)}>{receipt.statusLabel}</StatusLabel>
                      <span>{receipt.kind === "correction" ? "更正" : "写入"}</span>
                      <time dateTime={receipt.submittedAt}>{formatBeijing(receipt.submittedAt)}</time>
                    </span>
                    <span className="ui-mono">{receipt.submissionId}</span>
                  </>
                )}
              />
              <div className="receipt-history-pager">
                <Button
                  variant="secondary"
                  disabled={pageIndex === 0 || loading}
                  onClick={() => {
                    setPageIndex((current) => Math.max(0, current - 1));
                    setDetailOpen(false);
                  }}
                >
                  上一页
                </Button>
                <Button
                  variant="secondary"
                  disabled={!page.nextCursor || loading}
                  onClick={() => {
                    if (!page.nextCursor) return;
                    setPageCursors((current) => {
                      const next = current.slice(0, pageIndex + 1);
                      next.push(page.nextCursor);
                      return next;
                    });
                    setPageIndex((current) => current + 1);
                    setDetailOpen(false);
                  }}
                >
                  下一页
                </Button>
              </div>
            </>
          }
          detail={
            detailLoading && !detail ? (
              <Feedback tone="loading" title="正在读取这条回执" />
            ) : detailError && !detail ? (
              <Feedback tone="error" title="这条回执没有读到">
                {detailError}
              </Feedback>
            ) : detail ? (
              <ReceiptDetail
                receipt={detail}
                copied={copied}
                checkBusy={checkBusy}
                checkNote={checkNote}
                detailError={detailError}
                trace={trace}
                traceError={traceError}
                traceLoading={traceLoading}
                tracedEpisode={tracedEpisode}
                taskLink={taskLink}
                onOpenTask={
                  taskLink && onOpenTask
                    ? () => onOpenTask(taskLink.botId, taskLink.taskId, taskLink.groupId)
                    : undefined
                }
                onCopy={() => void copySubmissionId(detail.submissionId)}
                onCheck={() => void checkSelected()}
                onOpenGraph={() => {
                  if (!detail.episodeUuid) return;
                  onOpenGraph({
                    kind: "episode",
                    query: "",
                    highlight: detail.episodeUuid,
                    episodeName: detail.episodeName || tracedEpisode?.name || "",
                    groupId: detail.groupId,
                    sourceTab: "episodes",
                    ...(tracedEpisode ? { episode: tracedEpisode } : {}),
                  });
                }}
              />
            ) : (
              <Feedback tone="empty" title="还没有选中">
                在左侧选择一条回执。
              </Feedback>
            )
          }
        />
      ) : null}
    </section>
  );
}

function ReceiptDetail({
  receipt,
  copied,
  checkBusy,
  checkNote,
  detailError,
  trace,
  traceError,
  traceLoading,
  tracedEpisode,
  taskLink,
  onOpenTask,
  onCopy,
  onCheck,
  onOpenGraph,
}: {
  receipt: PublicReceipt;
  copied: boolean;
  checkBusy: boolean;
  checkNote: string | null;
  detailError: string | null;
  trace: EpisodeTraceBody | null;
  traceError: string | null;
  traceLoading: boolean;
  tracedEpisode: MemoryEpisode | null;
  taskLink: CodyncImportRecord | null;
  onOpenTask?: () => void;
  onCopy: () => void;
  onCheck: () => void;
  onOpenGraph: () => void;
}) {
  const waiting = receipt.status === "queued" || receipt.status === "unconfirmed";
  return (
    <div className="stack">
      <div className="ui-row-meta">
        <StatusLabel tone={statusTone(receipt.status)}>{receipt.statusLabel}</StatusLabel>
        <span>{receipt.kind === "correction" ? "更正" : "写入"}</span>
        <span>{receipt.mode === "sample" ? "样例" : "实时"}</span>
      </div>
      <h4 className="ui-row-title">{receipt.name || "未命名提交"}</h4>
      <dl className="ui-definition">
        <dt>分组</dt>
        <dd>{receipt.groupId}</dd>
        <dt>提交时间</dt>
        <dd>
          <time dateTime={receipt.submittedAt}>{formatBeijing(receipt.submittedAt)}</time>
        </dd>
        <dt>提交标识</dt>
        <dd className="ui-mono">{receipt.submissionId}</dd>
      </dl>
      <div className="button-row">
        <Button variant="text" onClick={onCopy}>
          {copied ? "已复制提交标识" : "复制提交标识"}
        </Button>
        {taskLink && onOpenTask ? (
          <Button variant="secondary" onClick={onOpenTask}>
            回到原任务{taskLink.title ? `：${taskLink.title}` : ""}
          </Button>
        ) : null}
      </div>
      {receipt.bodyExcerpt ? <p className="ui-evidence-body">{receipt.bodyExcerpt}</p> : null}
      {receipt.original ? (
        <div className="ui-evidence-block">
          <p className="ui-meta">更正前记下的事实 · 分组 {receipt.original.groupId}</p>
          <p className="ui-evidence-body">{receipt.original.fact}</p>
        </div>
      ) : null}
      <div className="receipt-evidence">
        <h4 className="ui-section-title">片段证据</h4>
        {receipt.episodeUuid ? (
          <>
            <p className="ui-meta">
              {receipt.episodeName || tracedEpisode?.name || "未命名片段"} · {receipt.episodeUuid}
            </p>
            {traceLoading || (!trace && !traceError) ? <Feedback tone="loading" title="正在读取片段证据" /> : null}
            {traceError ? (
              <Feedback tone="error" title="片段证据没有读到">
                {traceError} 提交标识仍在上面，可以稍后再查。
              </Feedback>
            ) : null}
            {!traceLoading && tracedEpisode?.content ? <p className="ui-evidence-body">{tracedEpisode.content}</p> : null}
            {!traceLoading && trace && !traceError && !tracedEpisode?.content ? (
              <Feedback tone="unreadable" title="这段正文当前读不到">
                {trace.rangeNote || "只保留了片段标识。"} {receipt.episodeUuid}
              </Feedback>
            ) : null}
            <Button variant="secondary" onClick={onOpenGraph}>
              在图谱中查看这段证据
            </Button>
          </>
        ) : (
          <p className="ui-meta">还没有对上片段。名称相同不会单独认领。</p>
        )}
      </div>
      {waiting ? (
        <div className="stack">
          <p className="ui-meta receipt-history-note">核对只读取已有片段，不会把这条提交再写一次。</p>
          <Button variant="secondary" loading={checkBusy} onClick={onCheck}>
            {checkBusy ? "正在核对" : "查一下是否已提交"}
          </Button>
        </div>
      ) : null}
      {checkNote ? <p className="ui-meta">{checkNote}</p> : null}
      {detailError ? (
        <Feedback tone="error" title="核对没有完成">
          {detailError}
        </Feedback>
      ) : null}
    </div>
  );
}

function statusTone(status: ReceiptStatus): StatusTone {
  if (status === "matched") return "success";
  if (status === "unconfirmed") return "warning";
  return "neutral";
}

function modeLabel(mode: "sample" | "live" | null | undefined): string {
  if (mode === "sample") return "样例";
  if (mode === "live") return "实时";
  return "当前模式";
}
