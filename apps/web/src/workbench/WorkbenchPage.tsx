import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeGroupId, temporalPhase, type DispatchRunView, type TaskCitationSnapshot, type TaskDraft, type TaskFactSnapshot } from "@graphiti-ui/domain";
import { api } from "../api";
import { CitationCheckPanel } from "../citation/CitationCheckPanel";
import { DecisionLogPage } from "../decisions/DecisionLogPage";
import { DispatchPage } from "../dispatch/DispatchPage";
import { HandoffPage } from "../handoff/HandoffPage";
import { TaskPrepPage } from "../tasks/TaskPrepPage";
import { Feedback } from "../ui";
import "../tasks/tasks.css";
import "../handoff/handoff.css";
import "./workbench.css";

type Step = "prep" | "cite" | "dispatch" | "handoff" | "decisions";

const DRAFT_KEY = "graphiti-workbench-draft";

export function WorkbenchPage({
  onOpenTask,
  onOpenDiagnostic,
}: {
  onOpenDiagnostic: (submissionId: string) => void;
  onOpenTask: (botId: string, taskId: string, groupId: string) => void;
}) {
  const located = useMemo(() => readLocation(), []);
  const [step, setStep] = useState<Step>(located.step);
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [activeRun, setActiveRun] = useState(() => located.runId ? { id: located.runId, draftId: located.draftId } : null);
  const runId = activeRun?.id;
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const initialDraftId = located.draftId;
  const stepRef = useRef(step);
  const runRef = useRef(activeRun);
  stepRef.current = step;
  runRef.current = activeRun;

  const remember = useCallback((next: TaskDraft | null) => {
    setDraft(next);
    if (!next) return;
    sessionStorage.setItem(DRAFT_KEY, next.id);
    if (stepRef.current !== "handoff" && runRef.current && runRef.current.draftId !== next.id) {
      setActiveRun(null);
    }
    writeLocation(next.id, stepRef.current, stepRef.current === "handoff" ? runRef.current?.id ?? null : null);
  }, []);

  useEffect(() => {
    if (draft || step !== "decisions" || !initialDraftId) return;
    let cancelled = false;
    api<{ drafts: TaskDraft[] }>("/api/task-prep")
      .then((body) => {
        if (cancelled) return;
        const found = body.drafts.find((item) => item.id === initialDraftId) ?? null;
        if (found) {
          setDraftError(null);
          remember(found);
          return;
        }
        setDraftError("没有这份草稿，不能打开它的决策日志。");
      })
      .catch((caught: unknown) => {
        if (!cancelled) setDraftError(caught instanceof Error ? caught.message : "读不到草稿");
      });
    return () => {
      cancelled = true;
    };
  }, [draft, initialDraftId, remember, step]);

  function openHandoff(nextRun: { id: string; draftId: string | null }) {
    setActiveRun(nextRun);
    setStep("handoff");
    const draftId = nextRun.draftId;
    if (draftId) sessionStorage.setItem(DRAFT_KEY, draftId);
    writeLocation(draftId, "handoff", nextRun.id);
  }

  function chooseStep(next: Step) {
    if (next === "handoff") {
      if (activeRun) openHandoff(activeRun);
      return;
    }
    setStep(next);
    writeLocation(draft?.id ?? initialDraftId, next, null);
  }

  const snapshots = useMemo(() => (draft ? citationsOf(draft) : []), [draft]);
  const missingSource = draft?.facts.filter((fact) => fact.episodes.length === 0).length ?? 0;

  async function applyCitations(next: TaskCitationSnapshot[]) {
    if (!draft) return;
    const facts = factsFromCitations(draft.facts, next);
    const body = await api<{ draft: TaskDraft | null }>(`/api/task-prep/drafts/${draft.id}`, {
      method: "PUT",
      body: JSON.stringify({
        goal: draft.goal,
        acceptance: draft.acceptance,
        constraints: draft.constraints,
        facts,
      }),
    });
    if (body.draft) remember(body.draft);
    setNotice("已按你勾选的引用更新草稿。无法核实的仍是旧快照。");
    setError(null);
  }

  return (
    <div className="workbench">
      <header className="page-head">
        <h2>项目</h2>
        <p>准备带来源的任务草稿，复核引用后交给 Codync。已回写的决定在决策日志里按草稿的项目和分组查看。</p>
      </header>
      <div className="workbench-steps" role="tablist" aria-label="项目任务步骤">
        <button type="button" className={step === "prep" ? "is-active" : ""} onClick={() => chooseStep("prep")}>
          1. 准备草稿
        </button>
        <button type="button" className={step === "cite" ? "is-active" : ""} disabled={!draft} onClick={() => chooseStep("cite")}>
          2. 复核引用
        </button>
        <button type="button" className={step === "dispatch" ? "is-active" : ""} disabled={!draft} onClick={() => chooseStep("dispatch")}>
          3. 派单与回写
        </button>
        <button type="button" className={step === "handoff" ? "is-active" : ""} disabled={!runId} onClick={() => chooseStep("handoff")}>
          4. 交接单
        </button>
        <button type="button" className={step === "decisions" ? "is-active" : ""} disabled={!draft && !initialDraftId} onClick={() => chooseStep("decisions")}>
          决策日志
        </button>
      </div>
      {notice ? <p className="banner banner-green">{notice}</p> : null}
      {error ? <p className="banner banner-danger">{error}</p> : null}
      {step === "prep" ? (
        <TaskPrepPage embedded initialDraftId={initialDraftId} onActiveDraft={remember} />
      ) : null}
      {step === "cite" && draft ? (
        <section className="card">
          <h3>按分组和事实 UUID 复核</h3>
          <p className="hint">
            草稿 {draft.projectName} · 分组 {draft.groupId} · Bot {draft.botId}。复核不会自动派单。
            {missingSource > 0 ? ` 有 ${missingSource} 条事实没有来源 UUID，派单前请确认是否仍要带上。` : " 勾选的事实都带来源 UUID。"}
          </p>
          <CitationCheckPanel
            snapshots={snapshots}
            onDraftChange={(next) => {
              void applyCitations(next).catch((caught: unknown) => {
                setError(caught instanceof Error ? caught.message : "更新草稿失败");
              });
            }}
          />
          <button className="btn" type="button" onClick={() => chooseStep("dispatch")}>
            引用已确认，去派单
          </button>
        </section>
      ) : null}
      {step === "dispatch" ? (
        <DispatchPage
          preferredDraftId={draft?.id ?? initialDraftId}
          onOpenTask={onOpenTask}
          onActiveRun={(run: DispatchRunView | null) => {
            if (stepRef.current !== "handoff") setActiveRun(run);
          }}
          onOpenHandoff={openHandoff}
          onOpenDiagnostic={onOpenDiagnostic}
        />
      ) : null}
      {step === "handoff" && runId ? <HandoffPage runId={runId} /> : null}
      {step === "decisions" ? (
        <DecisionLogSection
          draft={draft}
          draftError={draftError}
          onOpenDiagnostic={onOpenDiagnostic}
          onOpenHandoff={(run, sourceDraftId) => openHandoff({ id: run, draftId: sourceDraftId })}
        />
      ) : null}
    </div>
  );
}

function DecisionLogSection({
  draft,
  draftError,
  onOpenDiagnostic,
  onOpenHandoff,
}: {
  draft: TaskDraft | null;
  draftError: string | null;
  onOpenDiagnostic: (submissionId: string) => void;
  onOpenHandoff: (runId: string, draftId: string | null) => void;
}) {
  if (draftError) {
    return (
      <Feedback tone="error" title="打不开决策日志">
        {draftError}
      </Feedback>
    );
  }
  if (!draft) return <Feedback tone="loading" title="正在读取这份草稿的项目和分组" />;
  const scopeError = draftScopeError(draft);
  if (scopeError) {
    return (
      <Feedback tone="error" title="这份草稿还不能列出决策">
        {scopeError}
      </Feedback>
    );
  }
  return (
    <DecisionLogPage
      projectId={draft.projectId.trim()}
      projectName={draft.projectName}
      groupId={draft.groupId}
      onOpenDiagnostic={onOpenDiagnostic}
      onOpenHandoff={onOpenHandoff}
    />
  );
}

function draftScopeError(draft: TaskDraft): string | null {
  if (!draft.projectId.trim()) return "这份草稿没有项目编号。同名项目要靠项目编号和分组分开。";
  try {
    normalizeGroupId(draft.groupId);
  } catch (caught) {
    return caught instanceof Error ? caught.message : "草稿分组不合法";
  }
  return null;
}

function citationsOf(draft: TaskDraft): TaskCitationSnapshot[] {
  return draft.facts.map((fact) => ({
    groupId: fact.groupId,
    factUuid: fact.uuid,
    fact: fact.fact,
    name: fact.name,
    validAt: fact.validAt,
    invalidAt: fact.invalidAt,
    episodeUuids: fact.episodes,
    historicalBackground: fact.historical,
  }));
}

function factsFromCitations(previous: TaskFactSnapshot[], next: TaskCitationSnapshot[]): TaskFactSnapshot[] {
  return next.map((item) => {
    const prior = previous.find((fact) => fact.uuid === item.factUuid);
    const temporal = temporalPhase(item.validAt, item.invalidAt, new Date());
    return {
      uuid: item.factUuid,
      fact: item.fact,
      name: item.name || prior?.name || "关系",
      groupId: item.groupId,
      validAt: item.validAt,
      invalidAt: item.invalidAt,
      episodes: item.episodeUuids,
      temporal,
      historical: temporal !== "current",
    };
  });
}

function readLocation(): { draftId: string | null; runId: string | null; step: Step } {
  const parts = window.location.hash.replace(/^#/, "").split("/").filter(Boolean);
  if (parts[0] !== "workbench") {
    return { draftId: sessionStorage.getItem(DRAFT_KEY), runId: null, step: "prep" };
  }
  if (parts[1] === "handoff" && parts[2]) {
    return { draftId: sessionStorage.getItem(DRAFT_KEY), runId: decodeURIComponent(parts[2]), step: "handoff" };
  }
  const draftId = parts[1] ? decodeURIComponent(parts[1]) : sessionStorage.getItem(DRAFT_KEY);
  if (parts[2] === "handoff" && parts[3]) {
    return { draftId, runId: decodeURIComponent(parts[3]), step: "handoff" };
  }
  if (parts[2] === "decisions") return { draftId, runId: null, step: "decisions" };
  return { draftId, runId: null, step: "prep" };
}

function writeLocation(draftId: string | null, step: Step, runId: string | null): void {
  const url = new URL(window.location.href);
  if (draftId && step === "handoff" && runId) url.hash = `workbench/${draftId}/handoff/${runId}`;
  else if (step === "handoff" && runId) url.hash = `workbench/handoff/${runId}`;
  else if (draftId && step === "decisions") url.hash = `workbench/${draftId}/decisions`;
  else if (draftId) url.hash = `workbench/${draftId}`;
  else url.hash = "workbench";
  window.history.replaceState(null, "", url);
}
