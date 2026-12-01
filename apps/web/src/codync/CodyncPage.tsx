import { useEffect, useRef, useState } from "react";
import type { CodyncTaskSummary, Settings } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { Button, Feedback, SelectableList, StatusLabel, Workspace } from "../ui";
import {
  checkCodyncSubmission,
  CodyncDisconnectedError,
  fetchCodyncStatus,
  fetchCodyncTask,
  fetchCodyncTasks,
  submitCodyncImport,
  type CodyncImportResult,
  type CodyncTaskView,
} from "./codyncClient";
import "./codync.css";

/**
 * 已完成任务的结论导入。左侧导航「任务」由集成者挂上。
 * 列表只来自接口。503 或未连接时不编造任务。
 */
export function CodyncPage({
  focus = null,
  onOpenDiagnostic,
}: {
  focus?: { botId: string; taskId: string; groupId?: string } | null;
  onOpenDiagnostic?: (submissionId: string) => void;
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
  const [checkBusy, setCheckBusy] = useState(false);
  const groupTouched = useRef(false);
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
    const key = taskKey({ botId: focus.botId, taskId: focus.taskId });
    if (focused.current === key) return;
    const task = tasks.find((item) => item.botId === focus.botId && item.taskId === focus.taskId);
    if (!task) return;
    focused.current = key;
    if (focus.groupId) {
      groupTouched.current = true;
      setGroupId(focus.groupId);
    }
    void selectTask(task);
  }, [focus, tasks]);

  async function selectTask(task: CodyncTaskSummary) {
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
        botId: view.task.botId,
        taskId: view.task.taskId,
        groupId: groupId.trim() || settingsGroupId,
        name: name.trim(),
        body,
        source: "text",
      });
      setSubmitResult(result);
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

  async function checkSubmission() {
    const submissionId = submitResult?.receipt?.submissionId || submitResult?.import?.submissionId;
    if (!submissionId || checkBusy) return;
    setCheckBusy(true);
    setSubmitError(null);
    try {
      const receipt = await checkCodyncSubmission(submissionId);
      setSubmitResult((current) =>
        current
          ? {
              ...current,
              receipt,
              unconfirmed: receipt.status === "unconfirmed",
              checkHint: receipt.status === "unconfirmed" ? current.checkHint || "查一下是否已提交" : "",
            }
          : current,
      );
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : "核对失败");
    } finally {
      setCheckBusy(false);
    }
  }

  return (
    <section className="page codync-page">
      <div className="page-head">
        <h2>任务</h2>
        <p>选择一条已完成的任务，核对结论后写入分组。</p>
      </div>
      {phase === "loading" ? <Feedback tone="loading" title="正在读取已完成的任务" /> : null}
      {phase === "disconnected" ? (
        <Feedback tone="error" title="Codync 未连接">
          启动本机 Codync 后，重新打开任务页。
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
          detailTitle="导入"
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <>
              {tasks.length > 0 ? (
                <SelectableList
                  items={tasks}
                  getKey={taskKey}
                  selectedKey={selectedKey}
                  onSelect={(task) => void selectTask(task)}
                  label="已完成任务"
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
              {nextCursor ? (
                <Button variant="secondary" disabled={listBusy} onClick={() => void loadMore()}>
                  {listBusy ? "读取中" : "继续加载"}
                </Button>
              ) : null}
            </>
          }
          detail={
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
              {submitResult ? (
                <ImportReceipt
                  result={submitResult}
                  busy={checkBusy}
                  onCheck={() => void checkSubmission()}
                  onOpenDiagnostic={onOpenDiagnostic}
                />
              ) : null}
              {submitError ? (
                <Feedback tone="error" title="写入失败">
                  {submitError}
                </Feedback>
              ) : null}
            </>
          }
        />
      ) : null}
    </section>
  );
}

function ImportReceipt({
  result,
  busy,
  onCheck,
  onOpenDiagnostic,
}: {
  result: CodyncImportResult;
  busy: boolean;
  onCheck: () => void;
  onOpenDiagnostic?: (submissionId: string) => void;
}) {
  const submissionId = result.receipt?.submissionId || result.import?.submissionId || "";
  const statusLabel = result.unconfirmed ? "暂未确认" : result.receipt?.statusLabel || "";
  const tone = result.unconfirmed || result.duplicate ? "warning" : "success";
  return (
    <div className={result.unconfirmed || result.duplicate ? "banner banner-amber codync-receipt" : "banner banner-green codync-receipt"} role="status">
      <StatusLabel tone={tone}>{result.duplicate ? "已有回执" : statusLabel || "已写入"}</StatusLabel>
      {statusLabel ? <p>回执状态 {statusLabel}</p> : null}
      {submissionId ? <p className="ui-mono">提交标识 {submissionId}</p> : null}
      {result.message ? <p>{result.message}</p> : null}
      {result.duplicate ? <p>这是已有回执，不是新的一次写入。</p> : null}
      {result.unconfirmed && submissionId ? (
        <div className="button-row">
          <Button variant="secondary" disabled={busy} onClick={onCheck}>
            {busy ? "正在核对" : "查一下是否已提交"}
          </Button>
          {onOpenDiagnostic ? (
            <Button variant="secondary" onClick={() => onOpenDiagnostic(submissionId)}>
              到集成诊断核对
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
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
