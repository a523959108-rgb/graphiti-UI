import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  CODYNC_SAMPLE_PAPER_COMPLETED_AT,
  CODYNC_SAMPLE_PAPER_COMPLETED_MS,
  CODYNC_SAMPLE_PAPER_STARTED_MS,
  CODYNC_SAMPLE_TASKS,
  CODYNC_SAMPLE_THREAD_LIST,
  CODYNC_SAMPLE_THREAD_READ,
  LoopbackError,
  McpCallError,
  SampleMemory,
  SettingsError,
  codyncReadKey,
  codyncSourceDescription,
  parseThreadList,
  redact,
  stampSourceDescription,
} from "@graphiti-ui/domain";
import type { CodyncImportRecord } from "@graphiti-ui/domain";
import { CodyncCaller, CodyncUnavailable } from "./codyncClient.js";
import type { CodyncByteStream, CodyncChild, CodyncSpawn, CodyncSpawnOptions } from "./codyncClient.js";
import { attachCodyncMarks } from "./codyncProvenance.js";
import { mountCodyncRoutes } from "./codyncRoutes.js";
import type { CodyncRouteDeps } from "./codyncRoutes.js";
import { CodyncStore } from "./codyncStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import type { McpTransport, TransportResponse } from "./mcpClient.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const PAPER_ID = "11111111-1111-4111-8111-111111111111";
const INK_ID = "22222222-2222-4222-8222-222222222222";
const TOKEN = "cdy_mcp_test_token";

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId, body: JSON.stringify(body) };
}

interface RpcMessage {
  id?: number;
  method?: string;
  params?: {
    name?: string;
    protocolVersion?: string;
    arguments?: Record<string, unknown>;
  };
}

function memoryTransport(
  calls: string[],
  argsOut: Record<string, unknown>[],
  mode: "ok" | "timeout" | "tool-error",
): McpTransport {
  return {
    async post(_url, body, sessionId) {
      const message = body as RpcMessage;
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
        calls.push(name);
        if (name === "add_memory") {
          argsOut.push({ ...(message.params?.arguments ?? {}) });
          if (mode === "timeout") {
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          if (mode === "tool-error") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: { structuredContent: { error: "OPENAI_API_KEY=sk-test-secret" } },
            });
          }
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, result: { structuredContent: { message: "queued" } } });
      }
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
}

function buildApp(options: {
  codync: CodyncCaller;
  settings?: SettingsStore;
  codyncImports?: CodyncStore;
  receipts?: ReceiptStore;
  calls?: string[];
  memoryArgs?: Record<string, unknown>[];
  memoryMode?: "ok" | "timeout" | "tool-error";
  logs?: LogBuffer;
}) {
  const calls = options.calls ?? [];
  const memoryArgs = options.memoryArgs ?? [];
  const settings = options.settings ?? new SettingsStore(null);
  const logs = options.logs ?? new LogBuffer(() => NOW);
  const deps: CodyncRouteDeps = {
    settings,
    logs,
    mcp: new McpClient(memoryTransport(calls, memoryArgs, options.memoryMode ?? "ok"), () => "http://127.0.0.1:9/mcp"),
    sample: new SampleMemory(NOW),
    now: () => NOW,
    receipts: options.receipts ?? new ReceiptStore(null, () => NOW),
    codyncImports: options.codyncImports ?? new CodyncStore(null),
    codync: options.codync,
  };
  const app = new Hono();
  app.onError((error, c) => {
    const message = redact(error instanceof Error ? error.message : "请求失败");
    const status = error instanceof McpCallError ? 502 : error instanceof SettingsError ? 400 : 500;
    return c.json({ error: message }, status);
  });
  mountCodyncRoutes(app, deps);
  return { app, calls, memoryArgs, logs, settings, deps };
}

function paperRecord(groupId: string, submissionId = PAPER_ID): CodyncImportRecord {
  return {
    botId: "bot-paper",
    taskId: "task-paper-001",
    botName: "纸样助手",
    completedAt: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    groupId,
    submissionId,
    title: "整理纸样柜的结论",
  };
}

const unusedCodync = {
  async capabilities() {
    throw new CodyncUnavailable();
  },
  async launch() {
    throw new CodyncUnavailable();
  },
  async wait() {
    throw new CodyncUnavailable();
  },
};

function sampleCaller(counter?: { read: number; list: number }): CodyncCaller {
  return {
    ...unusedCodync,
    transport: "sample",
    async probe() {},
    async listDone(cursor) {
      if (counter) counter.list += 1;
      if (cursor?.trim()) return { threads: [], next: null };
      return CODYNC_SAMPLE_THREAD_LIST;
    },
    async read(botId, taskId) {
      if (counter) counter.read += 1;
      const raw = CODYNC_SAMPLE_THREAD_READ[codyncReadKey(botId, taskId)];
      if (!raw) {
        const error = new Error("没有这条已完成的任务");
        error.name = "CodyncToolError";
        throw error;
      }
      return raw;
    },
  };
}

async function postImport(app: Hono, body: Record<string, unknown>) {
  return app.request("/api/codync/imports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8"), body]);
}

function scriptedChild(onMessage: (message: RpcMessage) => unknown): CodyncChild {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const events = new EventEmitter();
  let pending = Buffer.alloc(0);
  let killed = false;
  const stream = (emitter: EventEmitter): CodyncByteStream => ({
    on(event, listener) {
      emitter.on(event, listener as (...args: unknown[]) => void);
    },
  });
  const child: CodyncChild = {
    stdin: {
      write(chunk) {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk);
        pending = Buffer.concat([pending, bytes]);
        pending = consumeFrames(pending, (message) => {
          const response = onMessage(message);
          if (response === undefined) return;
          const frame = encodeFrame(response);
          const mid = Math.max(1, Math.floor(frame.length / 2));
          stdout.emit("data", frame.subarray(0, mid));
          stdout.emit("data", frame.subarray(mid));
        });
        return true;
      },
      end() {},
    },
    stdout: stream(stdout),
    stderr: stream(stderr),
    get killed() {
      return killed;
    },
    kill() {
      killed = true;
      return true;
    },
    on(event, listener) {
      events.on(event, listener as (...args: unknown[]) => void);
    },
  };
  return child;
}

function consumeFrames(buffer: Buffer, onMessage: (message: RpcMessage) => void): Buffer<ArrayBuffer> {
  let rest: Buffer<ArrayBuffer> = Buffer.concat([buffer]);
  while (rest.length > 0) {
    const headerEnd = rest.indexOf("\r\n\r\n");
    if (headerEnd < 0) return Buffer.concat([rest]);
    const header = rest.subarray(0, headerEnd).toString("utf8");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match?.[1]) return Buffer.concat([rest]);
    const length = Number(match[1]);
    const start = headerEnd + 4;
    if (rest.length < start + length) return Buffer.concat([rest]);
    onMessage(JSON.parse(rest.subarray(start, start + length).toString("utf8")) as RpcMessage);
    rest = Buffer.concat([rest.subarray(start + length)]);
  }
  return rest;
}

function scriptedSpawn(onMessage: (message: RpcMessage) => unknown) {
  const calls: Array<{ command: string; args: string[]; options: CodyncSpawnOptions; stdin: string }> = [];
  const spawnImpl: CodyncSpawn = (command, args, options) => {
    const call = { command, args, options, stdin: "" };
    calls.push(call);
    const child = scriptedChild(onMessage);
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = (chunk) => {
      call.stdin += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return write(chunk);
    };
    return child;
  };
  return { calls, spawnImpl };
}

describe("Codync 客户端", () => {
  it("断开时的错误名和正文是固定的", () => {
    const error = new CodyncUnavailable();
    expect(error.name).toBe("CodyncUnavailable");
    expect(error.message).toBe("Codync 未连接");
    expect(error).toBeInstanceOf(CodyncUnavailable);
  });

  it("样例客户端不启动子进程，并丢掉未完成任务和未声明字段", async () => {
    let spawned = false;
    const caller = new CodyncCaller({
      transport: "sample",
      env: { CODYNC_MCP_TOKEN: TOKEN },
      spawn() {
        spawned = true;
        throw new Error("不应该启动");
      },
    });
    await caller.probe();
    const page = await caller.listDone();
    expect(caller.transport).toBe("sample");
    expect(page).toEqual(CODYNC_SAMPLE_THREAD_LIST);
    const parsed = parseThreadList(page);
    expect(parsed.tasks.map((task) => task.taskId)).toEqual(["task-paper-001", "task-ink-002"]);
    expect(JSON.stringify(parsed)).not.toContain("cdy_mcp");
    expect(JSON.stringify(parsed)).not.toContain("task-paper-live");
    expect(await caller.listDone("下一页")).toEqual({ threads: [], next: null });
    const raw = (await caller.read("bot-paper", "task-paper-001")) as { thread?: { apiKey?: string } };
    expect(raw.thread?.apiKey).toBe("sk-sample-must-drop");
    await expect(caller.read("bot-paper", "task-paper-live")).rejects.not.toBeInstanceOf(CodyncUnavailable);
    expect(spawned).toBe(false);
  });

  it("stdio 用 Content-Length 分帧，令牌只在子进程环境里", async () => {
    const tools: Array<{ name?: string; arguments?: Record<string, unknown> }> = [];
    const { calls, spawnImpl } = scriptedSpawn((message) => {
      if (message.method === "initialize") {
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "codync-fake", version: "2.55" } },
        };
      }
      if (message.method === "notifications/initialized") return undefined;
      if (message.method === "tools/call") {
        tools.push({ name: message.params?.name, arguments: message.params?.arguments });
        if (message.params?.name === "thread_list") {
          return { jsonrpc: "2.0", id: message.id, result: { structuredContent: CODYNC_SAMPLE_THREAD_LIST } };
        }
        const args = message.params?.arguments ?? {};
        const raw = CODYNC_SAMPLE_THREAD_READ[`${String(args.botId)}/${String(args.taskId)}`];
        return { jsonrpc: "2.0", id: message.id, result: { structuredContent: raw } };
      }
      return { jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } };
    });
    const caller = new CodyncCaller({
      env: { CODYNC_MCP_TOKEN: TOKEN, PATH: "/usr/bin" },
      spawn: spawnImpl,
    });
    expect(caller.transport).toBe("stdio");
    await caller.probe();
    const page = await caller.listDone();
    const paged = await caller.listDone("page-2");
    const raw = (await caller.read("bot-paper", "task-paper-001")) as { thread?: { apiKey?: string } };
    expect(parseThreadList(page).tasks).toEqual(parseThreadList(CODYNC_SAMPLE_THREAD_LIST).tasks);
    expect(parseThreadList(paged).tasks.map((task) => task.status)).toEqual(["done", "done"]);
    expect(JSON.stringify(page)).toContain("cdy_mcp_sample_must_drop");
    expect(JSON.stringify(parseThreadList(page))).not.toContain(TOKEN);
    expect(raw.thread?.apiKey).toBe("sk-sample-must-drop");
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.command === "codync-host" && call.args.join(" ") === "mcp")).toBe(true);
    expect(calls.every((call) => call.options.shell === false)).toBe(true);
    expect(calls.every((call) => call.options.stdio.join(",") === "pipe,pipe,pipe")).toBe(true);
    expect(calls.every((call) => call.options.env.CODYNC_MCP_TOKEN === TOKEN)).toBe(true);
    const wire = calls.map((call) => `${call.command} ${call.args.join(" ")} ${call.stdin}`).join("\n");
    expect(wire).not.toContain(TOKEN);
    expect(wire).toContain("Content-Length:");
    expect(tools.map((tool) => tool.name)).toEqual(["thread_list", "thread_list", "thread_read"]);
    expect(tools[0]?.arguments).toEqual({ status: "done" });
    expect(tools[1]?.arguments).toEqual({ status: "done", cursor: "page-2" });
    expect(tools[2]?.arguments).toEqual({ botId: "bot-paper", taskId: "task-paper-001", view: "summary" });
    expect(wire).not.toContain("thread_launch");
    expect(wire).not.toContain("thread_send");
  });

  it("自定义参数来自 CODYNC_MCP_ARGV，坏参数和坏地址都不会启动", async () => {
    let spawned = false;
    let fetched = false;
    const { calls, spawnImpl } = scriptedSpawn((message) => {
      if (message.method === "initialize") {
        return { jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion } };
      }
      return undefined;
    });
    const custom = new CodyncCaller({
      env: { CODYNC_MCP_ARGV: JSON.stringify(["node", "fake-mcp.js"]), CODYNC_MCP_TOKEN: TOKEN },
      spawn: spawnImpl,
    });
    await custom.probe();
    expect(calls[0]?.command).toBe("node");
    expect(calls[0]?.args).toEqual(["fake-mcp.js"]);
    expect(`${calls[0]?.command} ${calls[0]?.args.join(" ")}`).not.toContain(TOKEN);

    const broken = new CodyncCaller({
      env: { CODYNC_MCP_ARGV: "codync-host mcp", CODYNC_MCP_TOKEN: TOKEN },
      spawn() {
        spawned = true;
        throw new Error("不应该启动");
      },
    });
    await expect(broken.probe()).rejects.toBeInstanceOf(CodyncUnavailable);
    await expect(broken.probe()).rejects.toThrow("Codync 未连接");

    const remote = new CodyncCaller({
      env: { CODYNC_MCP_URL: "http://10.0.0.8:9/mcp", CODYNC_MCP_TOKEN: TOKEN },
      spawn() {
        spawned = true;
        throw new Error("不应该启动");
      },
      fetchImpl: (async () => {
        fetched = true;
        throw new Error("不应该请求");
      }) as typeof fetch,
    });
    expect(remote.transport).toBe("http");
    await expect(remote.probe()).rejects.toBeInstanceOf(LoopbackError);
    await expect(remote.listDone()).rejects.toBeInstanceOf(LoopbackError);
    expect(spawned).toBe(false);
    expect(fetched).toBe(false);
  });

  it("回环 HTTP 只调用允许的工具，请求里没有令牌", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      seen.push(`${String(url)}\n${JSON.stringify(init?.headers ?? {})}\n${body}`);
      const message = JSON.parse(body) as RpcMessage;
      if (message.method === "notifications/initialized") return new Response("", { status: 202 });
      if (message.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "codync-fake", version: "2.55" } },
        });
      }
      if (message.method === "tools/call" && message.params?.name === "thread_list") {
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: { structuredContent: CODYNC_SAMPLE_THREAD_LIST },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    }) as typeof fetch;
    const caller = new CodyncCaller({
      env: { CODYNC_MCP_URL: "http://127.0.0.1:9/mcp", CODYNC_MCP_TOKEN: TOKEN },
      fetchImpl,
      spawn() {
        throw new Error("不应该启动");
      },
    });
    const page = await caller.listDone();
    expect(caller.transport).toBe("http");
    const record = page as { threads?: unknown[] };
    expect(record.threads).toHaveLength(3);
    expect(parseThreadList(page).tasks).toHaveLength(2);
    expect(JSON.stringify(parseThreadList(page))).not.toContain(TOKEN);
    expect(seen.join("\n")).not.toContain(TOKEN);
    expect(seen.join("\n")).toContain("thread_list");
    expect(seen.join("\n")).not.toContain("thread_launch");
  });

  it("thread_launch 连接超时仍是 TimeoutError，不会被说成未连接", async () => {
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      const message = JSON.parse(String(init?.body ?? "{}")) as RpcMessage;
      if (message.method === "notifications/initialized") return new Response("", { status: 202 });
      if (message.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "codync-fake", version: "2.55" } },
        });
      }
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    }) as typeof fetch;
    const caller = new CodyncCaller({
      env: { CODYNC_MCP_URL: "http://127.0.0.1:9/mcp" },
      fetchImpl,
      spawn() {
        throw new Error("不应该启动");
      },
    });
    await expect(
      caller.launch({ message: "写一条决定", botId: "bot-cursor", clientRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });
});

describe("Codync 导入记录", () => {
  it("临时文件改名、权限是 0o600，未声明字段不会留下", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "codync-imports-"));
    const file = path.join(dir, "codync-imports.json");
    await writeFile(
      file,
      `${JSON.stringify({
        imports: [{ ...paperRecord("main"), token: TOKEN, apiKey: "sk-filekey", argv: ["codync-host", "mcp"] }],
      })}\n`,
      { mode: 0o600 },
    );
    const loaded = new CodyncStore(file);
    await loaded.load();
    expect(JSON.stringify(loaded.list())).not.toContain(TOKEN);
    expect(JSON.stringify(loaded.list())).not.toContain("sk-filekey");
    expect(JSON.stringify(loaded.list())).not.toContain("argv");
    expect(loaded.list()).toEqual([paperRecord("main")]);

    await loaded.save({ ...paperRecord("lab", INK_ID), token: TOKEN, apiKey: "sk-filekey" });
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("sk-filekey");
    expect(text).not.toContain("apiKey");
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    const again = new CodyncStore(file);
    await again.load();
    expect(again.list().map((item) => item.groupId)).toEqual(["main", "lab"]);
    expect((await again.record(paperRecord("lab", INK_ID))).submissionId).toBe(INK_ID);
  });
});

describe("Codync 路由", () => {
  it("状态始终 200，失败时不带回令牌或参数", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const disconnected: CodyncCaller = {
      ...unusedCodync,
      transport: "stdio",
      async probe() {
        throw new CodyncUnavailable();
      },
      async listDone() {
        throw new Error("状态接口不该拉列表");
      },
      async read() {
        throw new Error("状态接口不该读任务");
      },
    };
    const { app } = buildApp({ codync: disconnected, settings });
    const failed = await app.request("/api/codync/status");
    expect(failed.status).toBe(200);
    const failedBody = (await failed.json()) as Record<string, unknown>;
    expect(failedBody).toEqual({
      connected: false,
      mode: "sample",
      transport: "stdio",
      message: "Codync 未连接",
    });
    expect(JSON.stringify(failedBody)).not.toContain(TOKEN);

    const live = new CodyncCaller({
      env: { CODYNC_MCP_TOKEN: TOKEN, CODYNC_MCP_ARGV: JSON.stringify(["echo-secret-argv", "mcp"]) },
      spawn() {
        throw new Error(`启动失败 ${TOKEN} echo-secret-argv`);
      },
    });
    const down = await buildApp({ codync: live }).app.request("/api/codync/status");
    expect(down.status).toBe(200);
    const downBody = JSON.stringify(await down.json());
    expect(downBody).toContain("Codync 未连接");
    expect(downBody).not.toContain(TOKEN);
    expect(downBody).not.toContain("echo-secret-argv");

    const ready = await buildApp({ codync: sampleCaller() }).app.request("/api/codync/status");
    expect(await ready.json()).toEqual({
      connected: true,
      mode: "live",
      transport: "sample",
      message: "样例模式，使用内置任务，没有启动 Codync。",
    });
  });

  it("任务列表丢掉未完成任务和未声明字段", async () => {
    let cursor: string | undefined;
    const codync: CodyncCaller = {
      ...unusedCodync,
      transport: "sample",
      async probe() {},
      async listDone(next) {
        cursor = next;
        return {
          threads: [
            { ...CODYNC_SAMPLE_THREAD_LIST.threads[0], token: TOKEN },
            CODYNC_SAMPLE_THREAD_LIST.threads[2],
          ],
          next: null,
        };
      },
      async read() {
        throw new Error("列表不该读详情");
      },
    };
    const { app } = buildApp({ codync });
    const response = await app.request("/api/codync/tasks?cursor=page-2");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tasks: Array<{ taskId: string }>; next: string | null };
    expect(cursor).toBe("page-2");
    expect(body.tasks).toEqual([CODYNC_SAMPLE_TASKS[0]]);
    expect(body.next).toBeNull();
    const text = JSON.stringify(body);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("activity");
    expect(text).not.toContain("task-paper-live");
    expect(text).not.toContain("还在整理");
  });

  it("详情给出当前分组的草稿，并丢掉密钥字段", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ groupId: "lab" });
    const imports = new CodyncStore(null);
    await imports.save(paperRecord("lab"));
    await imports.save(paperRecord("main", INK_ID));
    await imports.save({
      ...paperRecord("main", INK_ID),
      botId: "bot-ink",
      taskId: "task-ink-002",
      botName: "墨线助手",
      title: "墨线对照的结论",
    });
    const codync: CodyncCaller = {
      ...unusedCodync,
      transport: "sample",
      async probe() {},
      async listDone() {
        return CODYNC_SAMPLE_THREAD_LIST;
      },
      async read() {
        return {
          thread: {
            title: "整理纸样柜的结论",
            status: "done",
            startedAt: CODYNC_SAMPLE_PAPER_STARTED_MS,
            endedAt: CODYNC_SAMPLE_PAPER_COMPLETED_MS,
            result: "结论里有 sk-papersecret。",
            apiKey: "sk-sample-must-drop",
            token: TOKEN,
          },
          lastReply: "最后一句 sk-replysecret",
        };
      },
    };
    const { app } = buildApp({ codync, settings, codyncImports: imports });
    const response = await app.request("/api/codync/tasks/bot-paper/task-paper-001");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      task: { result: string; lastReply: string; botName: string };
      draft: { name: string; body: string; source: string; sourceDescription: string; groupId: string; referenceTime: string };
      imports: Array<{ groupId: string; taskId: string }>;
    };
    expect(body.draft).toEqual({
      name: "整理纸样柜的结论",
      body: "结论里有 [已隐藏]。",
      source: "text",
      sourceDescription: codyncSourceDescription("纸样助手"),
      groupId: "lab",
      referenceTime: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    });
    expect(body.draft.sourceDescription.startsWith("submission:")).toBe(false);
    expect(body.draft.body).toBe(body.task.result);
    expect(body.task.lastReply).toBe("最后一句 [已隐藏]");
    expect(body.task.botName).toBe("纸样助手");
    expect(body.imports.map((item) => `${item.taskId}:${item.groupId}`).sort()).toEqual(["task-paper-001:lab", "task-paper-001:main"]);
    const text = JSON.stringify(body);
    expect(text).not.toContain("sk-papersecret");
    expect(text).not.toContain("sk-replysecret");
    expect(text).not.toContain("sk-sample");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("apiKey");

    const missing = await app.request("/api/codync/tasks/bot-paper/task-paper-live");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "没有这条已完成的任务" });
  });

  it("连不上时列表和详情都是 503", async () => {
    const codync: CodyncCaller = {
      ...unusedCodync,
      transport: "stdio",
      async probe() {
        throw new CodyncUnavailable();
      },
      async listDone() {
        throw new CodyncUnavailable();
      },
      async read() {
        throw new CodyncUnavailable();
      },
    };
    const { app, calls } = buildApp({ codync });
    const list = await app.request("/api/codync/tasks");
    const detail = await app.request("/api/codync/tasks/bot-paper/task-paper-001");
    expect(list.status).toBe(503);
    expect(detail.status).toBe(503);
    expect(await list.json()).toEqual({ error: "Codync 未连接", connected: false });
    expect(await detail.json()).toEqual({ error: "Codync 未连接", connected: false });
    expect(calls).toEqual([]);
  });

  it("首次导入只调用一次 add_memory，重复导入不再调用", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "codync-import-route-"));
    const file = path.join(dir, "codync-imports.json");
    const imports = new CodyncStore(file);
    const receipts = new ReceiptStore(path.join(dir, "receipts.json"), () => NOW);
    const counter = { read: 0, list: 0 };
    const calls: string[] = [];
    const memoryArgs: Record<string, unknown>[] = [];
    const { app } = buildApp({
      codync: sampleCaller(counter),
      codyncImports: imports,
      receipts,
      calls,
      memoryArgs,
    });
    const payload = {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "用户写的标题",
      body: "用户可以改过的结论",
      source: "text",
      referenceTime: "1999-01-01T00:00:00.000Z",
      sourceDescription: "客户端伪造的来源",
      token: TOKEN,
    };
    const first = await postImport(app, payload);
    expect(first.status).toBe(200);
    const created = (await first.json()) as {
      duplicate: boolean;
      queued: boolean;
      mode: string;
      resubmitted: boolean;
      message: string;
      receipt: { submissionId: string; groupId: string; sourceDescription: string };
      import: CodyncImportRecord;
    };
    expect(created.duplicate).toBe(false);
    expect(created.queued).toBe(true);
    expect(created.mode).toBe("live");
    expect(created.resubmitted).toBe(false);
    expect(created.message).toContain("已入队");
    expect(created.import.submissionId).toBe(created.receipt.submissionId);
    expect(created.import).toMatchObject({
      botId: "bot-paper",
      taskId: "task-paper-001",
      botName: "纸样助手",
      groupId: "main",
      title: "整理纸样柜的结论",
      completedAt: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
    });
    expect(calls).toEqual(["add_memory"]);
    expect(memoryArgs).toHaveLength(1);
    expect(memoryArgs[0]?.episode_body).toBe("用户可以改过的结论");
    expect(memoryArgs[0]?.name).toBe("用户写的标题");
    expect(memoryArgs[0]?.reference_time).toBe(CODYNC_SAMPLE_PAPER_COMPLETED_AT);
    expect(memoryArgs[0]?.group_id).toBe("main");
    expect(memoryArgs[0]?.source).toBe("text");
    expect(String(memoryArgs[0]?.source_description)).toBe(
      stampSourceDescription(codyncSourceDescription("纸样助手"), created.receipt.submissionId),
    );
    expect(String(memoryArgs[0]?.source_description).startsWith(`submission:${created.receipt.submissionId}`)).toBe(true);
    expect(JSON.stringify(created)).not.toContain(TOKEN);
    expect(JSON.stringify(created)).not.toContain("1999-01-01");
    expect(counter.read).toBe(1);

    const again = await postImport(app, { ...payload, groupId: " main ", body: "不该再写一次" });
    expect(again.status).toBe(200);
    const duplicate = (await again.json()) as {
      duplicate: boolean;
      message: string;
      resubmitted: boolean;
      receipt: { submissionId: string };
      import: { submissionId: string };
    };
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.message).toBe("这条结论已经导入过这一分组，返回已有回执。");
    expect(duplicate.resubmitted).toBe(false);
    expect(duplicate.receipt.submissionId).toBe(created.receipt.submissionId);
    expect(duplicate.import.submissionId).toBe(created.receipt.submissionId);
    expect(calls).toEqual(["add_memory"]);
    expect(counter.read).toBe(1);

    const otherGroup = await postImport(app, { ...payload, groupId: "lab", name: "换分组的标题" });
    expect(otherGroup.status).toBe(200);
    const second = (await otherGroup.json()) as { duplicate: boolean; import: { groupId: string; submissionId: string } };
    expect(second.duplicate).toBe(false);
    expect(second.import.groupId).toBe("lab");
    expect(second.import.submissionId).not.toBe(created.receipt.submissionId);
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(2);

    const listed = await app.request("/api/codync/imports");
    const all = (await listed.json()) as { imports: CodyncImportRecord[] };
    expect(all.imports).toHaveLength(2);
    const reloaded = new CodyncStore(file);
    await reloaded.load();
    expect(reloaded.list().map((item) => item.submissionId).sort()).toEqual(
      [created.import.submissionId, second.import.submissionId].sort(),
    );
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("用户可以改过的结论");
  });

  it("超时会留下导入记录，并且不会自动再提交", async () => {
    const imports = new CodyncStore(null);
    const counter = { read: 0, list: 0 };
    const calls: string[] = [];
    const { app } = buildApp({
      codync: sampleCaller(counter),
      codyncImports: imports,
      calls,
      memoryMode: "timeout",
    });
    const first = await postImport(app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "可能已入队",
      body: "超时前也许已经交出去了。",
      source: "text",
    });
    expect(first.status).toBe(504);
    const failure = (await first.json()) as {
      duplicate: boolean;
      queued: boolean;
      unconfirmed: boolean;
      resubmitted: boolean;
      receipt: { submissionId: string; status: string };
      import: { submissionId: string };
    };
    expect(failure.duplicate).toBe(false);
    expect(failure.queued).toBe(false);
    expect(failure.unconfirmed).toBe(true);
    expect(failure.resubmitted).toBe(false);
    expect(failure.receipt.status).toBe("unconfirmed");
    expect(failure.import.submissionId).toBe(failure.receipt.submissionId);
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);

    const again = await postImport(app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "可能已入队",
      body: "不该自动再交一次。",
      source: "text",
    });
    expect(again.status).toBe(200);
    const duplicate = (await again.json()) as {
      duplicate: boolean;
      message: string;
      unconfirmed: boolean;
      resubmitted: boolean;
      import: { submissionId: string };
    };
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.unconfirmed).toBe(true);
    expect(duplicate.resubmitted).toBe(false);
    expect(duplicate.message).toBe("这条结论已经导入过这一分组，返回已有回执。");
    expect(duplicate.import.submissionId).toBe(failure.import.submissionId);
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);
    expect(counter.read).toBe(1);
    expect(imports.list()).toHaveLength(1);
  });

  it("Codync 断开或任务未完成时不会调用 add_memory", async () => {
    const calls: string[] = [];
    const disconnected: CodyncCaller = {
      ...unusedCodync,
      transport: "stdio",
      async probe() {
        throw new CodyncUnavailable();
      },
      async listDone() {
        throw new CodyncUnavailable();
      },
      async read() {
        throw new CodyncUnavailable();
      },
    };
    const down = buildApp({ codync: disconnected, calls });
    const unavailable = await postImport(down.app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "不该写入",
      body: "连接失败",
      source: "text",
    });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "Codync 未连接", connected: false });
    expect(calls).toEqual([]);

    const hidden: CodyncCaller = {
      ...unusedCodync,
      transport: "sample",
      async probe() {},
      async listDone() {
        return { threads: [], next: null };
      },
      async read() {
        return CODYNC_SAMPLE_THREAD_READ[codyncReadKey("bot-paper", "task-paper-001")];
      },
    };
    const missed = await postImport(buildApp({ codync: hidden, calls }).app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "看不见",
      body: "不该写入",
      source: "text",
    });
    expect(missed.status).toBe(404);
    expect(calls).toEqual([]);

    const working: CodyncCaller = {
      ...unusedCodync,
      transport: "sample",
      async probe() {},
      async listDone() {
        return CODYNC_SAMPLE_THREAD_LIST;
      },
      async read() {
        return {
          thread: { title: "还在整理的纸样", status: "working", result: "还没写完" },
          lastReply: "",
        };
      },
    };
    const live = await postImport(buildApp({ codync: working, calls }).app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "还在写",
      body: "不该写入",
      source: "text",
    });
    expect(live.status).toBe(404);
    expect(await live.json()).toEqual({ error: "没有这条已完成的任务" });
    expect(calls).toEqual([]);
  });

  it("工具明确返回错误时不留下导入记录", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "codync-import-reject-"));
    const imports = new CodyncStore(path.join(dir, "codync-imports.json"));
    const calls: string[] = [];
    const { app } = buildApp({
      codync: sampleCaller(),
      codyncImports: imports,
      calls,
      memoryMode: "tool-error",
    });
    const response = await postImport(app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "明确失败",
      body: "不该入队",
      source: "text",
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: string; import?: unknown };
    expect(body.import).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
    expect(JSON.stringify(body)).not.toContain("入队");
    expect(imports.list()).toEqual([]);
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);
  });

  it("提交正文里的密钥会被脱敏", async () => {
    const calls: string[] = [];
    const memoryArgs: Record<string, unknown>[] = [];
    const logs = new LogBuffer(() => NOW);
    const { app } = buildApp({ codync: sampleCaller(), calls, memoryArgs, logs });
    const response = await postImport(app, {
      botId: "bot-paper",
      taskId: "task-paper-001",
      groupId: "main",
      name: "标题 sk-namesecret",
      body: "用户改过的结论。密钥 sk-usersecret 不该出现。token=cdy_mcp_should_hide",
      source: "text",
      token: TOKEN,
    });
    expect(response.status).toBe(200);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("sk-usersecret");
    expect(text).not.toContain("sk-namesecret");
    expect(text).not.toContain("cdy_mcp_should_hide");
    expect(text).not.toContain(TOKEN);
    expect(String(memoryArgs[0]?.episode_body)).toBe("用户改过的结论。密钥 [已隐藏] 不该出现。token=[已隐藏]");
    expect(String(memoryArgs[0]?.name)).toContain("[已隐藏]");
    expect(String(memoryArgs[0]?.episode_body)).not.toContain("纸样柜按季节");
    expect(JSON.stringify(logs.list())).not.toContain("sk-usersecret");
    expect(JSON.stringify(logs.list())).not.toContain(TOKEN);
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);
  });
});

describe("Codync 活动标记", () => {
  it("恰好命中一条导入时才加上 codync，未命中为 null", () => {
    const record = paperRecord("main");
    const stamped = stampSourceDescription(codyncSourceDescription(record.botName), PAPER_ID);
    const items = [
      {
        uuid: "ep-paper",
        groupId: "main",
        source: { id: "unknown", label: "来源未知", kind: "unknown" as const, sourceDescription: stamped },
      },
      {
        uuid: "ep-other",
        groupId: "main",
        source: { id: "unknown", label: "来源未知", kind: "unknown" as const, sourceDescription: "graphiti-console" },
      },
    ];
    const marked = attachCodyncMarks(items, [record]);
    expect(marked).toHaveLength(items.length);
    expect(marked[0]?.codync).toEqual(record);
    expect(marked[0]?.source).toEqual(items[0]?.source);
    expect(marked[0]?.source.label).toBe("来源未知");
    expect(marked[1]?.codync).toBeNull();
    expect(items[0]).not.toHaveProperty("codync");

    const wrongGroup = attachCodyncMarks(items, [{ ...record, groupId: "lab" }]);
    expect(wrongGroup[0]?.codync).toBeNull();

    const both = attachCodyncMarks(items, [record, { ...record, taskId: "task-other" }]);
    expect(both[0]?.codync).toBeNull();
    expect(both[0]?.source.id).toBe(items[0]?.source.id);
  });
});
