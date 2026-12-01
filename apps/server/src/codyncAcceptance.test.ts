import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CODYNC_SAMPLE_INK_COMPLETED_MS,
  CODYNC_SAMPLE_PAPER_COMPLETED_AT,
  CODYNC_SAMPLE_PAPER_STARTED_MS,
  CODYNC_SAMPLE_TASKS,
  CODYNC_SAMPLE_THREAD_LIST,
  CODYNC_SAMPLE_THREAD_READ,
  SampleMemory,
  UNKNOWN_SOURCE_ID,
  buildActivityFeed,
  codyncMarkForSource,
  codyncReadKey,
  isSubmissionId,
  resolveSourceWithAliases,
  sourceAliasId,
  type CodyncImportRecord,
  type SourceAlias,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";
import { attachCodyncMarks } from "./codyncProvenance.js";
import { CodyncCaller, CodyncUnavailable } from "./codyncClient.js";
import { mountCodyncRoutes } from "./codyncRoutes.js";
import { CodyncStore } from "./codyncStore.js";

/**
 * 假 Codync 与假 Graphiti 都由测试注入。
 * `mountCodyncRoutes` 的 deps 在回执依赖之外还有 `codync` 和 `codyncImports`。
 * `read` 返回原始 `thread_read` JSON。`CodyncStore.list()` 在 `load` 之后给出导入记录。
 * `attachCodyncMarks(items, imports)` 按活动项的分组和来源说明带上 `codync`。
 */

const NOW = new Date("2026-11-30T04:00:00.000Z");
const GRAPHITI_URL = "http://127.0.0.1:9/mcp";
const PAPER_BODY = textOf(CODYNC_SAMPLE_THREAD_READ[codyncReadKey("bot-paper", "task-paper-001")]?.thread.result);
const REWRITTEN_BODY = "第二次改过的纸样结论，不应再次写入。";

interface CodyncScript {
  listError: Error | null;
  readError: Error | null;
  calls: string[];
  /** 本测试追加的原始 thread_list。为空时用共用样例。 */
  listPayload: unknown;
  /** 本测试追加的原始 thread_read，键是 botId/taskId。 */
  reads: Readonly<Record<string, unknown>>;
}

interface ImportPayload {
  duplicate: boolean;
  queued: boolean;
  unconfirmed?: boolean;
  resubmitted: boolean;
  mode: string;
  message?: string;
  error?: string;
  receipt: {
    submissionId: string;
    groupId: string;
    status: string;
    statusLabel: string;
    submittedAt: string;
    bodyExcerpt: string;
    episodeUuid: string | null;
  };
  import: CodyncImportRecord;
}

interface Harness {
  app: ReturnType<typeof createApp>;
  calls: string[];
  memoryArgs: Array<Record<string, unknown>>;
  urls: string[];
  script: CodyncScript;
  episodes: Array<Record<string, unknown>>;
  store: CodyncStore;
  receipts: ReceiptStore;
  importsFile: string;
  receiptsFile: string;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function rawJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId, body: JSON.stringify(body) };
}

function unavailable(): CodyncUnavailable {
  return new CodyncUnavailable("Codync 未连接");
}

function paperRequest(body: string = PAPER_BODY): Record<string, unknown> {
  return {
    botId: "bot-paper",
    taskId: "task-paper-001",
    groupId: "main",
    name: "整理纸样柜的结论",
    body,
    source: "text",
  };
}

function errorText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as { error?: unknown; message?: unknown };
  return [record.error, record.message].filter((item): item is string => typeof item === "string").join("\n");
}

function scriptedCodync(script: CodyncScript): CodyncCaller {
  const caller = {
    transport: "sample",
    async probe() {
      script.calls.push("probe");
      return { connected: true, message: "假 Codync 已就绪" };
    },
    async listDone(cursor?: string) {
      script.calls.push(cursor ? `listDone:${cursor}` : "listDone");
      if (script.listError) throw script.listError;
      return rawJson(script.listPayload ?? CODYNC_SAMPLE_THREAD_LIST);
    },
    async read(botId: string, taskId: string) {
      script.calls.push(`read:${botId}/${taskId}`);
      if (script.readError) throw script.readError;
      const key = codyncReadKey(botId, taskId);
      const raw = script.reads[key] ?? CODYNC_SAMPLE_THREAD_READ[key];
      if (!raw) throw unavailable();
      return rawJson(raw);
    },
  };
  return caller as CodyncCaller;
}

function graphitiTransport(state: {
  calls: string[];
  memoryArgs: Array<Record<string, unknown>>;
  urls: string[];
  episodes: Array<Record<string, unknown>>;
  timeoutAddMemory: boolean;
}): McpTransport {
  return {
    async post(url, body, sessionId) {
      state.urls.push(url);
      const port = new URL(url).port;
      if (port === "8765") throw new Error("假 Graphiti 不应使用 8765 端口");
      const message = body as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string };
      };
      if (message.method === "initialize") {
        return jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fake", version: "0.32.1" } },
        });
      }
      if (message.method === "notifications/initialized") {
        return { status: 202, contentType: "application/json", sessionId, body: "" };
      }
      if (message.method === "tools/call") {
        const name = message.params?.name ?? "";
        state.calls.push(name);
        if (name === "add_memory") {
          state.memoryArgs.push({ ...(message.params?.arguments ?? {}) });
          if (state.timeoutAddMemory) {
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { result: { message: "queued" } } },
          });
        }
        if (name === "get_episodes") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { episodes: state.episodes } },
          });
        }
      }
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
}

async function harness(
  options: {
    listError?: Error | null;
    readError?: Error | null;
    timeoutAddMemory?: boolean;
    listPayload?: unknown;
    reads?: Readonly<Record<string, unknown>>;
  } = {},
): Promise<Harness> {
  const dir = await mkdtemp(path.join(tmpdir(), "graphiti-codync-"));
  const importsFile = path.join(dir, "codync-imports.json");
  const receiptsFile = path.join(dir, "receipts.json");
  const settings = new SettingsStore(null);
  await settings.save({ mode: "live", groupId: "main", mcpUrl: GRAPHITI_URL, startCommand: [] });
  const calls: string[] = [];
  const memoryArgs: Array<Record<string, unknown>> = [];
  const urls: string[] = [];
  const episodes: Array<Record<string, unknown>> = [];
  const script: CodyncScript = {
    listError: options.listError ?? null,
    readError: options.readError ?? null,
    calls: [],
    listPayload: options.listPayload ?? null,
    reads: options.reads ?? {},
  };
  const logs = new LogBuffer(() => NOW);
  const sample = new SampleMemory(NOW);
  const receipts = new ReceiptStore(receiptsFile, () => NOW);
  const store = new CodyncStore(importsFile);
  const now = () => NOW;
  const mcp = new McpClient(
    graphitiTransport({
      calls,
      memoryArgs,
      urls,
      episodes,
      timeoutAddMemory: options.timeoutAddMemory ?? false,
    }),
    () => GRAPHITI_URL,
  );
  const base = { settings, logs, mcp, sample, receipts, now };
  const appDeps: AppDeps = {
    ...base,
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    readLogFile: async () => "",
  };
  const app = createApp(appDeps);
  mountCodyncRoutes(app, { ...base, codync: scriptedCodync(script), codyncImports: store });
  return { app, calls, memoryArgs, urls, script, episodes, store, receipts, importsFile, receiptsFile };
}

async function postImport(app: ReturnType<typeof createApp>, body: Record<string, unknown> = paperRequest()) {
  return app.request("/api/codync/imports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function activityItem(uuid: string, groupId: string, sourceDescription: string) {
  return {
    uuid,
    name: "整理纸样柜的结论",
    groupId,
    createdAt: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    sourceType: "text",
    content: PAPER_BODY,
    contentAvailable: true,
    contentScope: "正文来自这次读到的片段。",
    source: {
      id: "unknown",
      label: "来源未知",
      kind: "unknown" as const,
      sourceDescription,
    },
  };
}

function textAfterSubmission(source: string, submissionId: string): string {
  const prefix = `submission:${submissionId} `;
  expect(source.startsWith(prefix)).toBe(true);
  return source.slice(prefix.length);
}

function expectPaperImport(record: CodyncImportRecord, submissionId: string): void {
  expect(record).toEqual({
    botId: "bot-paper",
    taskId: "task-paper-001",
    botName: "纸样助手",
    completedAt: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    groupId: "main",
    submissionId,
    title: "整理纸样柜的结论",
  });
}

describe("Codync 任务结论导入", () => {
  it("正常导入把纸样结论交给 add_memory，来源说明带提交标识", async () => {
    expect(typeof CodyncCaller).toBe("function");
    expect(PAPER_BODY).toContain("纸样柜按季节分三层");
    const { app, calls, memoryArgs, urls, script } = await harness();

    const status = await app.request("/api/codync/status");
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as { connected: boolean; mode: string; transport: string; message: string };
    expect(statusBody).toMatchObject({ connected: true, mode: "live", transport: "sample" });
    expect(typeof statusBody.message).toBe("string");
    expect(JSON.stringify(statusBody)).not.toContain("8765");
    expect(JSON.stringify(statusBody)).not.toContain("codync-host");
    expect(JSON.stringify(statusBody)).not.toContain("CODYNC_MCP_TOKEN");
    expect(script.calls).toContain("probe");

    const listed = await app.request("/api/codync/tasks");
    expect(listed.status).toBe(200);
    const page = (await listed.json()) as { tasks: unknown; next: string | null };
    expect(page.tasks).toEqual([...CODYNC_SAMPLE_TASKS]);
    expect(page.next).toBeNull();
    expect(JSON.stringify(page)).not.toContain("cdy_mcp");
    expect(JSON.stringify(page)).not.toContain("task-paper-live");
    expect(JSON.stringify(page)).not.toContain("sk-sample");

    const response = await postImport(app);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as ImportPayload;
    expect(payload.duplicate).toBe(false);
    expect(payload.queued).toBe(true);
    expect(payload.resubmitted).toBe(false);
    expect(payload.mode).toBe("live");
    expect(payload.message ?? "").toContain("入队");
    expect(isSubmissionId(payload.receipt.submissionId)).toBe(true);
    expect(payload.receipt.groupId).toBe("main");
    expect(payload.receipt.status).toBe("queued");
    expect(payload.receipt.statusLabel).toBe("已入队");
    expect(payload.receipt.submittedAt).toBe(NOW.toISOString());
    expect(payload.receipt.bodyExcerpt).toContain("纸样柜按季节分三层");
    expectPaperImport(payload.import, payload.receipt.submissionId);
    expect(JSON.stringify(payload)).not.toContain("sk-sample");
    expect(JSON.stringify(payload)).not.toContain("cdy_mcp");

    expect(calls).toEqual(["add_memory"]);
    expect(memoryArgs).toHaveLength(1);
    expect(memoryArgs[0]).toMatchObject({
      name: "整理纸样柜的结论",
      episode_body: PAPER_BODY,
      group_id: "main",
      source: "text",
      reference_time: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    });
    const source = textOf(memoryArgs[0]?.source_description);
    expect(source.startsWith(`submission:${payload.receipt.submissionId}`)).toBe(true);
    expect(source).toContain("Codync 纸样助手");
    expect(script.calls).toContain("listDone");
    expect(script.calls).toContain("read:bot-paper/task-paper-001");
    expect(urls.every((url) => new URL(url).port !== "8765")).toBe(true);

    const saved = await app.request("/api/codync/imports");
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as { imports: CodyncImportRecord[] };
    expect(savedBody.imports).toEqual([payload.import]);
  });

  it("同一任务再提交到同一分组不会再次写入", async () => {
    const { app, calls, memoryArgs } = await harness();
    const first = await postImport(app);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as ImportPayload;
    expect(firstBody.duplicate).toBe(false);

    const second = await postImport(app, paperRequest(REWRITTEN_BODY));
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as ImportPayload;
    expect(secondBody.duplicate).toBe(true);
    expect(secondBody.resubmitted).toBe(false);
    expect(secondBody.receipt.submissionId).toBe(firstBody.receipt.submissionId);
    expect(secondBody.receipt.bodyExcerpt).toContain("纸样柜按季节分三层");
    expect(secondBody.receipt.bodyExcerpt).not.toContain("第二次改过");
    expectPaperImport(secondBody.import, firstBody.receipt.submissionId);
    expect(calls).toEqual(["add_memory"]);
    expect(memoryArgs).toHaveLength(1);
    expect(memoryArgs[0]?.episode_body).toBe(PAPER_BODY);

    const saved = await app.request("/api/codync/imports");
    const savedBody = (await saved.json()) as { imports: CodyncImportRecord[] };
    expect(savedBody.imports).toHaveLength(1);
    expect(savedBody.imports[0]?.submissionId).toBe(firstBody.receipt.submissionId);
  });

  it("Codync 断开时列表和首次导入失败，已有记录仍返回原回执", async () => {
    const listed = await harness({ listError: unavailable() });
    const tasks = await listed.app.request("/api/codync/tasks");
    expect(tasks.status).toBe(503);
    expect(errorText(await tasks.json())).toContain("Codync 未连接");
    expect(listed.script.calls).toContain("listDone");
    expect(listed.calls).toEqual([]);
    expect(listed.urls).toEqual([]);
    const listedImports = (await (await listed.app.request("/api/codync/imports")).json()) as { imports: unknown[] };
    expect(listedImports.imports).toEqual([]);

    const blocked = await harness({ readError: unavailable() });
    const denied = await postImport(blocked.app);
    expect(denied.status).toBe(503);
    expect(errorText(await denied.json())).toContain("Codync 未连接");
    expect(blocked.calls).toEqual([]);
    expect(blocked.memoryArgs).toEqual([]);
    expect(blocked.urls).toEqual([]);
    const deniedImports = (await (await blocked.app.request("/api/codync/imports")).json()) as { imports: unknown[] };
    const deniedReceipts = (await (await blocked.app.request("/api/receipts")).json()) as { receipts: unknown[] };
    expect(deniedImports.imports).toEqual([]);
    expect(deniedReceipts.receipts).toEqual([]);
    expect(blocked.script.calls).toContain("read:bot-paper/task-paper-001");

    const ready = await harness();
    const first = await postImport(ready.app);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as ImportPayload;
    const seen = ready.script.calls.length;
    ready.script.listError = unavailable();
    ready.script.readError = unavailable();
    const again = await postImport(ready.app, paperRequest(REWRITTEN_BODY));
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as ImportPayload;
    expect(againBody.duplicate).toBe(true);
    expect(againBody.receipt.submissionId).toBe(firstBody.receipt.submissionId);
    expect(againBody.import.submissionId).toBe(firstBody.receipt.submissionId);
    expect(ready.script.calls).toHaveLength(seen);
    expect(ready.calls).toEqual(["add_memory"]);
  });

  it("Graphiti 写入超时后可以按提交标识核对，且不会自动再提交", async () => {
    const { app, calls, episodes, memoryArgs } = await harness({ timeoutAddMemory: true });
    const timedOut = await postImport(app);
    expect(timedOut.status).toBe(504);
    const failure = (await timedOut.json()) as ImportPayload;
    expect(failure.unconfirmed).toBe(true);
    expect(failure.resubmitted).toBe(false);
    expect(failure.duplicate).toBe(false);
    expect(failure.queued).toBe(false);
    expect(failure.receipt.status).toBe("unconfirmed");
    expect(failure.receipt.statusLabel).toBe("暂未确认");
    expect(failure.receipt.groupId).toBe("main");
    expect(isSubmissionId(failure.receipt.submissionId)).toBe(true);
    expectPaperImport(failure.import, failure.receipt.submissionId);
    const stamped = textOf(memoryArgs[0]?.source_description);
    expect(stamped.startsWith(`submission:${failure.receipt.submissionId}`)).toBe(true);
    expect(stamped).toContain("Codync 纸样助手");
    expect(calls.filter((name) => name === "add_memory")).toEqual(["add_memory"]);

    const saved = await app.request("/api/codync/imports");
    const savedBody = (await saved.json()) as { imports: CodyncImportRecord[] };
    expect(savedBody.imports).toEqual([failure.import]);

    const submissionId = failure.receipt.submissionId;
    episodes.push({
      uuid: "same-name-only",
      name: "整理纸样柜的结论",
      content: "只有名称一样，没有这次提交标识",
      created_at: NOW.toISOString(),
      source: "text",
      source_description: "Codync 纸样助手",
      group_id: "main",
    });
    const missed = await app.request(`/api/receipts/${submissionId}/check`, { method: "POST" });
    expect(missed.status).toBe(200);
    const missedBody = (await missed.json()) as { resubmitted: boolean; receipt: { status: string; statusLabel: string } };
    expect(missedBody.resubmitted).toBe(false);
    expect(missedBody.receipt.status).toBe("unconfirmed");
    expect(missedBody.receipt.statusLabel).toBe("暂未确认");

    episodes.push(
      {
        uuid: "ep-other-group",
        name: "整理纸样柜的结论",
        content: PAPER_BODY,
        created_at: NOW.toISOString(),
        source: "text",
        source_description: stamped,
        group_id: "lab",
      },
      {
        uuid: "ep-found",
        name: "整理纸样柜的结论",
        content: PAPER_BODY,
        created_at: NOW.toISOString(),
        source: "text",
        source_description: stamped,
        group_id: "main",
      },
    );
    const found = await app.request(`/api/receipts/${submissionId}/check`, { method: "POST" });
    expect(found.status).toBe(200);
    const foundBody = (await found.json()) as {
      resubmitted: boolean;
      receipt: { status: string; statusLabel: string; episodeUuid: string | null };
    };
    expect(foundBody.resubmitted).toBe(false);
    expect(foundBody.receipt.status).toBe("matched");
    expect(foundBody.receipt.statusLabel).toBe("已找到对应片段");
    expect(foundBody.receipt.episodeUuid).toBe("ep-found");
    expect(calls.filter((name) => name === "add_memory")).toEqual(["add_memory"]);
    expect(calls).not.toContain("clear_graph");
  });

  it("重启后从导入文件和回执文件找回 Bot、任务和来源", async () => {
    const { app, memoryArgs, importsFile, receiptsFile } = await harness();
    const response = await postImport(app);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as ImportPayload;
    const stamped = textOf(memoryArgs[0]?.source_description);
    expect(stamped.startsWith(`submission:${payload.receipt.submissionId}`)).toBe(true);
    expect(stamped).toContain("Codync 纸样助手");

    const revivedImports = new CodyncStore(importsFile);
    await revivedImports.load();
    const revivedReceipts = new ReceiptStore(receiptsFile, () => NOW);
    await revivedReceipts.load();
    const imports = revivedImports.list();
    const mark = codyncMarkForSource(stamped, "main", imports);
    expect(mark?.botId).toBe("bot-paper");
    expect(mark?.taskId).toBe("task-paper-001");
    expect(mark?.botName).toBe("纸样助手");
    expect(mark?.groupId).toBe("main");
    expect(mark?.submissionId).toBe(payload.receipt.submissionId);
    expect(codyncMarkForSource(stamped, "lab", imports)).toBeNull();
    expect(revivedReceipts.book.get(payload.receipt.submissionId)?.groupId).toBe("main");
    expect(revivedReceipts.book.get(payload.receipt.submissionId)?.submittedAt).toBe(NOW.toISOString());

    const marked = attachCodyncMarks(
      [activityItem("ep-paper", "main", stamped), activityItem("ep-lab", "lab", stamped)],
      imports,
    );
    expect(marked[0]?.codync).toMatchObject({
      botId: "bot-paper",
      taskId: "task-paper-001",
      botName: "纸样助手",
    });
    expect(marked[0]?.codync?.submissionId).toBe(payload.receipt.submissionId);
    expect(marked[1]?.codync ?? null).toBeNull();

    const importText = await readFile(importsFile, "utf8");
    const receiptText = await readFile(receiptsFile, "utf8");
    expect(importText).toContain(payload.receipt.submissionId);
    expect(receiptText).toContain(payload.receipt.submissionId);
    expect(importText).not.toContain("sk-sample");
    expect(importText).not.toContain("cdy_mcp");
    expect(receiptText).not.toContain("sk-sample");
    expect(receiptText).not.toContain("cdy_mcp");
  });

  it("同一 Bot 的两条导入共用别名，追源仍按各自的提交标识分开", async () => {
    const secondTaskId = "task-paper-002";
    const secondTitle = "纸样柜第二层的结论";
    const secondBody = "第二层只放春季样衣，标签写着「春」。";
    const secondRead = {
      thread: {
        title: secondTitle,
        status: "done",
        startedAt: CODYNC_SAMPLE_PAPER_STARTED_MS,
        endedAt: CODYNC_SAMPLE_INK_COMPLETED_MS,
        result: secondBody,
        startedBy: null,
        needsYou: [],
      },
      lastReply: "第二层只放春季样衣，标签写着「春」。这是另一条线程的最后一句。",
    };
    const listPayload = rawJson(CODYNC_SAMPLE_THREAD_LIST) as unknown as {
      threads: Array<Record<string, unknown>>;
      next: string | null;
    };
    listPayload.threads.push({
      botId: "bot-paper",
      bot: "纸样助手",
      taskId: secondTaskId,
      title: secondTitle,
      status: "done",
      activity: "已写完",
      startedAt: CODYNC_SAMPLE_PAPER_STARTED_MS,
      endedAt: CODYNC_SAMPLE_INK_COMPLETED_MS,
      result: secondBody,
    });
    const { app, calls, memoryArgs, store } = await harness({
      listPayload,
      reads: { [codyncReadKey("bot-paper", secondTaskId)]: secondRead },
    });

    const first = await postImport(app);
    const second = await postImport(app, {
      botId: "bot-paper",
      taskId: secondTaskId,
      groupId: "main",
      name: secondTitle,
      body: secondBody,
      source: "text",
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstBody = (await first.json()) as ImportPayload;
    const secondBodyPayload = (await second.json()) as ImportPayload;
    expect(firstBody.duplicate).toBe(false);
    expect(secondBodyPayload.duplicate).toBe(false);
    expect(firstBody.import).toMatchObject({
      botId: "bot-paper",
      taskId: "task-paper-001",
      botName: "纸样助手",
      groupId: "main",
      submissionId: firstBody.receipt.submissionId,
    });
    expect(secondBodyPayload.import).toMatchObject({
      botId: "bot-paper",
      taskId: secondTaskId,
      botName: "纸样助手",
      groupId: "main",
      submissionId: secondBodyPayload.receipt.submissionId,
    });
    expect(firstBody.receipt.submissionId).not.toBe(secondBodyPayload.receipt.submissionId);
    expect(calls).toEqual(["add_memory", "add_memory"]);
    expect(memoryArgs).toHaveLength(2);
    expect(memoryArgs[0]?.episode_body).toBe(PAPER_BODY);
    expect(memoryArgs[1]?.episode_body).toBe(secondBody);

    const firstSource = textOf(memoryArgs[0]?.source_description);
    const secondSource = textOf(memoryArgs[1]?.source_description);
    expect(textAfterSubmission(firstSource, firstBody.receipt.submissionId)).toBe("Codync 纸样助手");
    expect(textAfterSubmission(secondSource, secondBodyPayload.receipt.submissionId)).toBe("Codync 纸样助手");
    expect(firstSource).not.toBe(secondSource);

    const alias: SourceAlias = { sourceDescription: "Codync 纸样助手", agentName: "纸样助手" };
    const aliasId = sourceAliasId(alias.agentName ?? "");
    const firstResolved = resolveSourceWithAliases(firstSource, [alias]);
    const secondResolved = resolveSourceWithAliases(secondSource, [alias]);
    expect(firstResolved.id).toBe(aliasId);
    expect(secondResolved.id).toBe(aliasId);
    expect(firstResolved.label).toBe("纸样助手");
    expect(secondResolved.label).toBe("纸样助手");
    expect(firstResolved.kind).toBe("agent");
    expect(secondResolved.kind).toBe("agent");
    expect(firstResolved.id).not.toBe(UNKNOWN_SOURCE_ID);

    const feed = buildActivityFeed({
      groupId: "main",
      aliases: [alias],
      episodes: [
        {
          uuid: "ep-paper-shelf",
          name: "整理纸样柜的结论",
          content: PAPER_BODY,
          created_at: NOW.toISOString(),
          source: "text",
          source_description: firstSource,
          group_id: "main",
        },
        {
          uuid: "ep-paper-spring",
          name: secondTitle,
          content: secondBody,
          created_at: "2026-11-30T05:00:00.000Z",
          source: "text",
          source_description: secondSource,
          group_id: "main",
        },
      ],
    });
    const shelf = feed.items.find((item) => item.uuid === "ep-paper-shelf");
    const spring = feed.items.find((item) => item.uuid === "ep-paper-spring");
    expect(shelf?.source.id).toBe(aliasId);
    expect(spring?.source.id).toBe(aliasId);
    expect(shelf?.source.label).toBe("纸样助手");
    expect(spring?.source.label).toBe("纸样助手");
    expect(feed.sources.filter((item) => item.id === aliasId)).toEqual([
      expect.objectContaining({ id: aliasId, label: "纸样助手", count: 2 }),
    ]);

    const imports = store.list();
    const firstMark = codyncMarkForSource(firstSource, "main", imports);
    const secondMark = codyncMarkForSource(secondSource, "main", imports);
    expect(firstMark).toMatchObject({
      botId: "bot-paper",
      taskId: "task-paper-001",
      botName: "纸样助手",
      submissionId: firstBody.receipt.submissionId,
      groupId: "main",
    });
    expect(secondMark).toMatchObject({
      botId: "bot-paper",
      taskId: secondTaskId,
      botName: "纸样助手",
      submissionId: secondBodyPayload.receipt.submissionId,
      groupId: "main",
    });
    expect(firstMark?.taskId).not.toBe(secondMark?.taskId);
    expect(firstMark?.submissionId).not.toBe(secondMark?.submissionId);
    expect(codyncMarkForSource(firstSource, "main", [secondBodyPayload.import])).toBeNull();
    expect(codyncMarkForSource(secondSource, "main", [firstBody.import])).toBeNull();
  });
});
