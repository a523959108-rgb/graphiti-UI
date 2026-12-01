import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DISPATCH_APPROVAL_NOTE,
  suggestDispatchBots,
  type BotAssignment,
  type BotChoice as BotChoiceModel,
  type BotSuggestResult,
  type CandidateSource,
  type DispatchHandoff,
  type DispatchRunView,
  type TaskDraftSnapshot,
  type WorkerCapabilities,
} from "@graphiti-ui/domain";
import { ApiError, api } from "../api";
import { formatBeijing } from "../format";
import { CandidateQueue } from "../candidates/CandidateQueue";
import { Button } from "../ui";
import { BotChoice } from "./BotChoice";
import "./dispatch.css";

interface DispatchBoard {
  mode: "live" | "sample";
  transport: string;
  connected: boolean;
  message: string;
  capabilityDetail?: string;
  draftSource: string;
  gaps: string[];
  capabilities: WorkerCapabilities | null;
  drafts: TaskDraftSnapshot[];
  runs: DispatchRunView[];
  handoffs: DispatchHandoff[];
}

interface LaunchResponse {
  run: DispatchRunView;
  handoff: DispatchHandoff | null;
  approvalNote?: string | null;
  error?: string;
  unconfirmed?: boolean;
}

interface AdoptResponse {
  duplicate: boolean;
  handoff: DispatchHandoff;
  receipt: { status: string; submissionId: string; groupId: string; statusLabel?: string } | null;
  retrieval: {
    outcome?: string | null;
    retrievalOutcome?: string | null;
    rank?: number | null;
    factUuid?: string | null;
    error?: string;
  };
  message?: string;
}

const RUN_KEY = "graphiti-workbench-run";

export function DispatchPage({
  preferredDraftId = null,
  preferredRunId = null,
  onOpenTask,
  onSelectDraft,
  onActiveRun,
  onOpenHandoff,
  onOpenDiagnostic,
}: {
  preferredDraftId?: string | null;
  preferredRunId?: string | null;
  onSelectDraft?: (draftId: string) => void;
  onOpenTask?: (botId: string, taskId: string, groupId: string) => void;
  onActiveRun?: (run: DispatchRunView | null) => void;
  onOpenHandoff?: (run: DispatchRunView) => void;
  onOpenDiagnostic?: (submissionId: string) => void;
} = {}) {
  const [board, setBoard] = useState<DispatchBoard | null>(null);
  const [draftId, setDraftId] = useState("");
  const [approval, setApproval] = useState("ask");
  const [implementPick, setImplementPick] = useState<BotPick | null>(null);
  const [reviewPick, setReviewPick] = useState<BotPick | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [decision, setDecision] = useState("");
  const [rationale, setRationale] = useState("");
  const [scope, setScope] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState<string>(() => crypto.randomUUID());
  const [queueTick, setQueueTick] = useState(0);
  const [reviewRequestId, setReviewRequestId] = useState<string>(() => crypto.randomUUID());
  const posting = useRef(false);

  const load = useCallback(async () => {
    const next = await api<DispatchBoard>("/api/dispatch");
    setBoard(next);
    setDraftId((current) => current || next.drafts[0]?.id || "");
    setError(null);
    return next;
  }, []);

  useEffect(() => {
    load().catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "派单页加载失败"));
  }, [load]);

  const missingDraft = Boolean(board && preferredDraftId && !board.drafts.some((item) => item.id === preferredDraftId));
  const appliedTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!board || missingDraft) return;
    const target = preferredDraftId ? JSON.stringify([preferredDraftId, preferredRunId]) : null;
    if (preferredDraftId && board.drafts.some((item) => item.id === preferredDraftId) && appliedTarget.current !== target) {
      appliedTarget.current = target;
      applyDraft(preferredDraftId, preferredRunId);
      return;
    }
    if (activeRunId || (preferredRunId && draftId === preferredDraftId)) return;
    const key = draftId || preferredDraftId || board.drafts[0]?.id || "";
    if (!key) return;
    const pool = board.runs.filter((item) => item.draftId === key);
    const saved = readSavedRun();
    const savedRun = saved?.draftId === key ? pool.find((item) => item.id === saved.runId) ?? null : null;
    const resume = savedRun ?? pickResume(pool);
    if (!resume) return;
    focusRun(resume);
    rememberImplement(pool, resume);
  }, [board, preferredDraftId, preferredRunId, activeRunId, draftId, missingDraft]);

  const draft = missingDraft ? null : board?.drafts.find((item) => item.id === draftId) ?? board?.drafts[0] ?? null;
  const handoff = board?.handoffs.find((item) => item.id === handoffId && item.draft.id === draft?.id) ?? null;
  const runs = board?.runs.filter((item) => item.draftId === draft?.id) ?? [];
  const run = runs.find((item) => item.id === activeRunId) ?? null;
  const canQueue = Boolean(run && run.status === "done" && run.taskId && run.conclusion.trim());
  const adoption = handoff?.adopted;
  const reviewRun = handoff?.reviewRunId ? board?.runs.find((item) => item.id === handoff.reviewRunId) ?? null : null;
  const implementRun =
    runs.find((item) => item.role === "implement" && item.clientRequestId === requestId) ??
    [...runs].reverse().find((item) => item.role === "implement" && !item.taskId && item.status === "launching") ??
    [...runs].reverse().find((item) => item.role === "implement" && item.taskId) ??
    null;
  const reviewPending = Boolean(reviewRun && !reviewRun.taskId && reviewRun.status === "launching");
  const reviewCanStart = !reviewRun || reviewRun.status === "failed" || reviewRun.status === "stopped";
  const implementPending = runs.some((item) => item.role === "implement" && !item.taskId && item.status === "launching");
  const history = useMemo(() => assignmentsFor(board, draft), [board, draft]);
  const implementSuggestion = useMemo(
    () => (draft && board ? suggestionFor(board, draft, "implement", history) : null),
    [board, draft, history],
  );
  const reviewSuggestion = useMemo(
    () => (draft && board ? suggestionFor(board, draft, "review", history) : null),
    [board, draft, history],
  );
  const implement = resolvePick(implementPick, implementSuggestion, draft?.id ?? "");
  const reviewChoice = resolvePick(reviewPick, reviewSuggestion, draft?.id ?? "");

  async function launch(fresh = false) {
    if (!draft || !implement.confirmed || !implement.choice || posting.current) return;
    if (!fresh && implementRun?.taskId) {
      focusRun(implementRun);
      setNotice("已有任务编号，继续跟踪，没有重新派单。");
      setError(null);
      void wait(implementRun.id);
      return;
    }
    posting.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);
    const id = fresh ? crypto.randomUUID() : requestId;
    if (fresh) setRequestId(id);
    try {
      const result = await postDispatch("/api/dispatch/launch", {
        draftId: draft.id,
        botId: implement.choice.botId,
        folder: implement.choice.launchFolder,
        approval,
        clientRequestId: id,
        fresh,
      });
      await settle(result, id, result.body.run.replayed ? "沿用了同一次派单，没有新建任务。" : "任务已创建。");
    } catch (caught) {
      const next = await load().catch(() => null);
      const pending =
        next?.runs.find((item) => item.clientRequestId === id && item.role === "implement") ??
        next?.runs.find((item) => item.role === "implement" && item.draftId === draft.id && item.status === "launching" && !item.taskId);
      if (pending) {
        focusRun(pending);
        setNotice("如果刚才超时或连接中断，再试会沿用同一个 clientRequestId。");
      }
      setError(caught instanceof Error ? caught.message : "派单失败");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  async function relaunch() {
    if (!run || posting.current) return;
    posting.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await postDispatch(`/api/dispatch/runs/${run.id}/launch`, {});
      await settle(result, run.clientRequestId, result.body.run.replayed ? "沿用了同一次派单，没有新建任务。" : "已重新派单。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "重试派单失败");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  async function wait(runId: string) {
    setBusy(true);
    try {
      const result = await api<LaunchResponse>(`/api/dispatch/runs/${runId}/wait`, { method: "POST", body: "{}" });
      if (result.approvalNote) setNotice(result.approvalNote);
      else if (result.run.status === "done") setNotice("任务已完成，结论已写入交接。");
      else setNotice(null);
      if (result.run.role === "review" && result.run.conclusion) {
        setDecision((current) => current || result.run.conclusion);
        setRationale((current) => current || "评审结论已读入。");
      } else if (result.run.role === "implement" && result.run.conclusion) {
        setDecision((current) => current || result.run.conclusion);
      }
      if (result.handoff?.draft.projectName) setScope((current) => current || result.handoff?.draft.projectName || "");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "跟踪失败");
    } finally {
      setBusy(false);
    }
  }

  async function review() {
    if (!handoff || !reviewChoice.confirmed || !reviewChoice.choice || posting.current) return;
    const pending = Boolean(reviewRun && !reviewRun.taskId && reviewRun.status === "launching");
    let id = pending && reviewRun ? reviewRun.clientRequestId : reviewRequestId;
    if (!pending && reviewRun && (reviewRun.status === "failed" || reviewRun.status === "stopped") && id === reviewRun.clientRequestId) {
      id = crypto.randomUUID();
    }
    setReviewRequestId(id);
    posting.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await postDispatch(`/api/dispatch/handoffs/${handoff.id}/review`, {
        botId: reviewChoice.choice.botId,
        folder: reviewChoice.choice.launchFolder,
        approval: "ask",
        clientRequestId: id,
        simulateFailure,
      });
      await settle(result, id, "评审任务已创建。");
    } catch (caught) {
      const next = await load().catch(() => null);
      const pendingRun = next?.runs.find(
        (item) => item.role === "review" && item.handoffId === handoff.id && item.status === "launching" && !item.taskId,
      );
      if (pendingRun) {
        focusRun(pendingRun);
        setNotice("评审超时，再试会沿用原来的 clientRequestId。");
      }
      setError(caught instanceof Error ? caught.message : "发起评审失败");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  async function settle(result: { status: number; body: LaunchResponse }, sentId: string, created: string) {
    const next = result.body.run;
    if (next.role === "implement") setRequestId(next.clientRequestId);
    if (next.role === "review") setReviewRequestId(next.clientRequestId);
    focusRun(next);
    if (result.status === 504) setNotice("派单超时，尚未确认是否创建。再试会沿用同一个 clientRequestId。");
    else if (next.taskId && next.clientRequestId !== sentId) setNotice("已有任务编号，继续跟踪，没有重新派单。");
    else if (next.replayed) setNotice("沿用了同一次派单，没有新建任务。");
    else setNotice(created);
    setError(null);
    await load();
  }

  async function adopt(checkOnly = false) {
    if (!handoff) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const result = await api<AdoptResponse>(`/api/dispatch/handoffs/${handoff.id}/adopt`, {
        method: "POST",
        body: JSON.stringify(checkOnly ? {} : { decision, rationale, scope }),
      });
      const rank = result.retrieval.rank ? `，排名 ${result.retrieval.rank}` : "";
      const outcome = result.retrieval.outcome ?? result.retrieval.retrievalOutcome ?? null;
      setNotice(
        `回执 ${receiptLabel(result.receipt?.statusLabel ?? result.receipt?.status)}，分组 ${result.receipt?.groupId ?? handoff.draft.groupId}。检索${outcomeLabel(outcome)}${rank}。`,
      );
      await load();
    } catch (caught) {
      await load().catch(() => undefined);
      setError(caught instanceof Error ? caught.message : "请求失败");
    } finally {
      setBusy(false);
    }
  }

  async function enqueue() {
    if (!run || !canQueue) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const result = await api<{ duplicate: boolean }>(`/api/candidates/runs/${run.id}`, {
        method: "POST",
        body: "{}",
      });
      setNotice(
        result.duplicate
          ? "这条结论已在队列里，沿用原来的记录。"
          : "已加入待采纳队列。采纳只记在队列里，不会写入 Graphiti。",
      );
      setQueueTick((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加入队列失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dispatch-page">
      <section className="card">
        <h2>派单</h2>
        <p className="hint">
          确认草稿后调用 thread_launch。超时或重开页面会沿用原来的 clientRequestId。已经保存的任务编号只继续跟踪。
          跟踪用 thread_wait，完成后用 thread_read 把结论填进交接。时间均为北京时间。
        </p>
        {board?.mode === "sample" ? (
          <div className="banner banner-amber" role="status">
            样例 Codync，没有连接本机进程。每点一次「刷新跟踪」往前走一拍。真实任务的审批要到 Codync 里处理，这里不能代点。
          </div>
        ) : null}
        {board && !board.connected ? (
          <div className="banner banner-danger" role="status">
            Codync 未连接
          </div>
        ) : null}
        {board?.gaps.map((gap) => (
          <p key={gap} className="hint">
            {gap}
          </p>
        ))}
        {error ? <div className="banner banner-danger">{error}</div> : null}
        {missingDraft ? <div className="banner banner-danger" role="alert">找不到指定草稿。请选择要打开的草稿。</div> : null}
        {notice ? <div className="banner banner-green">{notice}</div> : null}
      </section>

      <div className="dispatch-grid">
        <section className="card">
          <h3>草稿</h3>
          <p className="dispatch-kicker">{board?.draftSource === "task-prep" ? "来自项目任务准备" : "契约样例"}</p>
          <label>
            草稿
            <select aria-label="草稿" value={draft?.id ?? ""} onChange={(event) => {
              onSelectDraft?.(event.target.value);
              applyDraft(event.target.value);
            }}>
              {missingDraft ? <option value="" disabled>请选择草稿</option> : null}
              {(board?.drafts ?? []).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.projectName} · {item.goal}
                </option>
              ))}
            </select>
          </label>
          {draft ? (
            <>
              <p>
                分组 {draft.groupId} · {draft.projectName}
              </p>
              <p>{draft.goal}</p>
              <p className="hint">验收：{draft.acceptance || "未写"}</p>
              <p className="hint">约束：{draft.constraints || "未写"}</p>
              <ul className="dispatch-facts">
                {draft.facts.map((fact) => (
                  <li key={fact.uuid}>
                    {fact.historical ? "历史背景" : "当前"} · {fact.fact}
                    <div className="mono">{fact.uuid}</div>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {implementSuggestion ? (
            <BotChoice
              result={implementSuggestion}
              selectedId={implement.choice?.botId ?? null}
              confirmed={implement.confirmed}
              onSelect={(choice) => draft && setImplementPick({ draftId: draft.id, botId: choice.botId, confirmed: false })}
              onConfirm={(choice) => draft && setImplementPick({ draftId: draft.id, botId: choice.botId, confirmed: true })}
            />
          ) : null}
          {reviewSuggestion ? (
            <BotChoice
              result={reviewSuggestion}
              selectedId={reviewChoice.choice?.botId ?? null}
              confirmed={reviewChoice.confirmed}
              onSelect={(choice) => draft && setReviewPick({ draftId: draft.id, botId: choice.botId, confirmed: false })}
              onConfirm={(choice) => draft && setReviewPick({ draftId: draft.id, botId: choice.botId, confirmed: true })}
            />
          ) : null}
          <div className="form-grid" style={{ marginTop: 12 }}>
            <label>
              审批
              <select value={approval} onChange={(event) => setApproval(event.target.value)}>
                <option value="ask">ask · 每次请求都要你批</option>
                <option value="auto">auto</option>
                <option value="allow">allow</option>
              </select>
            </label>
          </div>
          {implement.confirmed && implement.choice ? (
            <p className="hint">已确认实施 Bot {implement.choice.name}。目录 {implement.choice.launchFolder}。确认后才会派单。</p>
          ) : (
            <p className="hint">先在上面的确认页选定实施 Bot。选择本身不会派单。</p>
          )}
          <div className="dispatch-actions">
            <button
              className="btn"
              type="button"
              disabled={busy || !draft || !implement.confirmed}
              onClick={() => void launch()}
            >
              {implementRun?.taskId ? "继续跟踪" : "确认并派单"}
            </button>
            <button className="btn btn-ghost" type="button" disabled={busy || !run || Boolean(run.taskId)} onClick={() => void relaunch()}>
              超时后沿用原编号重试
            </button>
            {runs.some((item) => item.role === "implement" && item.taskId) ? (
              <button className="btn btn-ghost" type="button" disabled={busy || implementPending || !implement.confirmed} onClick={() => void launch(true)}>
                另开一次派单
              </button>
            ) : null}
          </div>
          <p className="hint mono">clientRequestId {implementRun?.clientRequestId ?? requestId}</p>
          {implementRun?.taskId ? <p className="hint">任务 {implementRun.taskId} 已保存。继续跟踪不会再次派单。</p> : null}
        </section>

        <section className="card" id="dispatch-current-task">
          <h3>跟踪</h3>
          {run ? (
            <>
              <p>
                {run.role === "review" ? "评审" : "实现"} · {run.statusLabel} · {run.target.botName}
              </p>
              <p className="hint">{run.activity}</p>
              <p className="hint">更新 {formatBeijing(run.updatedAt)}</p>
              {run.taskId ? <p className="mono">任务 {run.taskId}</p> : <p className="hint">还没有任务编号</p>}
              {run.needsApproval || run.status === "needsYou" ? (
                <div className="banner banner-amber">{DISPATCH_APPROVAL_NOTE}</div>
              ) : null}
              {run.conclusion ? <p>{run.conclusion}</p> : null}
              <div className="dispatch-actions">
                <button className="btn" type="button" disabled={busy || !run.taskId} onClick={() => void wait(run.id)}>
                  刷新跟踪
                </button>
                {onOpenHandoff ? (
                  <Button variant="secondary" disabled={busy} onClick={() => onOpenHandoff(run)}>
                    打开交接单
                  </Button>
                ) : null}
                {canQueue ? (
                  <Button variant="secondary" disabled={busy} onClick={() => void enqueue()}>
                    加入待采纳队列
                  </Button>
                ) : null}
              </div>
              {canQueue ? null : <p className="hint">完成后才能把结论放进待采纳队列。</p>}
            </>
          ) : (
            <p className="hint">还没有派单。重启后已保存的任务会留在下面。</p>
          )}
          <h3 style={{ marginTop: 18 }}>已保存</h3>
          <ul className="quiet-list">
            {runs.map((item) => (
              <li key={item.id}>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => focusRun(item)}>
                  {item.statusLabel} · {item.target.botName} · {item.taskId ?? "待编号"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="card" id="dispatch-handoff">
        <h3>交接</h3>
        {handoff ? (
          <>
            <p>
              实现 {refText(handoff.implementation)}
              {handoff.implementation && onOpenTask ? (
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  onClick={() =>
                    onOpenTask(
                      handoff.implementation?.botId ?? "",
                      handoff.implementation?.taskId ?? "",
                      handoff.draft.groupId,
                    )
                  }
                >
                  在任务页查看
                </button>
              ) : null}
            </p>
            <p>评审 {refText(handoff.review)}</p>
            <p className="hint">实现结论：{handoff.implementationConclusion || "还没有"}</p>
            <p className="hint">评审结论：{handoff.reviewConclusion || handoff.reviewFailure || "还没有"}</p>
            <p className="hint">
              {reviewChoice.confirmed && reviewChoice.choice
                ? `已确认评审 Bot ${reviewChoice.choice.name}。`
                : "评审 Bot 还没有确认。回到上面的选 Bot，确认后再发起评审。"}
            </p>
            <div className="form-grid">
              <label className="check" style={{ alignSelf: "end" }}>
                <input
                  type="checkbox"
                  checked={simulateFailure}
                  onChange={(event) => setSimulateFailure(event.target.checked)}
                  disabled={board?.mode !== "sample"}
                />
                样例里把这次评审模拟成失败
              </label>
            </div>
            <div className="dispatch-actions">
              <button
                className="btn btn-ghost"
                type="button"
                disabled={busy || !handoff.implementationConclusion || (!reviewPending && !reviewCanStart) || !reviewChoice.confirmed}
                onClick={() => void review()}
              >
                {reviewPending ? "沿用原编号重试评审" : "换一个 Bot 发起评审"}
              </button>
              {reviewRun?.taskId ? (
                <button className="btn" type="button" disabled={busy} onClick={() => void wait(reviewRun.id)}>
                  刷新评审
                </button>
              ) : null}
            </div>
            {reviewPending && reviewRun ? <p className="hint mono">评审 clientRequestId {reviewRun.clientRequestId}</p> : null}
            {adoption ? (
              <>
                <p className="hint">
                  提交 {adoption.submissionId} · 分组 {handoff.draft.groupId} · 回执 {receiptLabel(adoption.receiptStatus)} · 检索 {outcomeLabel(adoption.retrievalOutcome)}
                </p>
                <div className="dispatch-actions">
                  {adoption.receiptStatus !== "matched" ? (
                    <Button variant="secondary" disabled={busy} onClick={() => void adopt(true)}>核对原回执</Button>
                  ) : null}
                  {onOpenDiagnostic ? (
                    <Button variant="text" disabled={busy} onClick={() => onOpenDiagnostic(adoption.submissionId)}>在集成诊断查看回执</Button>
                  ) : null}
                </div>
              </>
            ) : reviewRun && ["done", "failed", "stopped"].includes(reviewRun.status) ? (
              <>
                <div className="form-grid" style={{ marginTop: 12 }}>
                  <label className="span-2">
                    最终决策
                    <textarea rows={3} value={decision} onChange={(event) => setDecision(event.target.value)} />
                  </label>
                  <label>
                    理由
                    <textarea rows={3} value={rationale} onChange={(event) => setRationale(event.target.value)} />
                  </label>
                  <label>
                    适用范围
                    <input value={scope} onChange={(event) => setScope(event.target.value)} />
                  </label>
                </div>
                <div className="dispatch-actions">
                  <Button disabled={busy || !decision.trim() || !rationale.trim() || !scope.trim()} onClick={() => void adopt()}>
                    确认入库并用检索测试验收
                  </Button>
                </div>
              </>
            ) : null}

          </>
        ) : (
          <p className="hint">派单成功后，这里会留下实现和评审两个任务的引用。</p>
        )}
      </section>
      {draft ? (
        <CandidateQueue
          key={JSON.stringify([draft.projectId, draft.groupId])}
          projectId={draft.projectId}
          groupId={draft.groupId}
          reloadToken={queueTick}
          pinnedRunId={run?.id ?? null}
          onTrace={traceCandidate}
        />
      ) : null}
    </div>
  );

  function applyDraft(id: string, targetRunId: string | null = null) {
    const next = board?.drafts.find((item) => item.id === id);
    setDraftId(id);
    if (!next || !board) return;
    const pool = board.runs.filter((item) => item.draftId === id);
    const saved = readSavedRun();
    const savedRun = saved?.draftId === id ? pool.find((item) => item.id === saved.runId) ?? null : null;
    const requestedRun = targetRunId ? pool.find((item) => item.id === targetRunId && item.groupId === next.groupId) : null;
    const resume = targetRunId ? requestedRun : savedRun ?? pickResume(pool);
    if (targetRunId && !requestedRun) setError("当前草稿和分组中找不到这次运行。");
    if (!resume || resume.handoffId !== handoffId) resetDecision();
    if (resume) {
      focusRun(resume);
      rememberImplement(pool, resume);
    } else {
      setActiveRunId(null);
      setHandoffId(null);
      onActiveRun?.(null);
      setRequestId(crypto.randomUUID());
    }
    const reviewAttempt = [...pool].reverse().find((item) => item.role === "review" && item.status !== "failed" && item.status !== "stopped");
    if (reviewAttempt) setReviewRequestId(reviewAttempt.clientRequestId);
  }

  function rememberImplement(pool: DispatchRunView[], resume: DispatchRunView) {
    if (resume.role === "implement") return;
    const implement = [...pool].reverse().find((item) => item.role === "implement" && (Boolean(item.taskId) || item.status === "launching"));
    if (implement) setRequestId(implement.clientRequestId);
  }

  function resetDecision() {
    setDecision("");
    setRationale("");
    setScope("");
  }

  function traceCandidate(source: CandidateSource, target: "task" | "writeback") {
    const found = board?.runs.find((item) => item.id === source.runId);
    const original = board?.drafts.find((item) => item.id === source.draftId);
    if (
      !draft || !original || !found ||
      source.projectId !== draft.projectId || source.groupId !== draft.groupId ||
      original.projectId !== source.projectId || original.groupId !== source.groupId ||
      found.draftId !== original.id || found.groupId !== source.groupId || found.handoffId !== source.handoffId
    ) {
      setError("当前项目与分组中找不到这条来源任务。");
      return;
    }
    if (original.id !== draft.id) {
      onSelectDraft?.(original.id);
      applyDraft(original.id, found.id);
    }
    focusRun(found);
    setError(null);
    setNotice(target === "writeback" ? "已打开这条结论的交接与回写。" : "已打开来源任务。");
    document.getElementById(target === "writeback" ? "dispatch-handoff" : "dispatch-current-task")?.scrollIntoView({
      block: "nearest",
    });
  }

  function focusRun(item: DispatchRunView) {
    if (item.handoffId !== handoffId) resetDecision();
    setActiveRunId(item.id);
    setHandoffId(item.handoffId);
    if (item.role === "implement") setRequestId(item.clientRequestId);
    if (item.role === "review") setReviewRequestId(item.clientRequestId);
    onActiveRun?.(item);
    rememberRun(item.draftId, item.id, item.handoffId);
  }
}

interface BotPick {
  draftId: string;
  botId: string;
  confirmed: boolean;
}

function assignmentsFor(board: DispatchBoard | null, draft: TaskDraftSnapshot | null): BotAssignment[] {
  if (!board || !draft) return [];
  return board.runs.flatMap((run) => {
    const owner = board.drafts.find((item) => item.id === run.draftId);
    if (!owner || owner.projectId !== draft.projectId || run.groupId !== draft.groupId || !run.target.botId) return [];
    return [
      {
        botId: run.target.botId,
        role: run.role,
        folder: run.target.folder,
        projectId: owner.projectId,
        groupId: run.groupId,
      },
    ];
  });
}

function suggestionFor(
  board: DispatchBoard,
  draft: TaskDraftSnapshot,
  role: "implement" | "review",
  history: BotAssignment[],
): BotSuggestResult {
  return suggestDispatchBots({
    role,
    draft,
    connected: board.connected,
    capabilities: board.capabilities,
    capabilityDetail: board.capabilityDetail,
    history,
  });
}

function resolvePick(
  pick: BotPick | null,
  suggestion: BotSuggestResult | null,
  draftId: string,
): { choice: BotChoiceModel | null; confirmed: boolean } {
  if (!suggestion) return { choice: null, confirmed: false };
  const chosen = pick && pick.draftId === draftId ? suggestion.choices.find((item) => item.botId === pick.botId) ?? null : null;
  const choice = chosen ?? suggestion.choices.find((item) => item.recommended) ?? suggestion.choices[0] ?? null;
  const confirmed = Boolean(pick && pick.draftId === draftId && pick.confirmed && chosen?.selectable && choice?.botId === pick.botId);
  return { choice, confirmed };
}

function pickResume(runs: DispatchRunView[]): DispatchRunView | null {
  const pending = [...runs].reverse().find((item) => !item.taskId && item.status === "launching");
  if (pending) return pending;
  const active = [...runs].reverse().find((item) => item.taskId && item.status !== "done" && item.status !== "failed" && item.status !== "stopped");
  if (active) return active;
  return [...runs].reverse().find((item) => Boolean(item.taskId)) ?? null;
}

async function postDispatch(path: string, body: Record<string, unknown>): Promise<{ status: number; body: LaunchResponse }> {
  const response = await fetch(path, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as LaunchResponse;
  if (response.status === 504 && payload.run) return { status: 504, body: payload };
  if (!response.ok) throw new ApiError(payload.error || `请求失败（${response.status}）`);
  return { status: response.status, body: payload };
}

function rememberRun(draftId: string, runId: string, handoffId: string | null): void {
  sessionStorage.setItem(RUN_KEY, JSON.stringify({ draftId, runId, handoffId }));
}

function readSavedRun(): { draftId: string; runId: string; handoffId: string | null } | null {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(RUN_KEY) ?? "") as { draftId?: string; runId?: string; handoffId?: string | null };
    if (!parsed.draftId || !parsed.runId) return null;
    return { draftId: parsed.draftId, runId: parsed.runId, handoffId: parsed.handoffId ?? null };
  } catch {
    return null;
  }
}

function refText(ref: { botName: string; taskId: string } | null): string {
  if (!ref) return "还没有";
  return `${ref.botName} · ${ref.taskId}`;
}

function receiptLabel(status: string | null | undefined): string {
  if (status === "matched" || status === "已找到对应片段") return "已找到对应片段";
  if (status === "queued" || status === "已入队") return "已入队";
  if (status === "unconfirmed" || status === "暂未确认") return "暂未确认";
  return status || "未知";
}

function outcomeLabel(outcome: string | null): string {
  if (outcome === "hit") return "命中";
  if (outcome === "miss") return "未命中";
  if (outcome === "failed") return "请求失败";
  return "尚未跑";
}
