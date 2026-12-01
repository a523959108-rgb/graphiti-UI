import { SettingsError } from "./errors.js";
import { normalizeGroupId } from "./args.js";
import { isSubmissionId, textCarriesSubmission } from "./receipt.js";
import { redact } from "./redact.js";

/**
 * Codync 任务结论导入的纯函数。
 * 原始工具结果以 Codync 2.55 本机 MCP 为准：`thread_list` 与 `thread_read`（view 默认 summary）。
 * 这里不发起网络请求。未声明字段在解析时丢掉。
 */

export const CODYNC_SOURCE_PREFIX = "Codync";
export const CODYNC_UNNAMED_BOT = "无 Bot";

export type CodyncTaskStatus = "done";

export interface CodyncTaskSummary {
  botId: string;
  botName: string;
  taskId: string;
  title: string;
  status: CodyncTaskStatus;
  /** 任务结束时间，ISO-8601 UTC。界面显示为北京时间。无法解析时为 null。 */
  completedAt: string | null;
  resultExcerpt: string;
}

export interface CodyncThreadPage {
  tasks: CodyncTaskSummary[];
  next: string | null;
}

export interface CodyncTaskDetail extends CodyncTaskSummary {
  result: string;
  lastReply: string;
  startedAt: string | null;
}

export interface CodyncMemoryDraft {
  name: string;
  body: string;
  source: "text";
  /** 尚未盖上 `submission:<uuid>`。写入时仍交给现有 `stampSourceDescription`。 */
  sourceDescription: string;
  groupId: string;
  /** 有完成时间时传给现有 `referenceTime`；没有则为空串，表示不传。 */
  referenceTime: string;
}

export interface CodyncImportRecord {
  botId: string;
  taskId: string;
  botName: string;
  completedAt: string;
  groupId: string;
  submissionId: string;
  title: string;
}

const EXCERPT_LIMIT = 120;

export const CODYNC_SAMPLE_PAPER_COMPLETED_AT = "2026-11-30T16:40:00.000Z";
export const CODYNC_SAMPLE_INK_COMPLETED_AT = "2026-11-30T18:05:00.000Z";

/** 纸样任务结束时刻的毫秒时间戳，等于上面的 ISO。 */
export const CODYNC_SAMPLE_PAPER_COMPLETED_MS = 1796056800000;
export const CODYNC_SAMPLE_PAPER_STARTED_MS = 1796054400000;
export const CODYNC_SAMPLE_INK_COMPLETED_MS = 1796061900000;

const PAPER_RESULT = "纸样柜按季节分三层。冬季样衣在最上层，标签写着「冬」。";
const INK_RESULT = "墨线对照只保留虚构色号。冬青是 #1E6B43，暖纸是 #EBE4D8。";

/**
 * 本机 `thread_list` 的共用原始结果。
 * 含一条进行中的任务，解析后必须丢掉。另有一条带未声明字段，解析后不得留下。
 */
export const CODYNC_SAMPLE_THREAD_LIST = {
  threads: [
    {
      botId: "bot-paper",
      bot: "纸样助手",
      taskId: "task-paper-001",
      title: "整理纸样柜的结论",
      status: "done",
      activity: "已写完",
      startedAt: CODYNC_SAMPLE_PAPER_STARTED_MS,
      endedAt: CODYNC_SAMPLE_PAPER_COMPLETED_MS,
      result: PAPER_RESULT,
      token: "cdy_mcp_sample_must_drop",
    },
    {
      botId: "bot-ink",
      bot: "墨线助手",
      taskId: "task-ink-002",
      title: "墨线对照的结论",
      status: "done",
      activity: "",
      startedAt: 1796058000000,
      endedAt: CODYNC_SAMPLE_INK_COMPLETED_MS,
      result: INK_RESULT,
    },
    {
      botId: "bot-paper",
      bot: "纸样助手",
      taskId: "task-paper-live",
      title: "还在整理的纸样",
      status: "working",
      activity: "正在写",
      startedAt: CODYNC_SAMPLE_PAPER_STARTED_MS,
      endedAt: null,
      result: "还没写完，不能导入。",
    },
  ],
  next: null,
} as const;

export const CODYNC_SAMPLE_THREAD_READ: Record<string, { thread: Record<string, unknown>; lastReply: string }> = {
  "bot-paper/task-paper-001": {
    thread: {
      title: "整理纸样柜的结论",
      status: "done",
      startedAt: CODYNC_SAMPLE_PAPER_STARTED_MS,
      endedAt: CODYNC_SAMPLE_PAPER_COMPLETED_MS,
      result: PAPER_RESULT,
      startedBy: null,
      needsYou: [],
      apiKey: "sk-sample-must-drop",
    },
    lastReply: "纸样柜按季节分三层。冬季样衣在最上层，标签写着「冬」。这是线程里的最后一句。",
  },
  "bot-ink/task-ink-002": {
    thread: {
      title: "墨线对照的结论",
      status: "done",
      startedAt: 1796058000000,
      endedAt: CODYNC_SAMPLE_INK_COMPLETED_MS,
      result: INK_RESULT,
      startedBy: null,
      needsYou: [],
    },
    lastReply: INK_RESULT,
  },
};

export const CODYNC_SAMPLE_TASKS: readonly CodyncTaskSummary[] = [
  {
    botId: "bot-paper",
    botName: "纸样助手",
    taskId: "task-paper-001",
    title: "整理纸样柜的结论",
    status: "done",
    completedAt: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    resultExcerpt: PAPER_RESULT,
  },
  {
    botId: "bot-ink",
    botName: "墨线助手",
    taskId: "task-ink-002",
    title: "墨线对照的结论",
    status: "done",
    completedAt: CODYNC_SAMPLE_INK_COMPLETED_AT,
    resultExcerpt: INK_RESULT,
  },
];

export function codyncReadKey(botId: string, taskId: string): string {
  return `${botId}/${taskId}`;
}

export function codyncImportKey(botId: string, taskId: string, groupId: string): string {
  return `${text(botId)}\n${text(taskId)}\n${normalizeGroupId(groupId)}`;
}

export function codyncSourceDescription(botName: string): string {
  const name = text(botName) || CODYNC_UNNAMED_BOT;
  return `${CODYNC_SOURCE_PREFIX} ${name}`.slice(0, 240);
}

export function codyncConclusion(result: string, lastReply: string): string {
  const primary = result.trim();
  if (primary) return primary;
  return lastReply.trim();
}

export function codyncTimeToIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) > 1e12 ? value : Math.abs(value) > 1e9 ? value * 1000 : Number.NaN;
    if (!Number.isFinite(ms)) return null;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isNaN(parsed)) return null;
    return new Date(parsed).toISOString();
  }
  return null;
}

export function parseThreadList(payload: unknown): CodyncThreadPage {
  const record = asRecord(payload);
  const threads = Array.isArray(record.threads) ? record.threads : [];
  const tasks: CodyncTaskSummary[] = [];
  for (const row of threads) {
    const task = parseListRow(row);
    if (task) tasks.push(task);
  }
  const next = record.next;
  return { tasks, next: typeof next === "string" && next.trim() ? next : null };
}

export function parseThreadRead(
  payload: unknown,
  identity: { botId: string; taskId: string; botName: string },
): CodyncTaskDetail {
  const record = asRecord(payload);
  const thread = asRecord(record.thread);
  const status = text(thread.status);
  if (status !== "done") throw new SettingsError("只导入已完成的任务");
  const botId = text(identity.botId);
  const taskId = text(identity.taskId);
  if (!botId || !taskId) throw new SettingsError("任务标识不完整");
  const result = clean(thread.result);
  const lastReply = clean(record.lastReply);
  const title = clean(thread.title) || taskId;
  return {
    botId,
    botName: text(identity.botName) || CODYNC_UNNAMED_BOT,
    taskId,
    title,
    status: "done",
    completedAt: codyncTimeToIso(thread.endedAt),
    resultExcerpt: excerpt(codyncConclusion(result, lastReply)),
    result,
    lastReply,
    startedAt: codyncTimeToIso(thread.startedAt),
  };
}

export function buildCodyncDraft(detail: CodyncTaskDetail, groupId: string): CodyncMemoryDraft {
  return {
    name: detail.title.slice(0, 200),
    body: codyncConclusion(detail.result, detail.lastReply),
    source: "text",
    sourceDescription: codyncSourceDescription(detail.botName),
    groupId: normalizeGroupId(groupId),
    referenceTime: detail.completedAt ?? "",
  };
}

export function findCodyncImport(
  imports: readonly CodyncImportRecord[],
  botId: string,
  taskId: string,
  groupId: string,
): CodyncImportRecord | null {
  let key: string;
  try {
    key = codyncImportKey(botId, taskId, groupId);
  } catch {
    return null;
  }
  return imports.find((item) => codyncImportKey(item.botId, item.taskId, item.groupId) === key) ?? null;
}

export function parseCodyncImports(value: unknown): CodyncImportRecord[] {
  const record = asRecord(value);
  const list = Array.isArray(value) ? value : record.imports;
  if (!Array.isArray(list)) throw new SettingsError("Codync 导入记录格式不对");
  return list.map(parseImport);
}

export function codyncMarkForSource(
  sourceDescription: string,
  groupId: string,
  imports: readonly CodyncImportRecord[],
): CodyncImportRecord | null {
  const normalized = normalizeGroupId(groupId);
  const hits = imports.filter(
    (item) => item.groupId === normalized && textCarriesSubmission(sourceDescription, item.submissionId),
  );
  if (hits.length !== 1) return null;
  return hits[0] ?? null;
}

function parseListRow(value: unknown): CodyncTaskSummary | null {
  const row = asRecord(value);
  if (text(row.status) !== "done") return null;
  const botId = text(row.botId);
  const taskId = text(row.taskId);
  if (!botId || !taskId) return null;
  const result = clean(row.result);
  return {
    botId,
    botName: text(row.bot) || CODYNC_UNNAMED_BOT,
    taskId,
    title: clean(row.title) || taskId,
    status: "done",
    completedAt: codyncTimeToIso(row.endedAt),
    resultExcerpt: excerpt(result),
  };
}

function parseImport(value: unknown): CodyncImportRecord {
  const record = asRecord(value);
  const submissionId = text(record.submissionId).toLowerCase();
  if (!isSubmissionId(submissionId)) throw new SettingsError("Codync 导入记录里的提交标识不合法");
  const botId = text(record.botId);
  const taskId = text(record.taskId);
  if (!botId || !taskId) throw new SettingsError("Codync 导入记录里的任务标识不完整");
  return {
    botId,
    taskId,
    botName: clean(record.botName) || CODYNC_UNNAMED_BOT,
    completedAt: codyncTimeToIso(record.completedAt) ?? "",
    groupId: normalizeGroupId(text(record.groupId)),
    submissionId,
    title: clean(record.title),
  };
}

function excerpt(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_LIMIT ? `${flat.slice(0, EXCERPT_LIMIT)}…` : flat;
}

function clean(value: unknown): string {
  return redact(text(value));
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
