import { useCallback, useEffect, useRef, useState } from "react";
import type { CandidateSource, DispatchHandoff, DispatchRunView, TaskDraftSnapshot, WorkerCapabilities } from "@graphiti-ui/domain";
import { DISPATCH_APPROVAL_NOTE } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { CandidateQueue } from "../candidates/CandidateQueue";
import { Button } from "../ui";
import "./dispatch.css";

interface DispatchBoard {
  mode: "live" | "sample";
  transport: string;
  connected: boolean;
  message: string;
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
  onOpenTask,
  onActiveRun,
  onOpenHandoff,
  onOpenDiagnostic,
}: {
  preferredDraftId?: string | null;
  onOpenTask?: (botId: string, taskId: string, groupId: string) => void;
  onActiveRun?: (run: DispatchRunView | null) => void;
  onOpenHandoff?: (run: DispatchRunView) => void;
  onOpenDiagnostic?: (submissionId: string) => void;
} = {}) {
  const [board, setBoard] = useState<DispatchBoard | null>(null);
  const [draftId, setDraftId] = useState("");
  const [botId, setBotId] = useState("");
  const [folder, setFolder] = useState("");
  const [approval, setApproval] = useState("ask");
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);
  const [reviewBotId, setReviewBotId] = useState("");
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [decision, setDecision] = useState("");
  const [rationale, setRationale] = useState("");
  const [scope, setScope] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [queueTick, setQueueTick] = useState(0);

  const load = useCallback(async () => {
    const next = await api<DispatchBoard>("/api/dispatch");
    setBoard(next);
    setDraftId((current) => current || next.drafts[0]?.id || "");
    setBotId((current) => current || next.drafts[0]?.botId || next.capabilities?.bots[0]?.botId || "");
    setFolder((current) => current || next.drafts[0]?.folder || next.capabilities?.bots[0]?.folder || "");
    setReviewBotId((current) => current || next.capabilities?.bots.find((bot) => bot.botId !== next.drafts[0]?.botId)?.botId || "");
    setError(null);
    return next;
  }, []);

  useEffect(() => {
    load().catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "派单页加载失败"));
  }, [load]);

  const appliedDraft = useRef<string | null>(null);
  useEffect(() => {
    if (!board) return;
    const saved = readSavedRun();
    if (preferredDraftId && board.drafts.some((item) => item.id === preferredDraftId) && appliedDraft.current !== preferredDraftId) {
      appliedDraft.current = preferredDraftId;
      applyDraft(preferredDraftId);
    }
    if (saved && saved.draftId === (preferredDraftId || draftId || board.drafts[0]?.id)) {
      const found = board.runs.find((item) => item.id === saved.runId);
      if (found) focusRun(found);
    }
  }, [board, preferredDraftId]);

  const draft = board?.drafts.find((item) => item.id === draftId) ?? board?.drafts[0] ?? null;
  const handoff = board?.handoffs.find((item) => item.id === handoffId && item.draft.id === draft?.id) ?? null;
  const runs = board?.runs.filter((item) => item.draftId === draft?.id) ?? [];
  const run = runs.find((item) => item.id === activeRunId) ?? null;
  const canQueue = Boolean(run && run.status === "done" && run.taskId && run.conclusion.trim());
  const adoption = handoff?.adopted;
  const reviewRun = handoff?.reviewRunId ? board?.runs.find((item) => item.id === handoff.reviewRunId) ?? null : null;

  async function launch() {
    if (!draft) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await api<LaunchResponse>("/api/dispatch/launch", {
        method: "POST",
        body: JSON.stringify({
          draftId: draft.id,
          botId,
          folder,
          approval,
          clientRequestId: requestId,
        }),
      });
      focusRun(result.run);
      setNotice(result.run.replayed ? "沿用了同一次派单，没有新建任务。" : "任务已创建。");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "派单失败");
      setNotice("如果刚才超时，再点一次会沿用同一个 clientRequestId。");
    } finally {
      setBusy(false);
    }
  }

  async function relaunch() {
    if (!run) return;
    setBusy(true);
    try {
      const result = await api<LaunchResponse>(`/api/dispatch/runs/${run.id}/launch`, { method: "POST", body: "{}" });
      setNotice(result.run.replayed ? "沿用了同一次派单，没有新建任务。" : "已重新派单。");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "重试派单失败");
    } finally {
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
    if (!handoff) return;
    setBusy(true);
    try {
      const result = await api<LaunchResponse>(`/api/dispatch/handoffs/${handoff.id}/review`, {
        method: "POST",
        body: JSON.stringify({
          botId: reviewBotId,
          folder,
          approval: "ask",
          clientRequestId: crypto.randomUUID(),
          simulateFailure,
        }),
      });
      setNotice("评审任务已创建。");
      focusRun(result.run);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "发起评审失败");
    } finally {
      setBusy(false);
    }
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
          确认草稿后调用 thread_launch。超时再试会沿用同一个 clientRequestId。跟踪用 thread_wait，完成后用 thread_read 把结论填进交接。
          时间均为北京时间。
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
        {notice ? <div className="banner banner-green">{notice}</div> : null}
      </section>

      <div className="dispatch-grid">
        <section className="card">
          <h3>草稿</h3>
          <p className="dispatch-kicker">{board?.draftSource === "task-prep" ? "来自项目任务准备" : "契约样例"}</p>
          <label>
            草稿
            <select value={draft?.id ?? ""} onChange={(event) => applyDraft(event.target.value)}>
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
          <div className="form-grid" style={{ marginTop: 12 }}>
            <label>
              Bot
              <select value={botId} onChange={(event) => setBotId(event.target.value)}>
                {(board?.capabilities?.bots ?? []).map((bot) => (
                  <option key={bot.botId} value={bot.botId}>
                    {bot.name} · {bot.level}
                  </option>
                ))}
              </select>
            </label>
            <label>
              目录
              <input value={folder} onChange={(event) => setFolder(event.target.value)} />
            </label>
            <label>
              审批
              <select value={approval} onChange={(event) => setApproval(event.target.value)}>
                <option value="ask">ask · 每次请求都要你批</option>
                <option value="auto">auto</option>
                <option value="allow">allow</option>
              </select>
            </label>
          </div>
          <div className="dispatch-actions">
            <button className="btn" type="button" disabled={busy || !draft} onClick={() => void launch()}>
              确认并派单
            </button>
            <button className="btn btn-ghost" type="button" disabled={busy || !run || Boolean(run.taskId)} onClick={() => void relaunch()}>
              超时后沿用原编号重试
            </button>
          </div>
          <p className="hint mono">clientRequestId {requestId}</p>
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
            <div className="form-grid">
              <label>
                评审 Bot
                <select value={reviewBotId} onChange={(event) => setReviewBotId(event.target.value)}>
                  {(board?.capabilities?.bots ?? []).map((bot) => (
                    <option key={bot.botId} value={bot.botId}>
                      {bot.name}
                    </option>
                  ))}
                </select>
              </label>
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
              <button className="btn btn-ghost" type="button" disabled={busy || !handoff.implementationConclusion} onClick={() => void review()}>
                换一个 Bot 发起评审
              </button>
              {reviewRun?.taskId ? (
                <button className="btn" type="button" disabled={busy} onClick={() => void wait(reviewRun.id)}>
                  刷新评审
                </button>
              ) : null}
            </div>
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

  function applyDraft(id: string) {
    const next = board?.drafts.find((item) => item.id === id);
    setDraftId(id);
    if (!next) return;
    setActiveRunId(null);
    setHandoffId(null);
    onActiveRun?.(null);
    resetDecision();
    setBotId(next.botId);
    setFolder(next.folder);
    setRequestId(crypto.randomUUID());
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
    if (original.id !== draft.id) applyDraft(original.id);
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
    onActiveRun?.(item);
    rememberRun(item.draftId, item.id, item.handoffId);
  }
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
