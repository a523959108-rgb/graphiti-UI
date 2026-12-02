import { useEffect, useRef, useState } from "react";
import {
  CODYNC_BATCH_LIMIT,
  codyncBotPermissionDenied,
  prepareCodyncBatch,
  toggleCodyncBatchKey,
  type CodyncTaskSummary,
  type Settings,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import type { GraphIntent } from "../intent";
import { Button, Feedback, SelectableList, StatusLabel, Workspace } from "../ui";
import { CodyncBatchPanel, type CodyncBatchDraft } from "./CodyncBatchPanel";
import { CodyncReceiptPanel } from "./CodyncReceiptPanel";
import {
  batchRowFromImport,
  checkCodyncSubmission,
  CodyncDisconnectedError,
  failedBatchRow,
  fetchCodyncStatus,
  fetchCodyncTask,
  fetchCodyncTasks,
  submitCodyncBatch,
  submitCodyncImport,
  type CodyncBatchRow,
  type CodyncImportResult,
  type CodyncTaskView,
} from "./codyncClient";
import "./codync.css";

/**
 * 已完成任务的结论导入。左侧导航「导入结论」由集成者挂上。
 * 列表只来自接口。503 或未连接时不编造任务。
 */
export function CodyncPage({
  focus = null,
  onOpenDiagnostic,
  onOpenGraph,
}: {
  focus?: { botId: string; taskId: string; groupId?: string } | null;
  onOpenDiagnostic?: (submissionId: string) => void;
  onOpenGraph?: (intent: Omit<GraphIntent, "nonce">) => void;
} = {}) {
  const [phase, setPhase] = useState<"loading" | "disconnected" | "error" | "ready">("loading");
  const [mode, setMode] = useState<"live" | "sample" | null>(null);
  const [settingsGroupId, setSettingsGroupId] = useState("main");
  const [groupId, setGroupId] = useState("main");
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<CodyncTaskSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [view, setView] = useState<CodyncTaskView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [viewBusy, setViewBusy] = useState(false);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<CodyncImportResult | null>(null);
  const [openTrace, setOpenTrace] = useState<{ botId: string; taskId: string; groupId: string } | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [limitNote, setLimitNote] = useState<string | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchDrafts, setBatchDrafts] = useState<Record<string, CodyncBatchDraft>>({});
  const [batchGroup, setBatchGroup] = useState("main");
  const [batchConfirmed, setBatchConfirmed] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchRows, setBatchRows] = useState<CodyncBatchRow[] | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const [batchPartial, setBatchPartial] = useState(false);
  const [rowBusyKey, setRowBusyKey] = useState<string | null>(null);
  const groupTouched = useRef(false);
  const batchGroupTouched = useRef(false);
  const detailRequest = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const settings = await api<Settings>("/api/settings");
        if (cancelled) return;
        const nextGroup = settings.groupId || "main";
        setSettingsGroupId(nextGroup);
        if (!groupTouched.current) setGroupId(nextGroup);
        if (!batchGroupTouched.current) setBatchGroup(nextGroup);
      } catch (caught) {
        if (!cancelled) setSettingsError(caught instanceof Error ? caught.message : "设置读取失败");
      }
      try {
        const status = await fetchCodyncStatus();
        if (cancelled) return;
        if (!status.connected) {
          setTasks([]);
          setView(null);
          setPhase("disconnected");
          return;
        }
        setMode(status.mode);
        const page = await fetchCodyncTasks();
        if (cancelled) return;
        setTasks(page.tasks);
        setNextCursor(page.next);
        setPhase("ready");
      } catch (caught) {
        if (cancelled) return;
        if (caught instanceof CodyncDisconnectedError) {
          setTasks([]);
          setView(null);
          setPhase("disconnected");
          return;
        }
        setListError(caught instanceof Error ? caught.message : "任务读取失败");
        setPhase("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setDetailOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function disconnect() {
    setTasks([]);
    setView(null);
    setSelectedKey(null);
    setDetailOpen(false);
    setSubmitResult(null);
    setOpenTrace(null);
    setChecked([]);
    setBatchOpen(false);
    setBatchRows(null);
    setPhase("disconnected");
  }

  async function loadMore() {
    if (!nextCursor || listBusy) return;
    setListBusy(true);
    setListError(null);
    try {
      const page = await fetchCodyncTasks(nextCursor);
      setTasks((current) => mergeTasks(current, page.tasks));
      setNextCursor(page.next);
    } catch (caught) {
      if (caught instanceof CodyncDisconnectedError) {
        disconnect();
        return;
      }
      setListError(caught instanceof Error ? caught.message : "任务读取失败");
    } finally {
      setListBusy(false);
    }
  }

  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!focus?.botId || !focus.taskId) return;
    const key = `${taskKey({ botId: focus.botId, taskId: focus.taskId })}/${focus.groupId ?? ""}`;
    if (focused.current === key) return;
    const task = tasks.find((item) => item.botId === focus.botId && item.taskId === focus.taskId);
    if (!task) return;
    focused.current = key;
    if (focus.groupId) {
      groupTouched.current = true;
      setGroupId(focus.groupId);
    }
    void selectTask(task, focus.groupId);
  }, [focus, tasks]);

  async function selectTask(task: CodyncTaskSummary, traceGroup?: string) {
    const key = taskKey(task);
    const request = detailRequest.current + 1;
    detailRequest.current = request;
    setSelectedKey(key);
    setDetailOpen(true);
    setView(null);
    setViewError(null);
    setViewBusy(true);
    setSubmitError(null);
    setSubmitResult(null);
    setOpenTrace(traceGroup ? { botId: task.botId, taskId: task.taskId, groupId: traceGroup } : null);
    setName("");
    setBody("");
    try {
      const next = await fetchCodyncTask(task.botId, task.taskId);
      if (detailRequest.current !== request) return;
      setView(next);
      setName(next.draft.name);
      setBody(next.draft.body);
    } catch (caught) {
      if (detailRequest.current !== request) return;
      if (caught instanceof CodyncDisconnectedError) {
        disconnect();
        return;
      }
      setViewError(caught instanceof Error ? caught.message : "结论读取失败");
    } finally {
      if (detailRequest.current === request) setViewBusy(false);
    }
  }

  async function submit() {
    if (!view || submitBusy) return;
    const request = detailRequest.current;
    const botId = view.task.botId;
    const taskId = view.task.taskId;
    setSubmitError(null);
    setSubmitResult(null);
    if (!name.trim()) {
      setSubmitError("名称不能是空的");
      return;
    }
    if (!body.trim()) {
      setSubmitError("正文不能是空的");
      return;
    }
    setSubmitBusy(true);
    try {
      const result = await submitCodyncImport({
        botId,
        taskId,
        groupId: groupId.trim() || settingsGroupId,
        name: name.trim(),
        body,
        source: "text",
      });
      if (detailRequest.current !== request) return;
      setSubmitResult(result);
      const writtenGroup = result.import?.groupId || groupId.trim() || settingsGroupId;
      setOpenTrace({ botId, taskId, groupId: writtenGroup });
      try {
        const next = await fetchCodyncTask(botId, taskId);
        if (detailRequest.current !== request) return;
        setView((current) =>
          current && current.task.botId === botId && current.task.taskId === taskId
            ? { ...current, imports: next.imports }
            : current,
        );
      } catch {
        // 回执面板已经按这次的分组打开。导入列表等下次点开任务再读。
      }
    } catch (caught) {
      if (caught instanceof CodyncDisconnectedError) {
        disconnect();
        return;
      }
      setSubmitError(caught instanceof Error ? caught.message : "写入失败");
    } finally {
      setSubmitBusy(false);
    }
  }

  function toggleChecked(task: CodyncTaskSummary, on: boolean) {
    if (batchOpen || batchBusy) return;
    const next = toggleCodyncBatchKey(checked, taskKey(task), on);
    setChecked(next.selected);
    setLimitNote(next.limited ? `一次最多选择 ${CODYNC_BATCH_LIMIT} 条已完成任务` : null);
  }

  async function openBatch() {
    if (checked.length === 0 || batchBusy) return;
    const request = detailRequest.current + 1;
    detailRequest.current = request;
    setBatchOpen(true);
    setDetailOpen(true);
    setBatchLoading(true);
    setBatchError(null);
    setBatchRows(null);
    setBatchSummary(null);
    setBatchPartial(false);
    setBatchConfirmed(false);
    const next: Record<string, CodyncBatchDraft> = {};
    for (const key of checked) {
      const task = tasks.find((item) => taskKey(item) === key);
      if (!task) continue;
      try {
        const loaded = await fetchCodyncTask(task.botId, task.taskId);
        if (detailRequest.current !== request) return;
        next[key] = {
          name: loaded.draft.name,
          body: loaded.draft.body,
          title: task.title,
          botName: task.botName,
          error: "",
        };
      } catch (caught) {
        if (detailRequest.current !== request) return;
        if (caught instanceof CodyncDisconnectedError) {
          disconnect();
          return;
        }
        next[key] = {
          name: task.title,
          body: "",
          title: task.title,
          botName: task.botName,
          error: caught instanceof Error ? caught.message : "结论读取失败",
        };
      }
    }
    if (detailRequest.current !== request) return;
    setBatchDrafts(next);
    setBatchLoading(false);
  }

  function editBatch(key: string, patch: { name?: string; body?: string }) {
    setBatchDrafts((current) => {
      const draft = current[key];
      if (!draft) return current;
      return { ...current, [key]: { ...draft, ...patch } };
    });
  }

  async function submitBatch() {
    if (batchBusy || batchLoading) return;
    setBatchError(null);
    const selectedTasks = tasks.filter((task) => checked.includes(taskKey(task)));
    const items = selectedTasks.flatMap((task) => {
      const draft = batchDrafts[taskKey(task)];
      if (!draft || draft.error) return [];
      return [{ botId: task.botId, taskId: task.taskId, name: draft.name, body: draft.body }];
    });
    try {
      prepareCodyncBatch({ groupId: batchGroup, confirmed: batchConfirmed, items });
    } catch (caught) {
      setBatchError(caught instanceof Error ? caught.message : "批量导入无法开始");
      return;
    }
    if (items.length !== selectedTasks.length) {
      setBatchError("有任务的结论没有读出来。取消这一条，或重新打开批量导入。");
      return;
    }
    setBatchBusy(true);
    setBatchRows(null);
    try {
      const result = await submitCodyncBatch({ groupId: batchGroup.trim(), items });
      setBatchRows(result.rows);
      setBatchSummary(result.summary);
      setBatchPartial(result.partial);
    } catch (caught) {
      if (caught instanceof CodyncDisconnectedError) {
        disconnect();
        return;
      }
      setBatchError(caught instanceof Error ? caught.message : "批量导入没有完成");
    } finally {
      setBatchBusy(false);
    }
  }

  function replaceBatchRow(next: CodyncBatchRow) {
    setBatchRows((current) => current?.map((row) => (row.botId === next.botId && row.taskId === next.taskId ? next : row)) ?? current);
  }

  async function retryBatchRow(row: CodyncBatchRow) {
    if (!row.retryable || rowBusyKey || batchBusy) return;
    const key = taskKey(row);
    const draft = batchDrafts[key];
    if (!draft) return;
    setRowBusyKey(key);
    setBatchError(null);
    const item = { botId: row.botId, taskId: row.taskId, name: draft.name, body: draft.body };
    try {
      const result = await submitCodyncImport({ ...item, groupId: batchGroup.trim(), source: "text" });
      replaceBatchRow(batchRowFromImport(item, result, result.unconfirmed ? 504 : 200));
    } catch (caught) {
      if (caught instanceof CodyncDisconnectedError) {
        disconnect();
        return;
      }
      const message = caught instanceof Error ? caught.message : "写入失败";
      replaceBatchRow(failedBatchRow(item, message, codyncBotPermissionDenied(message)));
    } finally {
      setRowBusyKey(null);
    }
  }

  async function checkBatchRow(row: CodyncBatchRow) {
    const submissionId = row.receipt?.submissionId || row.import?.submissionId;
    if (!submissionId || rowBusyKey) return;
    const key = taskKey(row);
    setRowBusyKey(key);
    setBatchError(null);
    const group = row.import?.groupId || row.receipt?.groupId || batchGroup.trim();
    try {
      const receipt = await checkCodyncSubmission(submissionId, group);
      if (receipt.groupId !== group) {
        setBatchError("核对结果不是这一分组的回执");
        return;
      }
      replaceBatchRow({
        ...row,
        receipt,
        unconfirmed: receipt.status === "unconfirmed",
        reconcile: receipt.status === "unconfirmed",
        checkHint: receipt.status === "unconfirmed" ? row.checkHint || "查一下是否已提交" : "",
      });
    } catch (caught) {
      setBatchError(caught instanceof Error ? caught.message : "核对失败");
    } finally {
      setRowBusyKey(null);
    }
  }

  async function openImportedReceipt(row: CodyncBatchRow) {
    const task = tasks.find((item) => item.botId === row.botId && item.taskId === row.taskId);
    if (!task || batchBusy) return;
    const group = row.import?.groupId || row.receipt?.groupId || batchGroup.trim();
    setBatchOpen(false);
    await selectTask(task, group);
  }

  return (
    <section className="page codync-page">
      <div className="page-head">
        <h2>导入结论</h2>
        <p>选择一条已完成的任务核对后写入，或一次选最多 {CODYNC_BATCH_LIMIT} 条，确认同一个分组后按顺序导入。</p>
      </div>
      {phase === "loading" ? <Feedback tone="loading" title="正在读取已完成的任务" /> : null}
      {phase === "disconnected" ? (
        <Feedback tone="error" title="Codync 未连接">
          启动本机 Codync 后，重新打开导入结论。
        </Feedback>
      ) : null}
      {mode === "sample" && phase === "ready" ? (
        <div className="banner banner-amber">样例模式：列表来自共用样例，不是本机 Codync。</div>
      ) : null}
      {settingsError && phase !== "loading" ? (
        <Feedback tone="error" title="设置读取失败">
          {settingsError}
        </Feedback>
      ) : null}
      {phase === "error" ? (
        <Feedback tone="error" title="任务读取失败">
          {listError || "任务读取失败"}
        </Feedback>
      ) : null}
      {phase === "ready" ? (
        <Workspace
          split="editor"
          listLabel="已完成任务"
          detailLabel="任务详情"
          listTitle="任务"
          detailTitle={batchOpen ? "批量导入" : "导入"}
          detailOpen={detailOpen}
          onCloseDetail={() => {
            if (batchBusy) return;
            if (batchOpen) {
              setBatchOpen(false);
              return;
            }
            setDetailOpen(false);
          }}
          list={
            <>
              {tasks.length > 0 ? (
                <SelectableList
                  items={tasks}
                  getKey={taskKey}
                  selectedKey={selectedKey}
                  onSelect={(task) => {
                    if (batchBusy) return;
                    if (batchOpen) setBatchOpen(false);
                    void selectTask(task);
                  }}
                  label="已完成任务"
                  renderLeading={(task) => {
                    const key = taskKey(task);
                    const selected = checked.includes(key);
                    return (
                      <label className="check ui-row-leading">
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={batchOpen || batchBusy || (!selected && checked.length >= CODYNC_BATCH_LIMIT)}
                          aria-label={`选择${task.title}`}
                          onChange={(event) => toggleChecked(task, event.target.checked)}
                        />
                      </label>
                    );
                  }}
                  renderItem={(task) => (
                    <>
                      <span className="ui-row-title">{task.title}</span>
                      <span className="ui-row-meta">
                        <StatusLabel tone="success">已完成</StatusLabel>
                        <span>{task.botName}</span>
                        <span className="ui-mono">{formatBeijing(task.completedAt)}</span>
                      </span>
                      {task.resultExcerpt ? <span className="ui-row-meta">{task.resultExcerpt}</span> : null}
                    </>
                  )}
                />
              ) : (
                <Feedback tone="empty" title="没有已完成的任务" />
              )}
              {listError ? (
                <Feedback tone="error" title="任务读取失败">
                  {listError}
                </Feedback>
              ) : null}
              <div className="codync-batch-bar">
                <p className="ui-meta">
                  已选 {checked.length}/{CODYNC_BATCH_LIMIT}
                </p>
                <Button variant="secondary" disabled={checked.length === 0 || batchBusy || batchOpen} onClick={() => void openBatch()}>
                  批量导入
                </Button>
                {nextCursor ? (
                  <Button variant="secondary" disabled={listBusy} onClick={() => void loadMore()}>
                    {listBusy ? "读取中" : "继续加载"}
                  </Button>
                ) : null}
              </div>
              {limitNote ? (
                <Feedback tone="empty" title={limitNote}>
                  先取消一条，再选择别的任务。
                </Feedback>
              ) : null}
            </>
          }
          detail={
            batchOpen ? (
              <CodyncBatchPanel
                tasks={tasks.filter((task) => checked.includes(taskKey(task)))}
                drafts={batchDrafts}
                loading={batchLoading}
                groupId={batchGroup}
                confirmed={batchConfirmed}
                busy={batchBusy}
                error={batchError}
                summary={batchSummary}
                partial={batchPartial}
                rows={batchRows}
                rowBusyKey={rowBusyKey}
                onGroupId={(value) => {
                  batchGroupTouched.current = true;
                  setBatchGroup(value);
                  setBatchConfirmed(false);
                }}
                onConfirmed={setBatchConfirmed}
                onEdit={editBatch}
                onSubmit={() => void submitBatch()}
                onClose={() => {
                  if (!batchBusy) setBatchOpen(false);
                }}
                onRetry={(row) => void retryBatchRow(row)}
                onCheck={(row) => void checkBatchRow(row)}
                onOpenReceipt={(row) => void openImportedReceipt(row)}
                onOpenDiagnostic={onOpenDiagnostic}
              />
            ) : (
            <>
              {!selectedKey ? (
                <Feedback tone="empty" title="先选一条已完成的任务">
                  选中后可以核对结论、分组和回执。
                </Feedback>
              ) : null}
              {viewBusy ? <Feedback tone="loading" title="正在读取这条任务的结论" /> : null}
              {viewError ? (
                <Feedback tone="error" title="结论读取失败">
                  {viewError}
                </Feedback>
              ) : null}
              {view ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                  }}
                >
                  <div className="codync-preview">
                    <p className="ui-meta">结论预览</p>
                    <p>{conclusionOf(view)}</p>
                  </div>
                  <label>
                    名称
                    <input value={name} onChange={(event) => setName(event.target.value)} />
                  </label>
                  <label>
                    正文
                    <textarea rows={8} value={body} onChange={(event) => setBody(event.target.value)} />
                  </label>
                  <label>
                    分组
                    <input
                      aria-label="分组"
                      value={groupId}
                      onChange={(event) => {
                        groupTouched.current = true;
                        setGroupId(event.target.value);
                      }}
                    />
                  </label>
                  <p className="hint">默认分组来自当前设置。同一任务换一个分组才会再次写入。</p>
                  {view.draft.sourceDescription ? <p className="hint">来源说明 {view.draft.sourceDescription}</p> : null}
                  {view.imports.length > 0 ? (
                    <div>
                      <p className="meta">这个任务已有的导入</p>
                      <ul className="codync-imports">
                        {view.imports.map((item) => (
                          <li key={`${item.groupId}:${item.submissionId}`}>
                            分组 {item.groupId} · 提交标识 <span className="ui-mono">{item.submissionId}</span>
                            <Button
                              variant="text"
                              onClick={() =>
                                setOpenTrace({ botId: view.task.botId, taskId: view.task.taskId, groupId: item.groupId })
                              }
                            >
                              查看这一分组的回执
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div className="button-row end">
                    <Button type="submit" loading={submitBusy}>
                      {submitBusy ? "提交中" : "确认写入"}
                    </Button>
                  </div>
                </form>
              ) : null}
              {submitResult?.message ? <p className="ui-meta">{submitResult.message}</p> : null}
              {submitResult?.duplicate ? <p>这是已有回执，不是新的一次写入。</p> : null}
              {openTrace && view && openTrace.botId === view.task.botId && openTrace.taskId === view.task.taskId ? (
                <CodyncReceiptPanel
                  botId={openTrace.botId}
                  taskId={openTrace.taskId}
                  groupId={openTrace.groupId}
                  onOpenGraph={onOpenGraph}
                  onOpenDiagnostic={onOpenDiagnostic}
                />
              ) : null}
              {submitError ? (
                <Feedback tone="error" title="写入失败">
                  {submitError}
                </Feedback>
              ) : null}
            </>
            )
          }
        />
      ) : null}
    </section>
  );
}

function conclusionOf(view: CodyncTaskView): string {
  const result = view.task.result.trim();
  if (result) return result;
  const lastReply = view.task.lastReply.trim();
  if (lastReply) return lastReply;
  return view.draft.body.trim() || "这条任务没有结论。";
}

function taskKey(task: Pick<CodyncTaskSummary, "botId" | "taskId">): string {
  return `${task.botId}/${task.taskId}`;
}

function mergeTasks(current: CodyncTaskSummary[], incoming: CodyncTaskSummary[]): CodyncTaskSummary[] {
  const seen = new Set(current.map(taskKey));
  const next = [...current];
  for (const task of incoming) {
    const key = taskKey(task);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(task);
  }
  return next;
}
