import { normalizeGroupId } from "./args.js";
import { CODYNC_BATCH_LIMIT, type CodyncBatchOutcome } from "./codyncBatch.js";
import { findCodyncImport, type CodyncImportRecord } from "./codync.js";
import { SettingsError } from "./errors.js";
import { CHECK_SUBMISSION_LABEL, RECEIPT_STATUS_LABEL, isSubmissionId, type ReceiptStatus } from "./receipt.js";
import { redact } from "./redact.js";

/**
 * 批量导入刷新后的进度。只保存恢复画面所需的字段，并按连接模式和目标分组分开。
 * 恢复与核对只读取已有导入记录和回执，不会提交新的写入。
 */

export const CODYNC_BATCH_RECOVERY_STORAGE_KEY = "graphiti-ui.codync-batch-recovery.v1";
export const CODYNC_BATCH_RECOVERY_WRITING_MESSAGE = "写入还没有返回。先核对已落库回执，不会重新提交。";
export const CODYNC_BATCH_RECOVERY_FOUND_MESSAGE = "响应没有回到页面。这一条对上了已落库回执，没有重新提交。";
export const CODYNC_BATCH_RECOVERY_CHECKED_MESSAGE = "核对后已找到对应片段。没有重新提交。";
export const CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE =
  "核对过了，还没有这一条的落库回执。要重试请点「重试这一条」。已经写入的任务仍会返回已有回执。";
export const CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE = "暂时读不到已落库回执。进度还留在本机，没有重新提交。";

const RECOVERY_LIMIT = 20;
const NAME_LIMIT = 200;
const TEXT_LIMIT = 300;

export type CodyncBatchRecoveryPhase = "writing" | "settled";
export type CodyncBatchRecoveryProgress = "writing" | "settled" | "absent";

export interface CodyncBatchRecoveryItem {
  botId: string;
  taskId: string;
  name: string;
  progress: CodyncBatchRecoveryProgress;
  outcome: CodyncBatchOutcome | null;
  submissionId: string;
  retryable: boolean;
  reconcile: boolean;
  permissionRevoked: boolean;
  duplicate: boolean;
  message: string;
  error: string;
  checkHint: string;
  receiptStatus: ReceiptStatus | null;
  statusLabel: string;
}

export interface CodyncBatchRecoveryRecord {
  id: string;
  mode: "live" | "sample";
  groupId: string;
  phase: CodyncBatchRecoveryPhase;
  startedAt: string;
  updatedAt: string;
  items: CodyncBatchRecoveryItem[];
}

export interface CodyncBatchRecoveryDocument {
  version: 1;
  lastGroupByMode: { live: string; sample: string };
  batches: CodyncBatchRecoveryRecord[];
}

export interface CodyncBatchRecoveryStore {
  read(): string | null;
  write(serialized: string): void;
}

/** 已落库回执里恢复画面用得到的字段。正文和密钥不在这里。 */
export interface CodyncBatchStoredReceipt {
  submissionId: string;
  groupId: string;
  mode: "live" | "sample";
  status: ReceiptStatus;
  statusLabel: string;
}

export interface CodyncBatchRecoveryEvidence {
  imports: readonly CodyncImportRecord[];
  receipts: readonly CodyncBatchStoredReceipt[];
}

export interface CodyncBatchRecoveryOutcome {
  botId: string;
  taskId: string;
  name: string;
  outcome: CodyncBatchOutcome;
  retryable: boolean;
  reconcile: boolean;
  permissionRevoked: boolean;
  duplicate: boolean;
  message: string;
  error: string;
  checkHint: string;
  submissionId: string;
  receiptStatus: ReceiptStatus | null;
  statusLabel: string;
}

export interface CodyncBatchReceiptCheck {
  submissionId: string;
  status: ReceiptStatus;
  statusLabel: string;
  groupId: string;
  mode: "live" | "sample";
}

export interface CodyncBatchRecoveryIo {
  readEvidence(): Promise<CodyncBatchRecoveryEvidence>;
  checkSubmission(submissionId: string): Promise<CodyncBatchReceiptCheck>;
}

export function emptyCodyncBatchRecoveryDocument(): CodyncBatchRecoveryDocument {
  return { version: 1, lastGroupByMode: { live: "", sample: "" }, batches: [] };
}

export function beginCodyncBatchRecovery(input: {
  mode: "live" | "sample";
  groupId: string;
  items: readonly { botId: string; taskId: string; name: string }[];
  now: Date;
  id?: string;
}): CodyncBatchRecoveryRecord {
  const mode = assertMode(input.mode);
  const groupId = normalizeGroupId(input.groupId);
  if (!Array.isArray(input.items) || input.items.length === 0) throw new SettingsError("先选择至少一条已完成任务");
  if (input.items.length > CODYNC_BATCH_LIMIT) throw new SettingsError("一次最多导入 10 条已完成任务");
  const seen = new Set<string>();
  const items = input.items.map((item) => {
    const botId = requiredId(item.botId, "任务标识不完整");
    const taskId = requiredId(item.taskId, "任务标识不完整");
    const key = `${botId}\n${taskId}`;
    if (seen.has(key)) throw new SettingsError("同一条任务在这一批里出现了两次");
    seen.add(key);
    const name = clip(redact(item.name), NAME_LIMIT);
    if (!name.trim()) throw new SettingsError("名称不能是空的");
    return writingItem(botId, taskId, name);
  });
  const stamp = input.now.toISOString();
  return {
    id: cleanId(input.id, stamp),
    mode,
    groupId,
    phase: "writing",
    startedAt: stamp,
    updatedAt: stamp,
    items,
  };
}

/** 响应已经回到页面。只收进行中的那些行，别的范围不动。 */
export function settleCodyncBatchRecovery(
  record: CodyncBatchRecoveryRecord,
  rows: readonly CodyncBatchRecoveryOutcome[],
  now: Date,
): CodyncBatchRecoveryRecord {
  const byKey = new Map(rows.map((row) => [`${row.botId}\n${row.taskId}`, row]));
  const items = record.items.map((item) => {
    const row = byKey.get(`${item.botId}\n${item.taskId}`);
    if (!row || item.progress !== "writing") return item;
    return settledItem(item, row);
  });
  return withItems(record, items, now);
}

/** 用户点了重试之后、响应回来之前。这一条回到「还没有返回」。 */
export function markCodyncBatchItemWriting(
  record: CodyncBatchRecoveryRecord,
  botId: string,
  taskId: string,
  now: Date,
): CodyncBatchRecoveryRecord {
  const items = record.items.map((item) =>
    item.botId === botId && item.taskId === taskId ? writingItem(item.botId, item.taskId, item.name) : item,
  );
  return withItems(record, items, now);
}

/**
 * 重试的响应明确失败，而且核对时还没有落库回执。
 * 已经对上回执的条目保持原样，避免把已写入记成失败。
 */
export function failCodyncBatchRecoveryItem(
  record: CodyncBatchRecoveryRecord,
  item: { botId: string; taskId: string; name: string },
  error: string,
  permissionRevoked: boolean,
  now: Date,
): CodyncBatchRecoveryRecord {
  const current = record.items.find((row) => row.botId === item.botId && row.taskId === item.taskId);
  if (!current || current.progress !== "writing") return record;
  return settleCodyncBatchRecovery(
    record,
    [
      {
        botId: item.botId,
        taskId: item.taskId,
        name: item.name,
        outcome: "failed",
        retryable: true,
        reconcile: false,
        permissionRevoked,
        duplicate: false,
        message: "",
        error,
        checkHint: "",
        submissionId: "",
        receiptStatus: null,
        statusLabel: "",
      },
    ],
    now,
  );
}

/**
 * 响应丢失或刷新发生在写入途中时，先按现有导入去重键查找落库回执。
 * 回执必须落在同一连接模式和同一分组，否则当作这个范围里还没有。
 */
export function restoreCodyncBatchRecovery(
  record: CodyncBatchRecoveryRecord,
  evidence: CodyncBatchRecoveryEvidence,
  now: Date,
): CodyncBatchRecoveryRecord {
  let changed = false;
  const items = record.items.map((item) => {
    if (item.progress !== "writing" && item.progress !== "absent") return item;
    const found = findCodyncImport(evidence.imports, item.botId, item.taskId, record.groupId);
    if (!found) return item;
    const submissionId = cleanSubmissionId(found.submissionId);
    if (!submissionId) return item;
    const receipt = receiptInBatchScope(record, evidence.receipts, submissionId);
    if (!receipt) return item;
    const next = foundItem(item, submissionId, receipt);
    if (sameItem(item, next)) return item;
    changed = true;
    return next;
  });
  if (!changed) return record;
  return withItems(record, items, now);
}

/** 还有没有返回、或尚未确认的条目。核对按钮只针对这些。 */
export function codyncBatchNeedsCheck(record: CodyncBatchRecoveryRecord): boolean {
  return record.items.some(
    (item) => item.progress === "writing" || item.progress === "absent" || item.outcome === "unconfirmed" || item.reconcile,
  );
}

export function codyncBatchNeedsReceiptRead(record: CodyncBatchRecoveryRecord): boolean {
  return record.items.some((item) => item.progress === "writing");
}

export function codyncBatchCheckIds(record: CodyncBatchRecoveryRecord): string[] {
  const ids: string[] = [];
  for (const item of record.items) {
    if (!item.submissionId) continue;
    if (item.outcome === "unconfirmed" || item.reconcile) ids.push(item.submissionId);
  }
  return [...new Set(ids)];
}

/**
 * 用户点「核对未确认项」之后。先再读一遍落库回执，再对有提交标识的未确认项做只读核对。
 * 仍然没有回执的进行中条目，才标成可以主动重试。
 */
export function confirmCodyncBatchRecovery(
  record: CodyncBatchRecoveryRecord,
  evidence: CodyncBatchRecoveryEvidence,
  checks: readonly CodyncBatchReceiptCheck[],
  now: Date,
): CodyncBatchRecoveryRecord {
  const restored = restoreCodyncBatchRecovery(record, evidence, now);
  const byId = new Map<string, CodyncBatchReceiptCheck>();
  for (const check of checks) {
    const submissionId = cleanSubmissionId(check.submissionId);
    if (submissionId) byId.set(submissionId, check);
  }
  const checked = restored.items.map((item) => applyReceiptCheck(restored, item, byId.get(item.submissionId)));
  const finished = checked.map((item) => (item.progress === "writing" ? absentItem(item) : item));
  return withItems(restored, finished, now);
}

/** 单条「查一下是否已提交」。只改对上的那一条，不会把还在写入的其它条标成可重试。 */
export function noteCodyncBatchReceiptCheck(
  record: CodyncBatchRecoveryRecord,
  check: CodyncBatchReceiptCheck,
  now: Date,
): CodyncBatchRecoveryRecord {
  const items = record.items.map((item) => applyReceiptCheck(record, item, item.submissionId ? check : undefined));
  return withItems(record, items, now);
}

export async function readCodyncBatchRecoveryReceipts(
  record: CodyncBatchRecoveryRecord,
  io: Pick<CodyncBatchRecoveryIo, "readEvidence">,
  now: Date,
): Promise<{ record: CodyncBatchRecoveryRecord; error: string }> {
  try {
    const evidence = await io.readEvidence();
    return { record: restoreCodyncBatchRecovery(record, evidence, now), error: "" };
  } catch {
    return { record, error: CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE };
  }
}

export async function checkCodyncBatchRecovery(
  record: CodyncBatchRecoveryRecord,
  io: CodyncBatchRecoveryIo,
  now: Date,
): Promise<{ record: CodyncBatchRecoveryRecord; error: string }> {
  let evidence: CodyncBatchRecoveryEvidence;
  try {
    evidence = await io.readEvidence();
  } catch {
    return { record, error: CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE };
  }
  const restored = restoreCodyncBatchRecovery(record, evidence, now);
  const checks: CodyncBatchReceiptCheck[] = [];
  let error = "";
  for (const submissionId of codyncBatchCheckIds(restored)) {
    try {
      checks.push(await io.checkSubmission(submissionId));
    } catch (caught) {
      const message = caught instanceof Error ? caught.message.trim() : "";
      error = message || CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE;
    }
  }
  return { record: confirmCodyncBatchRecovery(record, evidence, checks, now), error };
}

export function loadCodyncBatchRecovery(store: CodyncBatchRecoveryStore): CodyncBatchRecoveryDocument {
  const raw = store.read();
  if (!raw || !raw.trim()) return emptyCodyncBatchRecoveryDocument();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SettingsError("批量进度无法读取");
  }
  return parseDocument(parsed);
}

export function rememberCodyncBatchRecovery(store: CodyncBatchRecoveryStore, record: CodyncBatchRecoveryRecord): void {
  let doc: CodyncBatchRecoveryDocument;
  try {
    doc = loadCodyncBatchRecovery(store);
  } catch {
    doc = emptyCodyncBatchRecoveryDocument();
  }
  store.write(serializeCodyncBatchRecovery(putCodyncBatchRecovery(doc, record)));
}

export function recallCodyncBatchRecovery(
  store: CodyncBatchRecoveryStore,
  mode: "live" | "sample",
  groupId: string,
): CodyncBatchRecoveryRecord | null {
  const doc = loadCodyncBatchRecovery(store);
  try {
    return selectCodyncBatchRecovery(doc, mode, groupId);
  } catch {
    return null;
  }
}

export function selectCodyncBatchRecovery(
  doc: CodyncBatchRecoveryDocument,
  mode: "live" | "sample",
  groupId: string,
): CodyncBatchRecoveryRecord | null {
  const key = scopeKey(assertMode(mode), normalizeGroupId(groupId));
  return doc.batches.find((batch) => scopeKey(batch.mode, batch.groupId) === key) ?? null;
}

export function lastCodyncBatchGroup(doc: CodyncBatchRecoveryDocument, mode: "live" | "sample"): string {
  return doc.lastGroupByMode[assertMode(mode)] || "";
}

export function putCodyncBatchRecovery(
  doc: CodyncBatchRecoveryDocument,
  record: CodyncBatchRecoveryRecord,
): CodyncBatchRecoveryDocument {
  const clean = parseRecord(recordToJson(record));
  const key = scopeKey(clean.mode, clean.groupId);
  const batches = [clean, ...doc.batches.filter((batch) => scopeKey(batch.mode, batch.groupId) !== key)];
  batches.sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0));
  return {
    version: 1,
    lastGroupByMode: { ...doc.lastGroupByMode, [clean.mode]: clean.groupId },
    batches: batches.slice(0, RECOVERY_LIMIT),
  };
}

export function serializeCodyncBatchRecovery(doc: CodyncBatchRecoveryDocument): string {
  return JSON.stringify(documentToJson(doc));
}

function writingItem(botId: string, taskId: string, name: string): CodyncBatchRecoveryItem {
  return {
    botId,
    taskId,
    name,
    progress: "writing",
    outcome: null,
    submissionId: "",
    retryable: false,
    reconcile: false,
    permissionRevoked: false,
    duplicate: false,
    message: CODYNC_BATCH_RECOVERY_WRITING_MESSAGE,
    error: "",
    checkHint: "",
    receiptStatus: null,
    statusLabel: "",
  };
}

function settledItem(item: CodyncBatchRecoveryItem, row: CodyncBatchRecoveryOutcome): CodyncBatchRecoveryItem {
  const submissionId = cleanSubmissionId(row.submissionId);
  const outcome = row.outcome;
  const unconfirmed = outcome === "unconfirmed";
  return {
    botId: item.botId,
    taskId: item.taskId,
    name: clip(redact(row.name || item.name), NAME_LIMIT) || item.name,
    progress: "settled",
    outcome,
    submissionId,
    retryable: outcome === "failed",
    reconcile: unconfirmed && Boolean(submissionId),
    permissionRevoked: outcome === "failed" && row.permissionRevoked,
    duplicate: outcome === "duplicate",
    message: clip(redact(row.message), TEXT_LIMIT),
    error: clip(redact(row.error), TEXT_LIMIT),
    checkHint: unconfirmed ? clip(redact(row.checkHint || CHECK_SUBMISSION_LABEL), 80) : "",
    receiptStatus: unconfirmed ? row.receiptStatus ?? "unconfirmed" : row.receiptStatus,
    statusLabel: clip(redact(row.statusLabel), 80),
  };
}

function foundItem(
  item: CodyncBatchRecoveryItem,
  submissionId: string,
  receipt: CodyncBatchStoredReceipt,
): CodyncBatchRecoveryItem {
  const unconfirmed = receipt.status === "unconfirmed";
  return {
    ...item,
    progress: "settled",
    outcome: unconfirmed ? "unconfirmed" : "imported",
    submissionId,
    retryable: false,
    reconcile: unconfirmed,
    permissionRevoked: false,
    duplicate: false,
    message: CODYNC_BATCH_RECOVERY_FOUND_MESSAGE,
    error: "",
    checkHint: unconfirmed ? CHECK_SUBMISSION_LABEL : "",
    receiptStatus: receipt.status,
    statusLabel: clip(redact(receipt.statusLabel || RECEIPT_STATUS_LABEL[receipt.status]), 80),
  };
}

function absentItem(item: CodyncBatchRecoveryItem): CodyncBatchRecoveryItem {
  return {
    ...item,
    progress: "absent",
    outcome: "failed",
    submissionId: "",
    retryable: true,
    reconcile: false,
    permissionRevoked: false,
    duplicate: false,
    message: "",
    error: CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE,
    checkHint: "",
    receiptStatus: null,
    statusLabel: "",
  };
}

function applyReceiptCheck(
  record: CodyncBatchRecoveryRecord,
  item: CodyncBatchRecoveryItem,
  check: CodyncBatchReceiptCheck | undefined,
): CodyncBatchRecoveryItem {
  if (!check || !item.submissionId) return item;
  if (cleanSubmissionId(check.submissionId) !== item.submissionId) return item;
  if (check.mode !== record.mode) return item;
  let groupId = "";
  try {
    groupId = normalizeGroupId(check.groupId);
  } catch {
    return item;
  }
  if (groupId !== record.groupId) return item;
  if (item.outcome === "imported" || item.outcome === "duplicate" || item.outcome === "failed") return item;
  const unconfirmed = check.status === "unconfirmed";
  return {
    ...item,
    progress: "settled",
    outcome: unconfirmed ? "unconfirmed" : "imported",
    retryable: false,
    reconcile: unconfirmed,
    permissionRevoked: false,
    duplicate: false,
    message: unconfirmed ? item.message || CODYNC_BATCH_RECOVERY_FOUND_MESSAGE : CODYNC_BATCH_RECOVERY_CHECKED_MESSAGE,
    error: "",
    checkHint: unconfirmed ? CHECK_SUBMISSION_LABEL : "",
    receiptStatus: check.status,
    statusLabel: clip(redact(check.statusLabel || RECEIPT_STATUS_LABEL[check.status]), 80),
  };
}

function receiptInBatchScope(
  record: CodyncBatchRecoveryRecord,
  receipts: readonly CodyncBatchStoredReceipt[],
  submissionId: string,
): CodyncBatchStoredReceipt | null {
  const found = receipts.find((receipt) => cleanSubmissionId(receipt.submissionId) === submissionId);
  if (!found || found.mode !== record.mode) return null;
  try {
    if (normalizeGroupId(found.groupId) !== record.groupId) return null;
  } catch {
    return null;
  }
  if (found.status !== "queued" && found.status !== "matched" && found.status !== "unconfirmed") return null;
  return found;
}

function withItems(
  record: CodyncBatchRecoveryRecord,
  items: CodyncBatchRecoveryItem[],
  now: Date,
): CodyncBatchRecoveryRecord {
  if (items.length === record.items.length && items.every((item, index) => sameItem(item, record.items[index]!))) {
    return record;
  }
  const phase: CodyncBatchRecoveryPhase = items.some((item) => item.progress === "writing") ? "writing" : "settled";
  return { ...record, phase, items, updatedAt: now.toISOString() };
}

function sameItem(left: CodyncBatchRecoveryItem | undefined, right: CodyncBatchRecoveryItem | undefined): boolean {
  if (!left || !right) return false;
  return JSON.stringify(itemToJson(left)) === JSON.stringify(itemToJson(right));
}

function documentToJson(doc: CodyncBatchRecoveryDocument): CodyncBatchRecoveryDocument {
  return {
    version: 1,
    lastGroupByMode: {
      live: doc.lastGroupByMode.live,
      sample: doc.lastGroupByMode.sample,
    },
    batches: doc.batches.map((batch) => parseRecord(recordToJson(batch))),
  };
}

function recordToJson(record: CodyncBatchRecoveryRecord): unknown {
  return {
    id: record.id,
    mode: record.mode,
    groupId: record.groupId,
    phase: record.phase,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    items: record.items.map(itemToJson),
  };
}

function itemToJson(item: CodyncBatchRecoveryItem): unknown {
  return {
    botId: item.botId,
    taskId: item.taskId,
    name: item.name,
    progress: item.progress,
    outcome: item.outcome,
    submissionId: item.submissionId,
    retryable: item.retryable,
    reconcile: item.reconcile,
    permissionRevoked: item.permissionRevoked,
    duplicate: item.duplicate,
    message: item.message,
    error: item.error,
    checkHint: item.checkHint,
    receiptStatus: item.receiptStatus,
    statusLabel: item.statusLabel,
  };
}

function parseDocument(value: unknown): CodyncBatchRecoveryDocument {
  const record = asRecord(value);
  if (record.version !== 1) throw new SettingsError("批量进度无法读取");
  const last = asRecord(record.lastGroupByMode);
  const batches = Array.isArray(record.batches) ? record.batches.map(parseRecord) : [];
  return {
    version: 1,
    lastGroupByMode: {
      live: optionalGroup(last.live),
      sample: optionalGroup(last.sample),
    },
    batches: batches.slice(0, RECOVERY_LIMIT),
  };
}

function parseRecord(value: unknown): CodyncBatchRecoveryRecord {
  const record = asRecord(value);
  const mode = assertMode(record.mode);
  const groupId = normalizeGroupId(text(record.groupId));
  const items = Array.isArray(record.items) ? record.items.map(parseItem) : [];
  if (items.length === 0 || items.length > CODYNC_BATCH_LIMIT) throw new SettingsError("批量进度无法读取");
  const phase: CodyncBatchRecoveryPhase = items.some((item) => item.progress === "writing") ? "writing" : "settled";
  return {
    id: cleanId(text(record.id), text(record.startedAt) || "batch"),
    mode,
    groupId,
    phase,
    startedAt: text(record.startedAt),
    updatedAt: text(record.updatedAt),
    items,
  };
}

function parseItem(value: unknown): CodyncBatchRecoveryItem {
  const record = asRecord(value);
  const botId = requiredId(text(record.botId), "批量进度无法读取");
  const taskId = requiredId(text(record.taskId), "批量进度无法读取");
  const name = clip(redact(text(record.name)), NAME_LIMIT) || taskId;
  const progress = record.progress;
  if (progress !== "writing" && progress !== "settled" && progress !== "absent") {
    throw new SettingsError("批量进度无法读取");
  }
  const outcome = parseOutcome(record.outcome);
  const submissionId = cleanSubmissionId(text(record.submissionId));
  const receiptStatus = parseReceiptStatus(record.receiptStatus);
  return {
    botId,
    taskId,
    name,
    progress,
    outcome: progress === "absent" ? "failed" : outcome,
    submissionId: progress === "absent" ? "" : submissionId,
    retryable: progress === "writing" ? false : progress === "absent" || outcome === "failed",
    reconcile: outcome === "unconfirmed" && Boolean(submissionId),
    permissionRevoked: outcome === "failed" && record.permissionRevoked === true,
    duplicate: outcome === "duplicate",
    message: clip(redact(text(record.message)), TEXT_LIMIT),
    error: progress === "absent" ? CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE : clip(redact(text(record.error)), TEXT_LIMIT),
    checkHint: outcome === "unconfirmed" ? clip(redact(text(record.checkHint) || CHECK_SUBMISSION_LABEL), 80) : "",
    receiptStatus: progress === "absent" ? null : receiptStatus,
    statusLabel: progress === "absent" ? "" : clip(redact(text(record.statusLabel)), 80),
  };
}

function parseOutcome(value: unknown): CodyncBatchOutcome | null {
  if (value == null || value === "") return null;
  if (value === "imported" || value === "duplicate" || value === "unconfirmed" || value === "failed") return value;
  throw new SettingsError("批量进度无法读取");
}

function parseReceiptStatus(value: unknown): ReceiptStatus | null {
  if (value == null || value === "") return null;
  if (value === "queued" || value === "matched" || value === "unconfirmed") return value;
  throw new SettingsError("批量进度无法读取");
}

function optionalGroup(value: unknown): string {
  const raw = text(value).trim();
  if (!raw) return "";
  return normalizeGroupId(raw);
}

function scopeKey(mode: "live" | "sample", groupId: string): string {
  return `${mode}\n${groupId}`;
}

function assertMode(value: unknown): "live" | "sample" {
  if (value !== "live" && value !== "sample") throw new SettingsError("模式只能是 live 或 sample");
  return value;
}

function cleanSubmissionId(value: string): string {
  const id = value.trim().toLowerCase();
  return isSubmissionId(id) ? id : "";
}

function cleanId(value: string | undefined, fallback: string): string {
  const raw = (value || fallback).trim().slice(0, 80);
  const cleaned = raw.replace(/[^A-Za-z0-9_.:-]/g, "");
  return cleaned || "batch";
}

function requiredId(value: string, message: string): string {
  const id = value.trim();
  if (!id || id.length > 200) throw new SettingsError(message);
  return id;
}

function clip(value: string, limit: number): string {
  return value.trim().slice(0, limit);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
