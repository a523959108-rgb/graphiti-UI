import { useCallback, useMemo, useState } from "react";
import { temporalPhase, type TaskCitationSnapshot, type TaskDraft, type TaskFactSnapshot } from "@graphiti-ui/domain";
import { api } from "../api";
import { CitationCheckPanel } from "../citation/CitationCheckPanel";
import { DispatchPage } from "../dispatch/DispatchPage";
import { TaskPrepPage } from "../tasks/TaskPrepPage";
import "../tasks/tasks.css";
import "./workbench.css";

type Step = "prep" | "cite" | "dispatch";

const DRAFT_KEY = "graphiti-workbench-draft";

export function WorkbenchPage({
  onOpenTask,
}: {
  onOpenTask: (botId: string, taskId: string, groupId: string) => void;
}) {
  const [step, setStep] = useState<Step>("prep");
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const initialDraftId = useMemo(() => draftIdFromLocation(), []);

  const remember = useCallback((next: TaskDraft | null) => {
    setDraft(next);
    if (next) {
      sessionStorage.setItem(DRAFT_KEY, next.id);
      const url = new URL(window.location.href);
      url.hash = `workbench/${next.id}`;
      window.history.replaceState(null, "", url);
    }
  }, []);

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
        <p>从同一条任务走完：选择项目和分组，勾选有来源的事实，按 UUID 复核，确认后再派给样例 Codync。</p>
      </header>
      <div className="workbench-steps" role="tablist" aria-label="项目任务步骤">
        <button type="button" className={step === "prep" ? "is-active" : ""} onClick={() => setStep("prep")}>
          1. 准备草稿
        </button>
        <button type="button" className={step === "cite" ? "is-active" : ""} disabled={!draft} onClick={() => setStep("cite")}>
          2. 复核引用
        </button>
        <button type="button" className={step === "dispatch" ? "is-active" : ""} disabled={!draft} onClick={() => setStep("dispatch")}>
          3. 派单与回写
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
          <button className="btn" type="button" onClick={() => setStep("dispatch")}>
            引用已确认，去派单
          </button>
        </section>
      ) : null}
      {step === "dispatch" ? (
        <DispatchPage preferredDraftId={draft?.id ?? initialDraftId} onOpenTask={onOpenTask} />
      ) : null}
    </div>
  );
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

function draftIdFromLocation(): string | null {
  const hash = window.location.hash.replace(/^#/, "");
  const fromHash = hash.startsWith("workbench/") ? hash.slice("workbench/".length) : "";
  if (fromHash) return fromHash;
  return sessionStorage.getItem(DRAFT_KEY);
}
