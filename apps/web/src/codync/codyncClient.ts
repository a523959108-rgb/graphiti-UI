import {
  RECEIPT_STATUS_LABEL,
  classifyCodyncImportResult,
  type CodyncBatchOutcome,
  type CodyncImportRecord,
  type CodyncMemoryDraft,
  type CodyncTaskDetail,
  type CodyncTaskSummary,
  type CodyncLinkedFact,
  type CodyncReceiptLink,
  type CodyncReceiptLinkState,
  type PublicReceipt,
  type ReceiptStatus,
} from "@graphiti-ui/domain";
import { ApiError } from "../api";

/**
 * Codync 任务页的接口。只请求相对路径 /api，不写主机名。
 * 核对走已有的回执接口，不新开写入通道。
 */

export type CodyncTransport = "stdio" | "sample" | "http";

export interface CodyncStatus {
  connected: boolean;
  mode: "live" | "sample";
  transport: CodyncTransport;
  message: string;
}

export interface CodyncTaskPage {
  tasks: CodyncTaskSummary[];
  next: string | null;
}

export interface CodyncTaskView {
  task: CodyncTaskDetail;
  draft: CodyncMemoryDraft;
  imports: CodyncImportRecord[];
}

export interface CodyncImportInput {
  botId: string;
  taskId: string;
  groupId: string;
  name: string;
  body: string;
  source: "text";
}

export interface CodyncImportResult {
  duplicate: boolean;
  receipt: PublicReceipt | null;
  import: CodyncImportRecord | null;
  message: string;
  unconfirmed: boolean;
  checkHint: string;
}

export class CodyncDisconnectedError extends Error {
  constructor() {
    super("Codync 未连接");
    this.name = "CodyncDisconnectedError";
  }
}

export async function fetchCodyncStatus(): Promise<CodyncStatus> {
  const { response, body } = await request("/api/codync/status");
  if (response.status === 503) {
    return { connected: false, mode: modeOf(body.mode), transport: transportOf(body.transport), message: "Codync 未连接" };
  }
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const connected = body.connected === true;
  return {
    connected,
    mode: modeOf(body.mode),
    transport: transportOf(body.transport),
    message: connected ? text(body.message) : "Codync 未连接",
  };
}

export async function fetchCodyncTasks(cursor?: string | null): Promise<CodyncTaskPage> {
  const params = new URLSearchParams();
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  const { response, body } = await request(query ? `/api/codync/tasks?${query}` : "/api/codync/tasks");
  if (response.status === 503) throw new CodyncDisconnectedError();
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const tasks = Array.isArray(body.tasks) ? body.tasks.map(asTaskSummary).filter((task) => task !== null) : [];
  return { tasks, next: text(body.next) || null };
}

export async function fetchCodyncTask(botId: string, taskId: string): Promise<CodyncTaskView> {
  const path = `/api/codync/tasks/${encodeURIComponent(botId)}/${encodeURIComponent(taskId)}`;
  const { response, body } = await request(path);
  if (response.status === 503) throw new CodyncDisconnectedError();
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const task = asTaskDetail(body.task);
  const draft = asDraft(body.draft);
  if (!task || !draft) throw new ApiError("任务详情不完整");
  const imports = Array.isArray(body.imports) ? body.imports.map(asImport).filter((item) => item !== null) : [];
  return { task, draft, imports };
}

export async function submitCodyncImport(input: CodyncImportInput): Promise<CodyncImportResult> {
  const { response, body } = await request("/api/codync/imports", {
    method: "POST",
    body: JSON.stringify({
      botId: input.botId,
      taskId: input.taskId,
      groupId: input.groupId,
      name: input.name,
      body: input.body,
      source: "text",
    }),
  });
  if (response.status === 503) throw new CodyncDisconnectedError();
  if (response.status === 504) {
    return {
      duplicate: body.duplicate === true,
      receipt: asReceipt(body.receipt),
      import: asImport(body.import),
      message: text(body.message) || text(body.error) || "请求超时，尚未确认是否入队。",
      unconfirmed: true,
      checkHint: text(body.checkHint) || "查一下是否已提交",
    };
  }
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  return {
    duplicate: body.duplicate === true,
    receipt: asReceipt(body.receipt),
    import: asImport(body.import),
    message: text(body.message),
    unconfirmed: body.unconfirmed === true,
    checkHint: text(body.checkHint),
  };
}

export interface CodyncBatchItemInput {
  botId: string;
  taskId: string;
  name: string;
  body: string;
}

export interface CodyncBatchRow {
  botId: string;
  taskId: string;
  name: string;
  outcome: CodyncBatchOutcome;
  retryable: boolean;
  reconcile: boolean;
  permissionRevoked: boolean;
  status: number;
  duplicate: boolean;
  unconfirmed: boolean;
  message: string;
  error: string;
  checkHint: string;
  receipt: PublicReceipt | null;
  import: CodyncImportRecord | null;
}

export interface CodyncBatchResult {
  groupId: string;
  partial: boolean;
  summary: string;
  rows: CodyncBatchRow[];
}

/** 批量接口内部仍逐条调用单条导入。分组必须是已经确认过的那一个。 */
export async function submitCodyncBatch(input: { groupId: string; items: CodyncBatchItemInput[] }): Promise<CodyncBatchResult> {
  const { response, body } = await request("/api/codync/imports/batch", {
    method: "POST",
    body: JSON.stringify({
      groupId: input.groupId,
      groupConfirmed: true,
      items: input.items.map((item) => ({
        botId: item.botId,
        taskId: item.taskId,
        name: item.name,
        body: item.body,
      })),
    }),
  });
  if (response.status === 503) throw new CodyncDisconnectedError();
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const rows = Array.isArray(body.rows) ? body.rows.map(asBatchRow).filter((row) => row !== null) : [];
  return {
    groupId: text(body.groupId),
    partial: body.partial === true,
    summary: text(body.summary),
    rows,
  };
}

/** 把单条导入的结果收成批量行，供失败后的显式重试使用。 */
export function batchRowFromImport(
  item: CodyncBatchItemInput,
  result: CodyncImportResult,
  status: number,
): CodyncBatchRow {
  const classified = classifyCodyncImportResult({
    status,
    duplicate: result.duplicate,
    unconfirmed: result.unconfirmed,
    error: result.message,
  });
  const submissionId = result.receipt?.submissionId || result.import?.submissionId || "";
  return {
    botId: item.botId,
    taskId: item.taskId,
    name: item.name,
    outcome: classified.outcome,
    retryable: classified.retryable,
    reconcile: classified.reconcile && Boolean(submissionId),
    permissionRevoked: classified.permissionRevoked,
    status,
    duplicate: result.duplicate,
    unconfirmed: classified.outcome === "unconfirmed",
    message: result.message,
    error: "",
    checkHint: result.checkHint,
    receipt: result.receipt,
    import: result.import,
  };
}

export function failedBatchRow(item: CodyncBatchItemInput, message: string, permissionRevoked: boolean): CodyncBatchRow {
  return {
    botId: item.botId,
    taskId: item.taskId,
    name: item.name,
    outcome: "failed",
    retryable: true,
    reconcile: false,
    permissionRevoked,
    status: permissionRevoked ? 403 : 400,
    duplicate: false,
    unconfirmed: false,
    message: "",
    error: message,
    checkHint: "",
    receipt: null,
    import: null,
  };
}

/** 核对用已有的 POST /api/receipts/:submissionId/check，并带上这一次的分组。不会再次写入。 */
export async function checkCodyncSubmission(submissionId: string, groupId: string): Promise<PublicReceipt> {
  const params = new URLSearchParams();
  params.set("groupId", groupId.trim());
  const { response, body } = await request(
    `/api/receipts/${encodeURIComponent(submissionId)}/check?${params.toString()}`,
    { method: "POST" },
  );
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const receipt = asReceipt(body.receipt);
  if (!receipt || receipt.groupId !== groupId.trim()) throw new ApiError("回执不在这一分组");
  return receipt;
}

export function codyncReceiptLinkPath(botId: string, taskId: string, groupId: string): string {
  const params = new URLSearchParams();
  params.set("groupId", groupId.trim());
  return `/api/codync/tasks/${encodeURIComponent(botId)}/${encodeURIComponent(taskId)}/receipt?${params.toString()}`;
}

export function codyncTaskByReceiptPath(submissionId: string, groupId: string): string {
  const params = new URLSearchParams();
  params.set("groupId", groupId.trim());
  return `/api/codync/receipts/${encodeURIComponent(submissionId)}/task?${params.toString()}`;
}

const LINK_STATES = new Set<CodyncReceiptLinkState>([
  "linked",
  "received",
  "pending-index",
  "unconfirmed",
  "unlinked",
  "legacy",
  "unreadable",
  "absent",
]);

/**
 * 只收下与这次任务、分组一致的回执。事实还要带同一片段标识。
 * 对不上就当这次没有读到，避免把另一条任务或另一个分组画出来。
 */
export function parseCodyncReceiptLink(
  value: unknown,
  requested: { botId: string; taskId: string; groupId: string },
): CodyncReceiptLink | null {
  const row = asRecord(value);
  const groupId = requested.groupId.trim();
  if (text(row.botId) !== requested.botId || text(row.taskId) !== requested.taskId || text(row.groupId) !== groupId) {
    return null;
  }
  const state = row.state;
  if (!isLinkState(state)) return null;
  const episodeUuid = text(row.episodeUuid) || null;
  const facts: CodyncLinkedFact[] = [];
  if (episodeUuid && Array.isArray(row.facts)) {
    for (const item of row.facts) {
      const fact = asLinkedFact(item);
      if (fact && fact.groupId === groupId && fact.episodeUuid === episodeUuid) facts.push(fact);
    }
  }
  const receiptStatus = row.receiptStatus;
  return {
    botId: requested.botId,
    taskId: requested.taskId,
    groupId,
    submissionId: text(row.submissionId),
    receiptStatus: isReceiptStatus(receiptStatus) ? receiptStatus : null,
    statusLabel: text(row.statusLabel),
    mode: row.mode === "sample" || row.mode === "live" ? row.mode : null,
    state,
    note: text(row.note),
    checkAvailable: row.checkAvailable === true,
    episodeUuid,
    episodeName: text(row.episodeName) || null,
    facts,
  };
}

export async function fetchCodyncReceiptLink(input: {
  botId: string;
  taskId: string;
  groupId: string;
}): Promise<CodyncReceiptLink> {
  const { response, body } = await request(codyncReceiptLinkPath(input.botId, input.taskId, input.groupId));
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const link = parseCodyncReceiptLink(body, input);
  if (!link) throw new ApiError("回执不在这一任务的这一分组");
  return link;
}

export async function fetchCodyncTaskByReceipt(
  submissionId: string,
  groupId: string,
): Promise<CodyncImportRecord | null> {
  const { response, body } = await request(codyncTaskByReceiptPath(submissionId, groupId));
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const task = asImport(body.task);
  if (!task || task.submissionId.toLowerCase() !== submissionId.trim().toLowerCase() || task.groupId !== groupId.trim()) {
    return null;
  }
  return task;
}

async function request(path: string, init?: RequestInit): Promise<{ response: Response; body: Record<string, unknown> }> {
  if (!path.startsWith("/api/")) throw new ApiError("Codync 客户端只请求 /api");
  const response = await fetch(path, {
    ...init,
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  return { response, body: await readObject(response) };
}

async function readObject(response: Response): Promise<Record<string, unknown>> {
  const value = (await response.json().catch(() => ({}))) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function asTaskSummary(value: unknown): CodyncTaskSummary | null {
  const row = asRecord(value);
  const botId = text(row.botId);
  const taskId = text(row.taskId);
  if (!botId || !taskId || row.status !== "done") return null;
  return {
    botId,
    botName: text(row.botName) || "无 Bot",
    taskId,
    title: text(row.title) || taskId,
    status: "done",
    completedAt: text(row.completedAt) || null,
    resultExcerpt: text(row.resultExcerpt),
  };
}

function asTaskDetail(value: unknown): CodyncTaskDetail | null {
  const summary = asTaskSummary(value);
  if (!summary) return null;
  const row = asRecord(value);
  return {
    ...summary,
    result: text(row.result),
    lastReply: text(row.lastReply),
    startedAt: text(row.startedAt) || null,
  };
}

function asDraft(value: unknown): CodyncMemoryDraft | null {
  const row = asRecord(value);
  if (!text(row.name) && !text(row.body) && !text(row.sourceDescription)) return null;
  return {
    name: text(row.name),
    body: text(row.body),
    source: "text",
    sourceDescription: text(row.sourceDescription),
    groupId: text(row.groupId),
    referenceTime: text(row.referenceTime),
  };
}

function asBatchRow(value: unknown): CodyncBatchRow | null {
  const row = asRecord(value);
  const botId = text(row.botId);
  const taskId = text(row.taskId);
  const outcome = row.outcome;
  if (!botId || !taskId || !isBatchOutcome(outcome)) return null;
  return {
    botId,
    taskId,
    name: text(row.name),
    outcome,
    retryable: row.retryable === true,
    reconcile: row.reconcile === true,
    permissionRevoked: row.permissionRevoked === true,
    status: typeof row.status === "number" ? row.status : 0,
    duplicate: row.duplicate === true,
    unconfirmed: row.unconfirmed === true,
    message: text(row.message),
    error: text(row.error),
    checkHint: text(row.checkHint),
    receipt: asReceipt(row.receipt),
    import: asImport(row.import),
  };
}

function isBatchOutcome(value: unknown): value is CodyncBatchOutcome {
  return value === "imported" || value === "duplicate" || value === "unconfirmed" || value === "failed";
}

function asImport(value: unknown): CodyncImportRecord | null {
  const row = asRecord(value);
  const botId = text(row.botId);
  const taskId = text(row.taskId);
  const submissionId = text(row.submissionId);
  if (!botId || !taskId || !submissionId) return null;
  return {
    botId,
    taskId,
    botName: text(row.botName) || "无 Bot",
    completedAt: text(row.completedAt),
    groupId: text(row.groupId),
    submissionId,
    title: text(row.title),
  };
}

function asReceipt(value: unknown): PublicReceipt | null {
  const row = asRecord(value);
  const submissionId = text(row.submissionId);
  const status = row.status;
  if (!submissionId || !isReceiptStatus(status)) return null;
  const statusLabel = text(row.statusLabel) || RECEIPT_STATUS_LABEL[status];
  return { ...(row as unknown as PublicReceipt), submissionId, status, statusLabel };
}

function isReceiptStatus(value: unknown): value is ReceiptStatus {
  return value === "queued" || value === "matched" || value === "unconfirmed";
}

function isLinkState(value: unknown): value is CodyncReceiptLinkState {
  return typeof value === "string" && LINK_STATES.has(value as CodyncReceiptLinkState);
}

function asLinkedFact(value: unknown): CodyncLinkedFact | null {
  const row = asRecord(value);
  const uuid = text(row.uuid);
  const episodeUuid = text(row.episodeUuid);
  const groupId = text(row.groupId);
  if (!uuid || !episodeUuid || !groupId) return null;
  return { uuid, name: text(row.name), fact: text(row.fact), groupId, episodeUuid };
}

function modeOf(value: unknown): "live" | "sample" {
  return value === "sample" ? "sample" : "live";
}

function transportOf(value: unknown): CodyncTransport {
  if (value === "stdio" || value === "sample" || value === "http") return value;
  return "stdio";
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
