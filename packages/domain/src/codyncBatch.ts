import { normalizeGroupId } from "./args.js";
import type { WorkerCapabilities } from "./dispatch.js";
import { SettingsError } from "./errors.js";
import { redact } from "./redact.js";

/**
 * 批量结论导入只编排「选哪些、写到哪一组、每一行算什么结果」。
 * 真正写入仍走单条导入，这里不调用 add_memory。
 */

export const CODYNC_BATCH_LIMIT = 10;

export const CODYNC_BOT_REVOKED_MESSAGE = "这个 Bot 的授权已撤销。在 Codync 的 MCP access 里重新授权后再试。";

export type CodyncBatchOutcome = "imported" | "duplicate" | "unconfirmed" | "failed";

export const CODYNC_BATCH_OUTCOME_LABEL: Record<CodyncBatchOutcome, string> = {
  imported: "已写入",
  duplicate: "已有回执",
  unconfirmed: "尚未确认",
  failed: "写入失败",
};

export interface CodyncBatchDraft {
  botId: string;
  taskId: string;
  name: string;
  body: string;
}

export interface CodyncBatchSelection {
  groupId: string;
  items: CodyncBatchDraft[];
}

export interface CodyncImportClassification {
  outcome: CodyncBatchOutcome;
  /** 只有明确没写入的失败可以再提交。超时和已有回执都不可以。 */
  retryable: boolean;
  /** 超时留下的提交标识用现有只读核对，不自动重试。 */
  reconcile: boolean;
  permissionRevoked: boolean;
}

export function codyncBotPermissionDenied(message: string): boolean {
  return /forbidden|access denied|not allowed|permission denied|insufficient|授权已撤销|不在当前授权|权限不足|不允许/.test(
    message.toLowerCase(),
  );
}

/** 读取结论只要 Bot 仍在授权列表里，且级别不是 deny。样例传输不走这里。 */
export function assertCodyncBotAuthorized(capabilities: WorkerCapabilities, botId: string): void {
  const id = botId.trim();
  const bot = capabilities.bots.find((item) => item.botId === id);
  if (!bot || bot.level === "deny") throw new SettingsError(CODYNC_BOT_REVOKED_MESSAGE);
}

export function toggleCodyncBatchKey(
  selected: readonly string[],
  key: string,
  on: boolean,
): { selected: string[]; limited: boolean } {
  const current = selected.filter((item, index) => item.trim() && selected.indexOf(item) === index);
  if (!on) return { selected: current.filter((item) => item !== key), limited: false };
  if (!key.trim()) return { selected: current, limited: false };
  if (current.includes(key)) return { selected: current, limited: false };
  if (current.length >= CODYNC_BATCH_LIMIT) return { selected: current, limited: true };
  return { selected: [...current, key], limited: false };
}

/**
 * 分组必须由调用方显式确认。空分组不会改用设置里的默认分组。
 * 超过 10 条、重复任务、空名称或空正文都在写入前拒绝。
 */
export function prepareCodyncBatch(input: {
  groupId: unknown;
  confirmed: unknown;
  items: unknown;
}): CodyncBatchSelection {
  if (input.confirmed !== true) throw new SettingsError("先确认要写入的 Graphiti 分组");
  const rawGroup = typeof input.groupId === "string" ? input.groupId.trim() : "";
  if (!rawGroup) throw new SettingsError("分组不能是空的");
  const groupId = normalizeGroupId(rawGroup);
  if (!Array.isArray(input.items) || input.items.length === 0) throw new SettingsError("先选择至少一条已完成任务");
  if (input.items.length > CODYNC_BATCH_LIMIT) throw new SettingsError("一次最多导入 10 条已完成任务");
  const seen = new Set<string>();
  const items = input.items.map((value) => {
    const draft = parseDraft(value);
    const key = `${draft.botId}\n${draft.taskId}`;
    if (seen.has(key)) throw new SettingsError("同一条任务在这一批里出现了两次");
    seen.add(key);
    return draft;
  });
  return { groupId, items };
}

export function classifyCodyncImportResult(input: {
  status: number;
  duplicate?: boolean;
  unconfirmed?: boolean;
  error?: string;
}): CodyncImportClassification {
  const error = input.error ?? "";
  const permissionRevoked = input.status === 403 || codyncBotPermissionDenied(error);
  if (input.status === 504 || input.unconfirmed === true) {
    return { outcome: "unconfirmed", retryable: false, reconcile: true, permissionRevoked: false };
  }
  if (input.status === 200 && input.duplicate === true) {
    return { outcome: "duplicate", retryable: false, reconcile: false, permissionRevoked: false };
  }
  if (input.status === 200) {
    return { outcome: "imported", retryable: false, reconcile: false, permissionRevoked: false };
  }
  return { outcome: "failed", retryable: true, permissionRevoked, reconcile: false };
}

export function summarizeCodyncBatch(rows: readonly { outcome: CodyncBatchOutcome }[]): { partial: boolean; text: string } {
  const counts: Record<CodyncBatchOutcome, number> = { imported: 0, duplicate: 0, unconfirmed: 0, failed: 0 };
  for (const row of rows) counts[row.outcome] += 1;
  const partial = counts.imported + counts.duplicate > 0 && counts.failed + counts.unconfirmed > 0;
  const parts = [
    counts.imported ? `${counts.imported} 条已写入` : "",
    counts.duplicate ? `${counts.duplicate} 条已有回执` : "",
    counts.unconfirmed ? `${counts.unconfirmed} 条尚未确认` : "",
    counts.failed ? `${counts.failed} 条失败` : "",
  ].filter(Boolean);
  const text = parts.length > 0 ? `共 ${rows.length} 条：${parts.join("，")}` : "没有写入";
  return { partial, text };
}

function parseDraft(value: unknown): CodyncBatchDraft {
  const record = asRecord(value);
  const botId = text(record.botId).trim();
  const taskId = text(record.taskId).trim();
  if (!botId || !taskId) throw new SettingsError("任务标识不完整");
  const name = redact(text(record.name)).trim();
  const body = redact(text(record.body));
  if (!name) throw new SettingsError("名称不能是空的");
  if (!body.trim()) throw new SettingsError("正文不能是空的");
  return { botId, taskId, name: name.slice(0, 200), body };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
