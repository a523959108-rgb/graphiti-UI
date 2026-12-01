import { normalizeGroupId } from "./args.js";
import type { DispatchHandoff, DispatchRole, DispatchRun } from "./dispatch.js";
import { SettingsError } from "./errors.js";
import { redact } from "./redact.js";

/**
 * 待采纳结论队列。
 * 用户从已经完成的实施或评审任务里确认一条结论。服务端只认 run 上的来源和草稿冻结的分组。
 * 同一 run 配上规范化之后相同的结论只保留一条，再次确认返回原来的记录。
 * 待审、采纳、暂缓都只改队列里的决定，不调用 Graphiti，也不代替现有回写。
 */

export const CANDIDATE_STATUS_LABEL = {
  pending: "待审",
  adopted: "采纳",
  deferred: "暂缓",
} as const;

export type CandidateStatus = keyof typeof CANDIDATE_STATUS_LABEL;

export const CANDIDATE_ROLE_LABEL: Record<DispatchRole, string> = {
  implement: "实施",
  review: "评审",
};

export const CANDIDATE_QUEUE_NOTE =
  "采纳只记在这条队列里，不会写入 Graphiti。要回写记忆，仍走交接上的确认入库。";

const CANDIDATE_LIMIT = 200;
const SUMMARY_MAX = 4000;
const ID_MAX = 80;

const STATUSES = new Set<CandidateStatus>(["pending", "adopted", "deferred"]);

export interface CandidateClaim {
  groupId?: string;
  botId?: string;
  taskId?: string;
  conclusion?: string;
}

export interface CandidateSource {
  runId: string;
  role: DispatchRole;
  botId: string;
  botName: string;
  taskId: string;
  groupId: string;
  projectId: string;
  projectName: string;
  draftId: string;
  handoffId: string;
  summary: string;
}

export interface CandidateRecord {
  id: string;
  status: CandidateStatus;
  source: CandidateSource;
  normalizedConclusion: string;
  createdAt: string;
  updatedAt: string;
}

export interface CandidateWriteback {
  handoffId: string;
  runId: string;
  note: string;
}

export interface CandidateView extends CandidateRecord {
  statusLabel: string;
  roleLabel: string;
  writeback: CandidateWriteback;
}

export interface CandidateConfirmResult {
  record: CandidateRecord;
  duplicate: boolean;
}

export function normalizeConclusion(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveCandidateSource(
  run: DispatchRun,
  handoff: DispatchHandoff,
  claim: CandidateClaim = {},
): CandidateSource {
  if (run.handoffId !== handoff.id) throw new SettingsError("这条派单不属于这份交接");
  if (run.role !== "implement" && run.role !== "review") throw new SettingsError("只有实施或评审任务可以加入队列");
  if (run.status !== "done") throw new SettingsError("任务还没完成，不能加入待采纳队列");
  const taskId = run.taskId?.trim() ?? "";
  if (!taskId) throw new SettingsError("任务还没有编号，不能加入待采纳队列");
  const summary = normalizeConclusion(redact(run.conclusion));
  if (!summary) throw new SettingsError("这条任务还没有结论，不能加入待采纳队列");
  if (summary.length > SUMMARY_MAX) throw new SettingsError("结论超过 4000 字");
  const groupId = normalizeGroupId(handoff.draft.groupId);
  if (normalizeGroupId(run.groupId) !== groupId) throw new SettingsError("这条派单的分组和草稿冻结分组不一致");
  assertClaim(claim.groupId, groupId, "分组和这条任务冻结的分组不一致");
  assertClaim(claim.botId, run.target.botId, "Bot 和这条任务不一致");
  assertClaim(claim.taskId, taskId, "任务编号和这条任务不一致");
  const claimedConclusion = claim.conclusion?.trim() ?? "";
  if (claimedConclusion && normalizeConclusion(redact(claimedConclusion)) !== summary) {
    throw new SettingsError("结论和这条任务读到的不一致");
  }
  const botId = run.target.botId.trim();
  if (!botId) throw new SettingsError("这条任务没有 Bot");
  const projectId = handoff.draft.projectId.trim();
  const projectName = handoff.draft.projectName.trim();
  const draftId = handoff.draft.id.trim();
  if (!projectId || !projectName || !draftId) throw new SettingsError("草稿缺少项目或分组，不能加入待采纳队列");
  return {
    runId: run.id,
    role: run.role,
    botId,
    botName: run.target.botName.trim() || "无 Bot",
    taskId,
    groupId,
    projectId,
    projectName,
    draftId,
    handoffId: handoff.id,
    summary,
  };
}

export function presentCandidate(record: CandidateRecord): CandidateView {
  const source = cloneSource(record.source);
  return {
    ...cloneRecord(record),
    source,
    statusLabel: CANDIDATE_STATUS_LABEL[record.status],
    roleLabel: CANDIDATE_ROLE_LABEL[source.role],
    writeback: {
      handoffId: source.handoffId,
      runId: source.runId,
      note: CANDIDATE_QUEUE_NOTE,
    },
  };
}

export function formatCandidateCopy(view: CandidateView): string {
  const source = view.source;
  return [
    `${source.projectName}（${source.projectId}）`,
    `分组 ${source.groupId}`,
    `${view.roleLabel} · ${source.botName} · ${source.botId}`,
    `任务 ${source.taskId}`,
    `Run ${source.runId}`,
    `交接 ${source.handoffId}`,
    `状态 ${view.statusLabel}`,
    "",
    source.summary,
  ].join("\n");
}

export function parseCandidates(value: unknown): CandidateRecord[] {
  const record = asRecord(value);
  if (record.version !== 1) throw new SettingsError("待采纳队列文件版本无法识别");
  if (!Array.isArray(record.candidates)) throw new SettingsError("待采纳队列文件格式不对");
  if (record.candidates.length > CANDIDATE_LIMIT) throw new SettingsError("待采纳队列记录过多");
  const parsed = record.candidates.map(parseCandidate);
  const seen = new Set<string>();
  for (const item of parsed) {
    const key = `${item.source.runId}\n${item.normalizedConclusion}`;
    if (seen.has(key)) throw new SettingsError("待采纳队列里有重复结论");
    seen.add(key);
  }
  return parsed;
}

export class CandidateBook {
  private records: CandidateRecord[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  list(): CandidateRecord[] {
    return this.records
      .map(cloneRecord)
      .sort((a, b) => compareNewest(a, b));
  }

  get(id: string): CandidateRecord | null {
    const found = this.records.find((item) => item.id === id);
    return found ? cloneRecord(found) : null;
  }

  replaceAll(records: CandidateRecord[]): void {
    this.records = records.map(cloneRecord);
  }

  confirm(source: CandidateSource): CandidateConfirmResult {
    const normalized = normalizeConclusion(source.summary);
    if (!normalized) throw new SettingsError("这条任务还没有结论，不能加入待采纳队列");
    const existing = this.records.find(
      (item) => item.source.runId === source.runId && item.normalizedConclusion === normalized,
    );
    if (existing) return { record: cloneRecord(existing), duplicate: true };
    if (this.records.length >= CANDIDATE_LIMIT) throw new SettingsError("待采纳队列已满");
    const stamp = this.now().toISOString();
    const record: CandidateRecord = {
      id: crypto.randomUUID(),
      status: "pending",
      source: { ...cloneSource(source), summary: normalized },
      normalizedConclusion: normalized,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.records.push(record);
    return { record: cloneRecord(record), duplicate: false };
  }

  setStatus(id: string, status: unknown): CandidateRecord {
    if (!isStatus(status)) throw new SettingsError("队列状态无法识别");
    const found = this.records.find((item) => item.id === id);
    if (!found) throw new SettingsError("没有这条待采纳结论");
    if (found.status === status) return cloneRecord(found);
    found.status = status;
    found.updatedAt = this.now().toISOString();
    return cloneRecord(found);
  }
}

function assertClaim(claimed: string | undefined, actual: string, message: string): void {
  const value = claimed?.trim() ?? "";
  if (value && value !== actual) throw new SettingsError(message);
}

function isStatus(value: unknown): value is CandidateStatus {
  return typeof value === "string" && STATUSES.has(value as CandidateStatus);
}

function parseCandidate(value: unknown): CandidateRecord {
  const record = asRecord(value);
  const source = asRecord(record.source);
  const role = source.role === "review" ? "review" : source.role === "implement" ? "implement" : null;
  if (!role) throw new SettingsError("队列里的任务角色无法识别");
  if (!isStatus(record.status)) throw new SettingsError("队列状态无法识别");
  const summary = normalizeConclusion(redact(text(source.summary)));
  if (!summary || summary.length > SUMMARY_MAX) throw new SettingsError("队列里的结论无法识别");
  const storedKey = text(record.normalizedConclusion).trim();
  if (storedKey && storedKey !== summary) throw new SettingsError("队列里的结论无法识别");
  return {
    id: requireId(record.id),
    status: record.status,
    source: {
      runId: requireId(source.runId),
      role,
      botId: requireId(source.botId),
      botName: text(source.botName).trim() || "无 Bot",
      taskId: requireId(source.taskId),
      groupId: normalizeGroupId(text(source.groupId)),
      projectId: requireId(source.projectId),
      projectName: requiredName(source.projectName),
      draftId: requireId(source.draftId),
      handoffId: requireId(source.handoffId),
      summary,
    },
    normalizedConclusion: summary,
    createdAt: requireTime(record.createdAt),
    updatedAt: requireTime(record.updatedAt),
  };
}

function cloneRecord(record: CandidateRecord): CandidateRecord {
  return { ...record, source: cloneSource(record.source) };
}

function cloneSource(source: CandidateSource): CandidateSource {
  return { ...source };
}

function compareNewest(a: CandidateRecord, b: CandidateRecord): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function requireId(value: unknown): string {
  const id = text(value).trim();
  if (!id || id.length > ID_MAX) throw new SettingsError("队列编号不合法");
  return id;
}

function requiredName(value: unknown): string {
  const name = text(value).trim();
  if (!name || name.length > 120) throw new SettingsError("队列里的项目名称无法识别");
  return name;
}

function requireTime(value: unknown): string {
  const raw = text(value);
  if (!raw || Number.isNaN(Date.parse(raw))) throw new SettingsError("队列时间无法解析");
  return raw;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
