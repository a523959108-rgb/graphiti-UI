import type { Hono } from "hono";
import {
  CHECK_SUBMISSION_LABEL,
  CODYNC_BOT_REVOKED_MESSAGE,
  CODYNC_UNNAMED_BOT,
  McpCallError,
  SettingsError,
  ToolDeniedError,
  assertCodyncBotAuthorized,
  buildCodyncDraft,
  classifyCodyncImportResult,
  codyncBotPermissionDenied,
  codyncSourceDescription,
  codyncTaskForReceipt,
  findCodyncImport,
  isSubmissionId,
  normalizeGroupId,
  parseThreadList,
  parseThreadRead,
  parseWorkerCapabilities,
  prepareCodyncBatch,
  presentReceipt,
  redact,
  stripSensitive,
  summarizeCodyncBatch,
} from "@graphiti-ui/domain";
import type {
  CodyncBatchDraft,
  CodyncBatchOutcome,
  CodyncImportRecord,
  CodyncTaskDetail,
  CodyncTaskSummary,
} from "@graphiti-ui/domain";
import type { CodyncImportCaller } from "./codyncClient.js";
import { CodyncUnavailable } from "./codyncClient.js";
import type { MemoryReceiptDeps } from "./memoryReceipt.js";
import { submitMemory } from "./memoryReceipt.js";
import { loadCodyncReceiptLink } from "./codyncReceiptLink.js";
import type { CodyncStore } from "./codyncStore.js";

const DUPLICATE_MESSAGE = "这条结论已经导入过这一分组，返回已有回执。";
const MISSING_MESSAGE = "没有这条已完成的任务";
const PAGE_LIMIT = 50;

export interface CodyncRouteDeps extends MemoryReceiptDeps {
  codync: CodyncImportCaller;
  codyncImports: CodyncStore;
}

type ImportStatus = 200 | 400 | 403 | 404 | 500 | 502 | 503 | 504;

interface ImportExecution {
  status: ImportStatus;
  payload: Record<string, unknown>;
}

interface BatchRow {
  botId: string;
  taskId: string;
  name: string;
  outcome: CodyncBatchOutcome;
  retryable: boolean;
  reconcile: boolean;
  permissionRevoked: boolean;
  status: ImportStatus;
  duplicate: boolean;
  unconfirmed: boolean;
  message: string;
  error: string;
  checkHint: string;
  receipt: unknown;
  import: CodyncImportRecord | null;
}

export function mountCodyncRoutes(app: Hono, deps: CodyncRouteDeps): void {
  app.get("/api/codync/status", async (c) => {
    const transport = deps.codync.transport;
    let connected = true;
    let message = connectedMessage(transport);
    try {
      await deps.codync.probe();
    } catch {
      connected = false;
      message = "Codync 未连接";
    }
    return c.json(
      stripSensitive({
        connected,
        mode: deps.settings.current.mode,
        transport,
        message,
      }),
    );
  });

  app.get("/api/codync/tasks", async (c) => {
    const cursor = c.req.query("cursor");
    try {
      const page = parseThreadList(await deps.codync.listDone(cursor?.trim() ? cursor : undefined));
      return c.json({ tasks: page.tasks, next: page.next });
    } catch (error) {
      if (isUnavailable(error)) return unavailable(c);
      throw error;
    }
  });

  app.get("/api/codync/tasks/:botId/:taskId", async (c) => {
    const botId = c.req.param("botId").trim();
    const taskId = c.req.param("taskId").trim();
    if (!botId || !taskId) return missing(c);
    const loaded = await loadDetail(deps, botId, taskId);
    if (!loaded.ok) return loaded.status === 503 ? unavailable(c) : loaded.status === 403 ? revoked(c) : missing(c);
    const draft = buildCodyncDraft(loaded.detail, deps.settings.current.groupId);
    return c.json(
      stripSensitive({
        task: loaded.detail,
        draft,
        imports: importsFor(deps.codyncImports, botId, taskId).map(presentImport),
      }),
    );
  });

  app.post("/api/codync/imports", async (c) => {
    const result = await executeCodyncImport(deps, await readObject(c));
    return c.json(stripSensitive(result.payload), result.status);
  });

  app.post("/api/codync/imports/batch", async (c) => {
    const body = await readObject(c);
    let prepared;
    try {
      prepared = prepareCodyncBatch({
        groupId: body.groupId,
        confirmed: body.groupConfirmed,
        items: body.items,
      });
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : "批量导入无法开始");
      return c.json({ error: message }, 400);
    }
    const rows: BatchRow[] = [];
    for (const item of prepared.items) {
      const result = await executeCodyncImport(deps, {
        botId: item.botId,
        taskId: item.taskId,
        groupId: prepared.groupId,
        name: item.name,
        body: item.body,
        source: "text",
      });
      rows.push(presentBatchRow(item, result));
    }
    const summary = summarizeCodyncBatch(rows);
    return c.json(
      stripSensitive({
        groupId: prepared.groupId,
        partial: summary.partial,
        summary: summary.text,
        rows,
      }),
    );
  });

  app.get("/api/codync/imports", (c) => {
    return c.json(stripSensitive({ imports: deps.codyncImports.list().map(presentImport) }));
  });

  app.get("/api/codync/tasks/:botId/:taskId/receipt", async (c) => {
    const botId = c.req.param("botId").trim();
    const taskId = c.req.param("taskId").trim();
    const groupId = c.req.query("groupId") ?? "";
    if (!botId || !taskId) return missing(c);
    if (!groupId.trim()) throw new SettingsError("请指定分组");
    const link = await loadCodyncReceiptLink(deps, { botId, taskId, groupId });
    if (!link) return c.json({ error: "没有这一任务在这一分组的回执" }, 404);
    deps.logs.push("Codync 回执", true, `${link.botId}/${link.taskId} ${link.groupId} ${link.state}`);
    return c.json(stripSensitive(link));
  });

  app.get("/api/codync/receipts/:submissionId/task", (c) => {
    const submissionId = c.req.param("submissionId");
    const groupId = c.req.query("groupId") ?? "";
    if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
    if (!groupId.trim()) throw new SettingsError("请指定分组");
    const task = codyncTaskForReceipt(deps.codyncImports.list(), submissionId, groupId);
    return c.json(stripSensitive({ task: task ? presentImport(task) : null }));
  });
}

/**
 * 单条导入。批量只是按顺序调用它：去重、Bot 授权、提交标识和回执都留在这一处。
 * 样例传输不查授权列表，避免共用样例任务被派单授权名单挡住。
 */
async function executeCodyncImport(deps: CodyncRouteDeps, body: Record<string, unknown>): Promise<ImportExecution> {
  try {
    return await importOne(deps, body);
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : "请求失败");
    deps.logs.push("错误", false, message);
    return { status: failureStatus(error), payload: { error: message } };
  }
}

async function importOne(deps: CodyncRouteDeps, body: Record<string, unknown>): Promise<ImportExecution> {
  const botId = textField(body, "botId").trim();
  const taskId = textField(body, "taskId").trim();
  if (!botId || !taskId) return { status: 404, payload: { error: MISSING_MESSAGE } };
  const groupId = normalizeGroupId(textField(body, "groupId").trim() || deps.settings.current.groupId);
  const existing = findCodyncImport(deps.codyncImports.list(), botId, taskId, groupId);
  if (existing) {
    deps.logs.push("Codync", true, `${botId}/${taskId} 已导入过 ${groupId}`);
    return { status: 200, payload: duplicatePayload(deps, existing) };
  }
  const denied = await botAuthorizationError(deps, botId);
  if (denied) {
    deps.logs.push("Codync", false, `${botId} 授权已撤销`);
    return { status: 403, payload: { error: denied } };
  }
  const loaded = await loadDetail(deps, botId, taskId);
  if (!loaded.ok) {
    if (loaded.status === 503) return { status: 503, payload: { error: "Codync 未连接", connected: false } };
    if (loaded.status === 403) return { status: 403, payload: { error: CODYNC_BOT_REVOKED_MESSAGE } };
    return { status: 404, payload: { error: MISSING_MESSAGE } };
  }
  const result = await submitMemory(deps, {
    name: redact(textField(body, "name")),
    body: redact(textField(body, "body")),
    groupId,
    source: textField(body, "source") || "text",
    sourceDescription: codyncSourceDescription(loaded.detail.botName),
    referenceTime: loaded.detail.completedAt ?? "",
  });
  const receipt = receiptOf(result.payload);
  if (!receipt) throw new Error("写入回执缺失");
  const saved = await deps.codyncImports.save({
    botId: loaded.detail.botId,
    taskId: loaded.detail.taskId,
    botName: loaded.detail.botName,
    completedAt: loaded.detail.completedAt ?? "",
    groupId: receipt.groupId || groupId,
    submissionId: receipt.submissionId,
    title: loaded.detail.title,
  });
  deps.logs.push("Codync", result.status === 200, `${loaded.detail.taskId} ${groupId}`);
  return {
    status: result.status,
    payload: { ...result.payload, duplicate: false, import: presentImport(saved) },
  };
}

function connectedMessage(transport: CodyncImportCaller["transport"]): string {
  if (transport === "sample") return "样例模式，使用内置任务，没有启动 Codync。";
  return "已连接";
}

function unavailable(c: { json: (body: unknown, status?: number) => Response }): Response {
  return c.json({ error: "Codync 未连接", connected: false }, 503);
}

function missing(c: { json: (body: unknown, status?: number) => Response }): Response {
  return c.json({ error: MISSING_MESSAGE }, 404);
}

function revoked(c: { json: (body: unknown, status?: number) => Response }): Response {
  return c.json({ error: CODYNC_BOT_REVOKED_MESSAGE }, 403);
}

function isUnavailable(error: unknown): boolean {
  return error instanceof CodyncUnavailable || (error instanceof Error && error.name === "CodyncUnavailable");
}

function permissionText(error: unknown): boolean {
  return codyncBotPermissionDenied(error instanceof Error ? error.message : "");
}

async function botAuthorizationError(deps: CodyncRouteDeps, botId: string): Promise<string | null> {
  if (deps.codync.transport === "sample") return null;
  if (typeof deps.codync.capabilities !== "function") return null;
  let raw: unknown;
  try {
    raw = await deps.codync.capabilities();
  } catch (error) {
    if (isUnavailable(error)) return null;
    if (permissionText(error)) return CODYNC_BOT_REVOKED_MESSAGE;
    return null;
  }
  if (raw == null) return null;
  try {
    assertCodyncBotAuthorized(parseWorkerCapabilities(raw), botId);
    return null;
  } catch (error) {
    if (error instanceof SettingsError) return error.message;
    return null;
  }
}

async function loadDetail(
  deps: CodyncRouteDeps,
  botId: string,
  taskId: string,
): Promise<{ ok: true; detail: CodyncTaskDetail } | { ok: false; status: 404 | 503 | 403 }> {
  let raw: unknown;
  try {
    raw = await deps.codync.read(botId, taskId);
  } catch (error) {
    return { ok: false, status: failureOf(error) };
  }
  if (raw == null) return { ok: false, status: 404 };
  let listed: CodyncTaskSummary | null = null;
  let listFailed = false;
  try {
    listed = await findListedTask(deps.codync, botId, taskId);
  } catch (error) {
    const status = failureOf(error);
    if (status !== 404) return { ok: false, status };
    listFailed = true;
  }
  if (!listFailed && !listed) return { ok: false, status: 404 };
  try {
    const detail = parseThreadRead(raw, {
      botId,
      taskId,
      botName: listed?.botName || botNameFrom(raw) || CODYNC_UNNAMED_BOT,
    });
    return { ok: true, detail };
  } catch {
    return { ok: false, status: 404 };
  }
}

function failureOf(error: unknown): 404 | 503 | 403 {
  if (isUnavailable(error)) return 503;
  if (permissionText(error)) return 403;
  return 404;
}

async function findListedTask(codync: CodyncImportCaller, botId: string, taskId: string): Promise<CodyncTaskSummary | null> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < PAGE_LIMIT; page += 1) {
    const listed = parseThreadList(await codync.listDone(cursor));
    const found = listed.tasks.find((task) => task.botId === botId && task.taskId === taskId);
    if (found) return found;
    if (!listed.next || listed.next === cursor || seen.has(listed.next)) return null;
    seen.add(listed.next);
    cursor = listed.next;
  }
  return null;
}

function importsFor(store: CodyncStore, botId: string, taskId: string): CodyncImportRecord[] {
  return store.list().filter((item) => item.botId === botId && item.taskId === taskId);
}

function presentImport(record: CodyncImportRecord): CodyncImportRecord {
  return {
    botId: record.botId,
    taskId: record.taskId,
    botName: record.botName,
    completedAt: record.completedAt,
    groupId: record.groupId,
    submissionId: record.submissionId,
    title: record.title,
  };
}

function presentBatchRow(item: CodyncBatchDraft, result: ImportExecution): BatchRow {
  const error = typeof result.payload.error === "string" ? result.payload.error : "";
  const message = typeof result.payload.message === "string" ? result.payload.message : "";
  const duplicate = result.payload.duplicate === true;
  const unconfirmed = result.payload.unconfirmed === true;
  const classified = classifyCodyncImportResult({
    status: result.status,
    duplicate,
    unconfirmed,
    error: error || message,
  });
  const submissionId = submissionIdOf(result.payload);
  return {
    botId: item.botId,
    taskId: item.taskId,
    name: item.name,
    outcome: classified.outcome,
    retryable: classified.retryable,
    reconcile: classified.reconcile && Boolean(submissionId),
    permissionRevoked: classified.permissionRevoked,
    status: result.status,
    duplicate,
    unconfirmed: classified.outcome === "unconfirmed",
    message,
    error,
    checkHint: typeof result.payload.checkHint === "string" ? result.payload.checkHint : "",
    receipt: result.payload.receipt ?? null,
    import: asImportRecord(result.payload.import),
  };
}

function asImportRecord(value: unknown): CodyncImportRecord | null {
  if (!value || typeof value !== "object") return null;
  return value as CodyncImportRecord;
}

function duplicatePayload(deps: CodyncRouteDeps, existing: CodyncImportRecord): Record<string, unknown> {
  const stored = deps.receipts.book.get(existing.submissionId);
  const mode = stored?.mode ?? deps.settings.current.mode;
  const payload: Record<string, unknown> = {
    mode,
    queued: mode === "live" && stored?.status === "queued",
    message: DUPLICATE_MESSAGE,
    receipt: stored ? presentReceipt(stored) : null,
    resubmitted: false,
    duplicate: true,
    import: presentImport(existing),
  };
  if (stored?.status === "unconfirmed") {
    payload.queued = false;
    payload.unconfirmed = true;
    payload.checkHint = CHECK_SUBMISSION_LABEL;
  }
  return payload;
}

function receiptOf(payload: Record<string, unknown>): { submissionId: string; groupId: string } | null {
  const receipt = payload.receipt;
  if (!receipt || typeof receipt !== "object") return null;
  const record = receipt as Record<string, unknown>;
  const submissionId = typeof record.submissionId === "string" ? record.submissionId : "";
  const groupId = typeof record.groupId === "string" ? record.groupId : "";
  if (!submissionId) return null;
  return { submissionId, groupId };
}

function submissionIdOf(payload: Record<string, unknown>): string {
  const receipt = receiptOf(payload);
  if (receipt?.submissionId) return receipt.submissionId;
  const record = asRecord(payload.import);
  return typeof record.submissionId === "string" ? record.submissionId : "";
}

function botNameFrom(raw: unknown): string {
  const record = asRecord(raw);
  const thread = asRecord(record.thread);
  const candidates = [thread.bot, thread.botName, record.bot, record.botName];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function failureStatus(error: unknown): 400 | 403 | 502 | 500 {
  if (error instanceof ToolDeniedError) return 403;
  if (error instanceof SettingsError) return 400;
  if (error instanceof McpCallError) return 502;
  return 500;
}

async function readObject(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}

function textField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
