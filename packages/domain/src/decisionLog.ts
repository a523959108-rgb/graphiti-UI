import { normalizeGroupId } from "./args.js";
import type { DispatchHandoff, TaskRef } from "./dispatch.js";
import { SettingsError } from "./errors.js";
import { sheetIdForDispatch, type HandoffOrigin, type HandoffSheet } from "./handoff.js";
import { RECEIPT_STATUS_LABEL, isSubmissionId, type ReceiptStatus, type WriteReceipt } from "./receipt.js";
import { redact } from "./redact.js";

/**
 * 项目决策日志。
 * 只读本地已经开始回写或已经有回执的记录：派单交接上的预留提交和采纳结果，
 * 以及交接单上记下的写入。不访问 Codync，也不访问 Graphiti。
 * 同一次提交按 submissionId 合并。归属只看草稿或交接来源上冻结的项目编号和分组。
 */

export interface DecisionTaskRef {
  botId: string;
  botName: string;
  taskId: string;
}

export interface ProjectDecision {
  submissionId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  decision: string;
  rationale: string;
  scope: string;
  questionId: string | null;
  recordedAt: string;
  receiptStatus: ReceiptStatus | null;
  receiptStatusLabel: string;
  retrievalOutcome: "hit" | "miss" | "failed" | null;
  retrievalLabel: string;
  retrievalCaseId: string | null;
  factUuid: string | null;
  implementation: DecisionTaskRef | null;
  review: DecisionTaskRef | null;
  handoffSheetId: string | null;
  handoffRunId: string | null;
  dispatchHandoffId: string | null;
  draftId: string | null;
}

export interface DecisionLogInput {
  projectId: string;
  groupId: string;
  dispatchHandoffs: readonly DispatchHandoff[];
  sheets: readonly HandoffSheet[];
  receipts: readonly WriteReceipt[];
}

interface MutableDecision {
  submissionId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  decision: string;
  rationale: string;
  scope: string;
  decisionRank: number;
  questionId: string | null;
  recordedAt: string;
  timeRank: number;
  snapshotStatus: ReceiptStatus | null;
  confirmed: boolean;
  retrievalOutcome: "hit" | "miss" | "failed" | null;
  retrievalCaseId: string | null;
  factUuid: string | null;
  implementation: DecisionTaskRef | null;
  review: DecisionTaskRef | null;
  handoffSheetId: string | null;
  handoffRunId: string | null;
  dispatchHandoffId: string | null;
  draftId: string | null;
}

interface FrozenIdentity {
  projectId: string;
  projectName: string;
  groupId: string;
  draftId: string | null;
  dispatchHandoffId: string | null;
  runId: string | null;
  implementation: DecisionTaskRef | null;
  review: DecisionTaskRef | null;
}

const ADOPTED_RANK = 0;
const RECEIPT_RANK = 1;
const SHEET_RANK = 2;
const EMPTY_RANK = 3;
const RECEIPT_TIME = 0;
const WRITE_TIME = 1;
const UPDATE_TIME = 2;

export function collectProjectDecisions(input: DecisionLogInput): ProjectDecision[] {
  const projectId = input.projectId.trim();
  if (!projectId) throw new SettingsError("需要项目编号，才能按项目列出决策日志");
  const groupId = normalizeGroupId(input.groupId);
  const gathered = new Map<string, MutableDecision>();

  for (const handoff of input.dispatchHandoffs) {
    consider(gathered, fromDispatch(handoff, projectId, groupId));
  }
  for (const sheet of input.sheets) {
    const linked = findLinkedDispatch(sheet, input.dispatchHandoffs);
    const identity = identityOf(sheet, linked);
    if (!identity || !sameScope(projectId, groupId, identity.projectId, identity.groupId)) continue;
    for (const write of sheet.writes) {
      consider(gathered, fromWrite(sheet, write, identity, projectId, groupId));
    }
  }

  const decisions = [...gathered.values()].map((entry) => finish(entry, input.receipts, groupId));
  decisions.sort((left, right) => {
    const leftTime = Date.parse(left.recordedAt);
    const rightTime = Date.parse(right.recordedAt);
    const leftOk = Number.isFinite(leftTime);
    const rightOk = Number.isFinite(rightTime);
    if (leftOk && rightOk && leftTime !== rightTime) return rightTime - leftTime;
    if (leftOk !== rightOk) return leftOk ? -1 : 1;
    return left.submissionId < right.submissionId ? -1 : left.submissionId > right.submissionId ? 1 : 0;
  });
  return decisions;
}

function fromDispatch(handoff: DispatchHandoff, projectId: string, groupId: string): MutableDecision | null {
  const submissionId = (handoff.adopted?.submissionId ?? handoff.reservedSubmissionId)?.toLowerCase() ?? "";
  if (!isSubmissionId(submissionId)) return null;
  if (!sameScope(projectId, groupId, handoff.draft.projectId, handoff.draft.groupId)) return null;
  const adopted = handoff.adopted;
  return seed({
    submissionId,
    projectId,
    projectName: handoff.draft.projectName,
    groupId,
    decision: adopted?.decision ?? "",
    rationale: adopted?.rationale ?? "",
    scope: adopted?.scope ?? "",
    decisionRank: adopted ? ADOPTED_RANK : EMPTY_RANK,
    questionId: null,
    recordedAt: usableTime(handoff.updatedAt) ?? "",
    timeRank: UPDATE_TIME,
    snapshotStatus: knownReceiptStatus(adopted?.receiptStatus),
    confirmed: Boolean(adopted),
    retrievalOutcome: adopted?.retrievalOutcome ?? null,
    retrievalCaseId: adopted?.retrievalCaseId ?? null,
    factUuid: adopted?.factUuid ?? null,
    implementation: fromTaskRef(handoff.implementation),
    review: fromTaskRef(handoff.review),
    handoffSheetId: null,
    handoffRunId: handoff.reviewRunId ?? handoff.implementationRunId,
    dispatchHandoffId: handoff.id,
    draftId: handoff.draft.id,
  });
}

function fromWrite(
  sheet: HandoffSheet,
  write: HandoffSheet["writes"][number],
  identity: FrozenIdentity,
  projectId: string,
  groupId: string,
): MutableDecision | null {
  const submissionId = write.submissionId.toLowerCase();
  if (!isSubmissionId(submissionId)) return null;
  const opinion = sheet.review?.opinions.find((item) => item.questionId === write.questionId) ?? null;
  const question = sheet.questions.find((item) => item.id === write.questionId) ?? null;
  const decision = opinion?.conclusion || (question ? `已回写：${question.text}` : "");
  return seed({
    submissionId,
    projectId,
    projectName: identity.projectName,
    groupId,
    decision,
    rationale: opinion?.evidence ?? "",
    scope: sheet.acceptance,
    decisionRank: SHEET_RANK,
    questionId: write.questionId,
    recordedAt: usableTime(write.submittedAt) ?? usableTime(sheet.updatedAt) ?? "",
    timeRank: WRITE_TIME,
    snapshotStatus: null,
    confirmed: true,
    retrievalOutcome: null,
    retrievalCaseId: null,
    factUuid: null,
    implementation: identity.implementation ?? fromNames(sheet.agent, sheet.taskId),
    review: identity.review ?? fromNames(sheet.review?.agent ?? "", sheet.review?.taskId ?? ""),
    handoffSheetId: sheet.id,
    handoffRunId: identity.runId,
    dispatchHandoffId: identity.dispatchHandoffId,
    draftId: identity.draftId,
  });
}

function finish(entry: MutableDecision, receipts: readonly WriteReceipt[], groupId: string): ProjectDecision {
  const receipt = receipts.find((item) => item.submissionId.toLowerCase() === entry.submissionId) ?? null;
  let status = entry.snapshotStatus;
  if (receipt && receipt.groupId === groupId) {
    status = receipt.status;
    const submittedAt = usableTime(receipt.submittedAt);
    if (submittedAt) {
      entry.recordedAt = submittedAt;
      entry.timeRank = RECEIPT_TIME;
    }
    const parsed = parseMemoryBody(receipt.bodyExcerpt);
    if (parsed.decision && (!entry.decision || entry.decisionRank > RECEIPT_RANK)) {
      entry.decision = parsed.decision;
      entry.decisionRank = RECEIPT_RANK;
      if (parsed.rationale) entry.rationale = parsed.rationale;
      if (parsed.scope) entry.scope = parsed.scope;
    } else if (!entry.decision && receipt.name) {
      entry.decision = receipt.name;
      entry.decisionRank = RECEIPT_RANK;
    }
  }
  const decision = entry.decision.trim() || (entry.confirmed ? "已回写，决定正文还没有留下" : "回写已开始，决定正文还没有留下");
  return {
    submissionId: entry.submissionId,
    projectId: entry.projectId,
    projectName: redact(entry.projectName),
    groupId: entry.groupId,
    decision: redact(decision),
    rationale: redact(entry.rationale),
    scope: redact(entry.scope),
    questionId: entry.questionId,
    recordedAt: entry.recordedAt,
    receiptStatus: status,
    receiptStatusLabel: status ? RECEIPT_STATUS_LABEL[status] : entry.confirmed ? "回执状态没有记下" : "回写已开始",
    retrievalOutcome: entry.retrievalOutcome,
    retrievalLabel: retrievalLabel(entry.retrievalOutcome),
    retrievalCaseId: entry.retrievalCaseId,
    factUuid: entry.factUuid,
    implementation: redactTask(entry.implementation),
    review: redactTask(entry.review),
    handoffSheetId: entry.handoffSheetId,
    handoffRunId: entry.handoffRunId,
    dispatchHandoffId: entry.dispatchHandoffId,
    draftId: entry.draftId,
  };
}

function identityOf(sheet: HandoffSheet, linked: DispatchHandoff | null): FrozenIdentity | null {
  if (sheet.origin) return identityFromOrigin(sheet.origin);
  if (!linked) return null;
  return {
    projectId: linked.draft.projectId,
    projectName: linked.draft.projectName,
    groupId: linked.draft.groupId,
    draftId: linked.draft.id,
    dispatchHandoffId: linked.id,
    runId: linked.implementationRunId ?? linked.reviewRunId,
    implementation: fromTaskRef(linked.implementation),
    review: fromTaskRef(linked.review),
  };
}

function identityFromOrigin(origin: HandoffOrigin): FrozenIdentity {
  return {
    projectId: origin.projectId,
    projectName: origin.projectName,
    groupId: origin.groupId,
    draftId: origin.draftId,
    dispatchHandoffId: origin.dispatchHandoffId,
    runId: origin.openedFromRunId,
    implementation: fromNames(origin.implementation.botName, origin.implementation.taskId, origin.implementation.botId),
    review: origin.review ? fromNames(origin.review.botName, origin.review.taskId, origin.review.botId) : null,
  };
}

function findLinkedDispatch(sheet: HandoffSheet, handoffs: readonly DispatchHandoff[]): DispatchHandoff | null {
  const originId = sheet.origin?.dispatchHandoffId;
  if (originId) {
    const found = handoffs.find((item) => item.id === originId);
    if (found) return found;
  }
  return (
    handoffs.find((item) => {
      try {
        return sheetIdForDispatch(item.id) === sheet.id;
      } catch {
        return false;
      }
    }) ?? null
  );
}

function consider(gathered: Map<string, MutableDecision>, next: MutableDecision | null): void {
  if (!next) return;
  const existing = gathered.get(next.submissionId);
  if (!existing) {
    gathered.set(next.submissionId, next);
    return;
  }
  if (next.decision && (next.decisionRank < existing.decisionRank || !existing.decision)) {
    existing.decision = next.decision;
    existing.decisionRank = next.decisionRank;
  }
  if (!existing.rationale && next.rationale) existing.rationale = next.rationale;
  if (!existing.scope && next.scope) existing.scope = next.scope;
  if (!existing.questionId && next.questionId) existing.questionId = next.questionId;
  if (next.recordedAt && (next.timeRank < existing.timeRank || !existing.recordedAt)) {
    existing.recordedAt = next.recordedAt;
    existing.timeRank = next.timeRank;
  }
  if (!existing.snapshotStatus && next.snapshotStatus) existing.snapshotStatus = next.snapshotStatus;
  if (next.confirmed) existing.confirmed = true;
  if (!existing.retrievalOutcome && next.retrievalOutcome) existing.retrievalOutcome = next.retrievalOutcome;
  if (!existing.retrievalCaseId && next.retrievalCaseId) existing.retrievalCaseId = next.retrievalCaseId;
  if (!existing.factUuid && next.factUuid) existing.factUuid = next.factUuid;
  existing.implementation = richerTask(existing.implementation, next.implementation);
  existing.review = richerTask(existing.review, next.review);
  if (next.handoffSheetId) existing.handoffSheetId = next.handoffSheetId;
  if (next.handoffRunId) existing.handoffRunId = next.handoffRunId;
  if (!existing.dispatchHandoffId && next.dispatchHandoffId) existing.dispatchHandoffId = next.dispatchHandoffId;
  if (!existing.draftId && next.draftId) existing.draftId = next.draftId;
  if (!existing.projectName && next.projectName) existing.projectName = next.projectName;
}

function seed(entry: MutableDecision): MutableDecision {
  return entry;
}

function sameScope(projectId: string, groupId: string, candidateProject: string, candidateGroup: string): boolean {
  if (candidateProject.trim() !== projectId) return false;
  try {
    return normalizeGroupId(candidateGroup) === groupId;
  } catch {
    return false;
  }
}

function knownReceiptStatus(value: string | null | undefined): ReceiptStatus | null {
  if (value === "queued" || value === "已入队") return "queued";
  if (value === "matched" || value === "已找到对应片段") return "matched";
  if (value === "unconfirmed" || value === "暂未确认") return "unconfirmed";
  return null;
}

function retrievalLabel(outcome: ProjectDecision["retrievalOutcome"]): string {
  if (outcome === "hit") return "命中";
  if (outcome === "miss") return "未命中";
  if (outcome === "failed") return "请求失败";
  return "尚未跑";
}

function parseMemoryBody(body: string): { decision: string; rationale: string; scope: string } {
  return {
    decision: lineValue(body, "最终决策"),
    rationale: lineValue(body, "理由"),
    scope: lineValue(body, "适用范围"),
  };
}

function lineValue(body: string, label: string): string {
  const prefix = `${label}：`;
  const line = body.split("\n").find((item) => item.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : "";
}

function fromTaskRef(ref: TaskRef | null): DecisionTaskRef | null {
  if (!ref) return null;
  return fromNames(ref.botName, ref.taskId, ref.botId);
}

function fromNames(botName: string, taskId: string, botId = ""): DecisionTaskRef | null {
  const task: DecisionTaskRef = { botId: botId.trim(), botName: botName.trim(), taskId: taskId.trim() };
  if (!task.botId && !task.botName && !task.taskId) return null;
  return task;
}

function richerTask(current: DecisionTaskRef | null, next: DecisionTaskRef | null): DecisionTaskRef | null {
  if (!next) return current;
  if (!current) return next;
  if (!current.botId && next.botId) return next;
  if (!current.taskId && next.taskId) return next;
  return current;
}

function redactTask(task: DecisionTaskRef | null): DecisionTaskRef | null {
  if (!task) return null;
  return { botId: task.botId, botName: redact(task.botName), taskId: redact(task.taskId) };
}

function usableTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}
