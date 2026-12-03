import type { Hono } from "hono";
import {
  CHECK_SUBMISSION_LABEL,
  CODYNC_UNNAMED_BOT,
  buildCodyncDraft,
  codyncSourceDescription,
  findCodyncImport,
  normalizeGroupId,
  parseThreadList,
  parseThreadRead,
  presentReceipt,
  redact,
  stripSensitive,
} from "@graphiti-ui/domain";
import type { CodyncImportRecord, CodyncTaskDetail, CodyncTaskSummary } from "@graphiti-ui/domain";
import type { CodyncImportCaller } from "./codyncClient.js";
import { CodyncUnavailable } from "./codyncClient.js";
import type { MemoryReceiptDeps } from "./memoryReceipt.js";
import { submitMemory } from "./memoryReceipt.js";
import type { CodyncStore } from "./codyncStore.js";

const DUPLICATE_MESSAGE = "这条结论已经导入过这一分组，返回已有回执。";
const MISSING_MESSAGE = "没有这条已完成的任务";
const PAGE_LIMIT = 50;

export interface CodyncRouteDeps extends MemoryReceiptDeps {
  codync: CodyncImportCaller;
  codyncImports: CodyncStore;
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
    if (!loaded.ok) return loaded.status === 503 ? unavailable(c) : missing(c);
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
    const body = await readObject(c);
    const botId = textField(body, "botId").trim();
    const taskId = textField(body, "taskId").trim();
    if (!botId || !taskId) return missing(c);
    const groupId = normalizeGroupId(textField(body, "groupId").trim() || deps.settings.current.groupId);
    const existing = findCodyncImport(deps.codyncImports.list(), botId, taskId, groupId);
    if (existing) {
      deps.logs.push("Codync", true, `${botId}/${taskId} 已导入过 ${groupId}`);
      return c.json(stripSensitive(duplicatePayload(deps, existing)));
    }
    const loaded = await loadDetail(deps, botId, taskId);
    if (!loaded.ok) return loaded.status === 503 ? unavailable(c) : missing(c);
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
    return c.json(stripSensitive({ ...result.payload, duplicate: false, import: presentImport(saved) }), result.status);
  });

  app.get("/api/codync/imports", (c) => {
    return c.json(stripSensitive({ imports: deps.codyncImports.list().map(presentImport) }));
  });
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

function isUnavailable(error: unknown): boolean {
  return error instanceof CodyncUnavailable || (error instanceof Error && error.name === "CodyncUnavailable");
}

async function loadDetail(
  deps: CodyncRouteDeps,
  botId: string,
  taskId: string,
): Promise<{ ok: true; detail: CodyncTaskDetail } | { ok: false; status: 404 | 503 }> {
  let raw: unknown;
  try {
    raw = await deps.codync.read(botId, taskId);
  } catch (error) {
    if (error instanceof Error && error.name === "CodyncPermissionError") throw error;
    return { ok: false, status: isUnavailable(error) ? 503 : 404 };
  }
  if (raw == null) return { ok: false, status: 404 };
  let listed: CodyncTaskSummary | null = null;
  let listFailed = false;
  try {
    listed = await findListedTask(deps.codync, botId, taskId);
  } catch (error) {
    if (isUnavailable(error)) return { ok: false, status: 503 };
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

function botNameFrom(raw: unknown): string {
  const record = asRecord(raw);
  const thread = asRecord(record.thread);
  const candidates = [thread.bot, thread.botName, record.bot, record.botName];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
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
