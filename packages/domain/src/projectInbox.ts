import { normalizeGroupId } from "./args.js";
import { CANDIDATE_ROLE_LABEL, CANDIDATE_STATUS_LABEL, type CandidateRecord } from "./candidates.js";
import {
  DISPATCH_STATUS_LABEL,
  type DispatchHandoff,
  type DispatchPhase,
  type DispatchRole,
  type DispatchRun,
} from "./dispatch.js";
import { isSubmissionId, RECEIPT_STATUS_LABEL, type ReceiptStatus, type WriteReceipt } from "./receipt.js";

/**
 * 从已有草稿、派单、交接和待采纳队列派生项目待办。
 * 只认草稿冻结的 projectId 与 groupId。不按项目名称或 Bot 归并，也不另存运行、交接、候选或回执。
 */

export const PROJECT_INBOX_ACTION_LABEL = {
  "track-implement": "继续跟踪实施",
  "track-review": "继续跟踪评审",
  "prepare-review": "打开已完成的实施准备评审",
  "view-pending": "查看待处理结论",
  "check-receipt": "查写入回执",
} as const;

export type ProjectInboxAction = keyof typeof PROJECT_INBOX_ACTION_LABEL;
export type ProjectInboxDisposition = "pending" | "done";
export type ProjectInboxFilter = "all" | ProjectInboxDisposition;

export interface ProjectInboxDraft {
  id: string;
  projectId: string;
  projectName: string;
  groupId: string;
  goal: string;
}

export interface ProjectInboxItem {
  id: string;
  action: ProjectInboxAction;
  actionLabel: string;
  disposition: ProjectInboxDisposition;
  projectId: string;
  projectName: string;
  groupId: string;
  draftId: string;
  draftGoal: string;
  role: DispatchRole | null;
  roleLabel: string;
  status: string;
  statusLabel: string;
  runId: string | null;
  handoffId: string | null;
  candidateId: string | null;
  submissionId: string | null;
  note: string;
  updatedAt: string;
}

export interface ProjectInboxView {
  projectId: string;
  drafts: ProjectInboxDraft[];
  items: ProjectInboxItem[];
}

const ACTIVE_RUN = new Set<DispatchPhase>(["launching", "waiting", "working", "needsYou"]);
const RECEIPT_STATUSES = new Set<ReceiptStatus>(["queued", "matched", "unconfirmed"]);

export function deriveProjectInbox(input: {
  projectId: string;
  drafts: readonly ProjectInboxDraft[];
  runs: readonly DispatchRun[];
  handoffs: readonly DispatchHandoff[];
  candidates: readonly CandidateRecord[];
  receipts?: readonly Pick<WriteReceipt, "submissionId" | "groupId" | "status">[];
}): ProjectInboxView {
  const projectId = input.projectId.trim();
  const drafts = draftsFor(input.drafts, projectId);
  if (!projectId) return { projectId: "", drafts: [], items: [] };
  const runsById = new Map(input.runs.map((run) => [run.id, run]));
  const receiptsById = new Map(input.receipts?.map((receipt) => [receipt.submissionId, receipt]));
  const items: ProjectInboxItem[] = [];
  for (const draft of drafts) {
    for (const handoff of input.handoffs) {
      if (!handoffMatches(handoff, draft)) continue;
      const implementLink = linkedRun(runsById, handoff.implementationRunId, "implement", draft, handoff);
      const reviewLink = linkedRun(runsById, handoff.reviewRunId, "review", draft, handoff);
      const implement = implementLink.run;
      const review = reviewLink.run;
      if (implement && ACTIVE_RUN.has(implement.status)) {
        items.push(runItem(draft, handoff, implement, "track-implement", implement.activity.trim()));
      }
      if (review && ACTIVE_RUN.has(review.status)) {
        items.push(runItem(draft, handoff, review, "track-review", review.activity.trim()));
      }
      const conclusion = handoff.implementationConclusion?.trim() ?? "";
      if (
        !implementLink.unreliable &&
        implement?.status === "done" &&
        conclusion &&
        !reviewLink.unreliable &&
        (!review || review.status === "failed" || review.status === "stopped")
      ) {
        items.push(runItem(draft, handoff, implement, "prepare-review", prepareNote(review)));
      }
      const submissionId = submissionOf(handoff);
      if (submissionId) {
        const receipt = receiptsById.get(submissionId);
        const rawStatus = receipt && sameGroup(receipt.groupId, draft.groupId)
          ? receipt.status
          : handoff.adopted?.submissionId === submissionId ? handoff.adopted.receiptStatus : "";
        items.push(
          item({
            action: "check-receipt",
            key: `${handoff.id}:${submissionId}`,
            draft,
            disposition: receiptDisposition(rawStatus),
            role: review ? "review" : implement ? "implement" : null,
            status: rawStatus,
            statusLabel: receiptStatusLabel(rawStatus),
            runId: review?.id ?? implement?.id ?? null,
            handoffId: handoff.id,
            candidateId: null,
            submissionId,
            note: "沿用原来的提交标识查看回执。",
            updatedAt: handoff.updatedAt,
          }),
        );
      }
    }
    for (const candidate of input.candidates) {
      if (!candidateMatches(candidate, draft, input.handoffs)) continue;
      items.push(
        item({
          action: "view-pending",
          key: candidate.id,
          draft,
          disposition: "pending",
          role: candidate.source.role,
          status: candidate.status,
          statusLabel: CANDIDATE_STATUS_LABEL[candidate.status],
          runId: candidate.source.runId,
          handoffId: candidate.source.handoffId,
          candidateId: candidate.id,
          submissionId: null,
          note: candidate.source.summary,
          updatedAt: candidate.updatedAt,
        }),
      );
    }
  }
  items.sort(compareItems);
  return { projectId, drafts, items };
}

export function filterProjectInbox(items: readonly ProjectInboxItem[], filter: ProjectInboxFilter): ProjectInboxItem[] {
  if (filter === "all") return [...items];
  return items.filter((item) => item.disposition === filter);
}

function draftsFor(drafts: readonly ProjectInboxDraft[], projectId: string): ProjectInboxDraft[] {
  if (!projectId) return [];
  const seen = new Set<string>();
  const scoped: ProjectInboxDraft[] = [];
  for (const draft of drafts) {
    if (draft.projectId !== projectId || !draft.id || seen.has(draft.id)) continue;
    seen.add(draft.id);
    scoped.push({
      id: draft.id,
      projectId: draft.projectId,
      projectName: draft.projectName,
      groupId: draft.groupId,
      goal: draft.goal,
    });
  }
  return scoped;
}

function handoffMatches(handoff: DispatchHandoff, draft: ProjectInboxDraft): boolean {
  return (
    handoff.draft.id === draft.id &&
    handoff.draft.projectId === draft.projectId &&
    sameGroup(handoff.draft.groupId, draft.groupId)
  );
}

function runMatches(run: DispatchRun, draft: ProjectInboxDraft, handoff: DispatchHandoff): boolean {
  return run.handoffId === handoff.id && run.draftId === draft.id && sameGroup(run.groupId, draft.groupId);
}

function linkedRun(
  runs: ReadonlyMap<string, DispatchRun>,
  runId: string | null,
  role: DispatchRole,
  draft: ProjectInboxDraft,
  handoff: DispatchHandoff,
): { run: DispatchRun | null; unreliable: boolean } {
  if (!runId) return { run: null, unreliable: false };
  const run = runs.get(runId);
  if (!run || run.role !== role || !runMatches(run, draft, handoff)) return { run: null, unreliable: true };
  return { run, unreliable: false };
}

function candidateMatches(candidate: CandidateRecord, draft: ProjectInboxDraft, handoffs: readonly DispatchHandoff[]): boolean {
  if (candidate.status !== "pending") return false;
  const source = candidate.source;
  if (source.draftId !== draft.id || source.projectId !== draft.projectId || !sameGroup(source.groupId, draft.groupId)) {
    return false;
  }
  const handoff = handoffs.find((item) => item.id === source.handoffId);
  return !handoff || handoffMatches(handoff, draft);
}

function sameGroup(left: string, right: string): boolean {
  try {
    return normalizeGroupId(left) === normalizeGroupId(right);
  } catch {
    return false;
  }
}

function submissionOf(handoff: DispatchHandoff): string {
  const adopted = handoff.adopted?.submissionId ?? "";
  if (isSubmissionId(adopted)) return adopted;
  const reserved = handoff.reservedSubmissionId ?? "";
  return isSubmissionId(reserved) ? reserved : "";
}

function receiptDisposition(status: string): ProjectInboxDisposition {
  if (status === "matched" || status === RECEIPT_STATUS_LABEL.matched) return "done";
  return "pending";
}

function receiptStatusLabel(status: string): string {
  if (RECEIPT_STATUSES.has(status as ReceiptStatus)) return RECEIPT_STATUS_LABEL[status as ReceiptStatus];
  if (status === "已入队" || status === "已找到对应片段" || status === "暂未确认") return status;
  return "待核对";
}

function prepareNote(review: DispatchRun | null): string {
  if (!review) return "实施已完成，还没有评审。";
  if (review.status === "failed") return "实施已完成，上一次评审失败。";
  if (review.status === "stopped") return "实施已完成，上一次评审已停止。";
  return "实施已完成，可以准备评审。";
}

function runItem(
  draft: ProjectInboxDraft,
  handoff: DispatchHandoff,
  run: DispatchRun,
  action: "track-implement" | "track-review" | "prepare-review",
  note: string,
): ProjectInboxItem {
  return item({
    action,
    key: run.id,
    draft,
    disposition: "pending",
    role: run.role,
    status: run.status,
    statusLabel: DISPATCH_STATUS_LABEL[run.status],
    runId: run.id,
    handoffId: handoff.id,
    candidateId: null,
    submissionId: null,
    note,
    updatedAt: run.updatedAt,
  });
}

function item(input: {
  action: ProjectInboxAction;
  key: string;
  draft: ProjectInboxDraft;
  disposition: ProjectInboxDisposition;
  role: DispatchRole | null;
  status: string;
  statusLabel: string;
  runId: string | null;
  handoffId: string | null;
  candidateId: string | null;
  submissionId: string | null;
  note: string;
  updatedAt: string;
}): ProjectInboxItem {
  return {
    id: `${input.action}:${input.key}`,
    action: input.action,
    actionLabel: PROJECT_INBOX_ACTION_LABEL[input.action],
    disposition: input.disposition,
    projectId: input.draft.projectId,
    projectName: input.draft.projectName,
    groupId: input.draft.groupId,
    draftId: input.draft.id,
    draftGoal: input.draft.goal,
    role: input.role,
    roleLabel: input.role ? CANDIDATE_ROLE_LABEL[input.role] : "回执",
    status: input.status,
    statusLabel: input.statusLabel,
    runId: input.runId,
    handoffId: input.handoffId,
    candidateId: input.candidateId,
    submissionId: input.submissionId,
    note: input.note,
    updatedAt: input.updatedAt,
  };
}

function compareItems(left: ProjectInboxItem, right: ProjectInboxItem): number {
  if (left.disposition !== right.disposition) return left.disposition === "pending" ? -1 : 1;
  const time = right.updatedAt.localeCompare(left.updatedAt);
  if (time !== 0) return time;
  return left.id.localeCompare(right.id);
}
