import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  McpCallError,
  SampleMemory,
  SettingsError,
  redact,
  stampSourceDescription,
  type CodyncReceiptLink,
} from "@graphiti-ui/domain";
import type { CodyncImportCaller } from "./codyncClient.js";
import { loadCodyncReceiptLink } from "./codyncReceiptLink.js";
import { mountCodyncRoutes } from "./codyncRoutes.js";
import type { CodyncRouteDeps } from "./codyncRoutes.js";
import { CodyncStore } from "./codyncStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import type { McpTransport, TransportResponse } from "./mcpClient.js";
import { mountReceiptRoutes } from "./memoryReceipt.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const PAPER_MS = 1796056800000;

interface RpcMessage {
  id?: number;
  method?: string;
  params?: { name?: string; protocolVersion?: string; arguments?: Record<string, unknown> };
}

function jsonResponse(body: unknown): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId: "sess", body: JSON.stringify(body) };
}

function edge(uuid: string, fact: string, episodeUuid: string, groupId: string) {
  return {
    uuid,
    name: "REMEMBERS",
    fact,
    source_node_uuid: "n1",
    target_node_uuid: "n2",
    group_id: groupId,
    created_at: NOW.toISOString(),
    valid_at: null,
    invalid_at: null,
    expired_at: null,
    episodes: episodeUuid ? [episodeUuid] : [],
    attributes: {},
  };
}

function build(options: {
  codync?: CodyncImportCaller;
  entities?: "facts" | "timeout";
} = {}) {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const transport: McpTransport = {
    async post(_url, body) {
      const message = body as RpcMessage;
      if (message.method === "initialize") {
        return jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fake", version: "0" } },
        });
      }
      if (message.method === "notifications/initialized") {
        return { status: 202, contentType: "application/json", sessionId: "sess", body: "" };
      }
      if (message.method === "tools/call") {
        const name = message.params?.name ?? "";
        const arguments_ = { ...(message.params?.arguments ?? {}) };
        calls.push({ name, arguments: arguments_ });
        if (name === "get_episodes") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { episodes: [] } },
          });
        }
        if (name === "get_episode_entities") {
          if (options.entities === "timeout") {
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              structuredContent: {
                edges: [
                  edge("fact-a", "纸样甲在上层。", "ep-a", "main"),
                  edge("fact-b", "纸样乙在下层。", "ep-b", "main"),
                  edge("fact-lab", "纸样甲在实验室。", "ep-lab", "lab"),
                  edge("fact-empty", "只有名称的事实", "", "main"),
                  edge("fact-cross", "纸样甲在上层。", "ep-a", "lab"),
                ],
              },
            },
          });
        }
      }
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
  const settings = new SettingsStore(null);
  const deps: CodyncRouteDeps = {
    settings,
    logs: new LogBuffer(() => NOW),
    mcp: new McpClient(transport, () => "http://127.0.0.1:9/mcp"),
    sample: new SampleMemory(NOW),
    now: () => NOW,
    receipts: new ReceiptStore(null, () => NOW),
    codyncImports: new CodyncStore(null),
    codync: options.codync ?? { transport: "sample", async probe() {}, async listDone() { return { threads: [], next: null }; }, async read() { return null; } },
  };
  const app = new Hono();
  app.onError((error, c) => {
    const message = redact(error instanceof Error ? error.message : "请求失败");
    const status = error instanceof McpCallError ? 502 : error instanceof SettingsError ? 400 : 500;
    return c.json({ error: message }, status);
  });
  mountCodyncRoutes(app, deps);
  mountReceiptRoutes(app, deps);
  return { app, deps, calls, settings };
}

const TASKS: Record<string, { title: string; result: string }> = {
  "bot-paper/task-paper-a": { title: "甲", result: "纸样甲在上层。" },
  "bot-paper/task-paper-b": { title: "乙", result: "纸样乙在下层。" },
};

function sampleCaller(): CodyncImportCaller {
  return {
    transport: "sample",
    async probe() {},
    async listDone() {
      return {
        threads: Object.entries(TASKS).map(([key, task]) => {
          const [botId, taskId] = key.split("/");
          return {
            botId,
            bot: "纸样助手",
            taskId,
            title: task.title,
            status: "done",
            endedAt: PAPER_MS,
            result: task.result,
          };
        }),
        next: null,
      };
    },
    async read(botId, taskId) {
      const task = TASKS[`${botId}/${taskId}`];
      if (!task) {
        const error = new Error("没有这条已完成的任务");
        error.name = "CodyncToolError";
        throw error;
      }
      return {
        thread: { title: task.title, status: "done", endedAt: PAPER_MS, result: task.result },
        lastReply: task.result,
      };
    },
  };
}

async function importTask(app: Hono, taskId: string, groupId: string, body: string) {
  const response = await app.request("/api/codync/imports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ botId: "bot-paper", taskId, groupId, name: taskId, body, source: "text" }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { receipt: { submissionId: string; status: string }; import: { groupId: string } };
}

async function readLink(app: Hono, taskId: string, groupId: string) {
  const response = await app.request(
    `/api/codync/tasks/bot-paper/${taskId}/receipt?groupId=${encodeURIComponent(groupId)}`,
  );
  const body = (await response.json()) as CodyncReceiptLink & { error?: string };
  return { status: response.status, body };
}

describe("任务回执按任务和分组对齐事实", () => {
  it("同一 Bot 的两条任务、同一任务的两个分组在样例里互不占用事实", async () => {
    const { app, settings } = build({ codync: sampleCaller() });
    await settings.save({ mode: "sample" });
    const first = await importTask(app, "task-paper-a", "main", "纸样甲在上层。");
    const second = await importTask(app, "task-paper-b", "main", "纸样乙在下层。");
    const lab = await importTask(app, "task-paper-a", "lab", "纸样甲在实验室。");
    expect(new Set([first.receipt.submissionId, second.receipt.submissionId, lab.receipt.submissionId]).size).toBe(3);

    const before = await readLink(app, "task-paper-a", "main");
    expect(before.status).toBe(200);
    expect(before.body.state).toBe("received");
    expect(before.body.facts).toEqual([]);
    expect(before.body.note).toContain("待索引");
    expect(before.body.note).toContain("样例");
    expect(before.body.note).not.toContain("Graphiti 已接收");
    expect(before.body.submissionId).toBe(first.receipt.submissionId);
    expect(before.body.checkAvailable).toBe(true);

    for (const item of [first, second, lab]) {
      const checked = await app.request(
        `/api/receipts/${item.receipt.submissionId}/check?groupId=${encodeURIComponent(item.import.groupId)}`,
        { method: "POST" },
      );
      expect(checked.status).toBe(200);
    }

    const mainA = await readLink(app, "task-paper-a", "main");
    const mainB = await readLink(app, "task-paper-b", "main");
    const labA = await readLink(app, "task-paper-a", "lab");
    expect(mainA.body.state).toBe("linked");
    expect(mainA.body.facts.map((item) => item.fact)).toEqual(["纸样甲在上层。"]);
    expect(mainA.body.episodeUuid).toBeTruthy();
    expect(mainB.body.facts.map((item) => item.fact)).toEqual(["纸样乙在下层。"]);
    expect(mainB.body.episodeUuid).not.toBe(mainA.body.episodeUuid);
    expect(labA.body.groupId).toBe("lab");
    expect(labA.body.facts.map((item) => item.fact)).toEqual(["纸样甲在实验室。"]);
    expect(labA.body.submissionId).toBe(lab.receipt.submissionId);
    expect(labA.body.facts.map((item) => item.uuid)).not.toEqual(mainA.body.facts.map((item) => item.uuid));

    const missing = await readLink(app, "task-paper-a", "other");
    expect(missing.status).toBe(404);
    expect(JSON.stringify(missing.body)).not.toContain("纸样甲在上层");

    const back = await app.request(
      `/api/codync/receipts/${first.receipt.submissionId}/task?groupId=main`,
    );
    const backBody = (await back.json()) as { task: { taskId: string; groupId: string } | null };
    expect(backBody.task).toMatchObject({ taskId: "task-paper-a", groupId: "main" });
    const wrongGroup = await app.request(
      `/api/codync/receipts/${first.receipt.submissionId}/task?groupId=lab`,
    );
    expect(((await wrongGroup.json()) as { task: unknown }).task).toBeNull();
  });

  it("实时回执只保留带同一片段标识的事实，旧回执和读失败不编造", async () => {
    const { app, deps, calls } = build();
    const idA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11";
    const idB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb12";
    const idLab = "cccccccc-cccc-4ccc-8ccc-cccccccccc13";
    const idOld = "dddddddd-dddd-4ddd-8ddd-dddddddddd14";
    async function save(taskId: string, groupId: string, submissionId: string) {
      await deps.codyncImports.save({
        botId: "bot-paper",
        taskId,
        botName: "纸样助手",
        completedAt: "2026-11-30T16:40:00.000Z",
        groupId,
        submissionId,
        title: taskId,
      });
      await deps.receipts.record({
        submissionId,
        name: taskId,
        groupId,
        source: "text",
        sourceDescription: "Codync 纸样助手",
        body: taskId,
        status: "queued",
        kind: "write",
        original: null,
        mode: "live",
      });
    }
    await save("task-paper-a", "main", idA);
    await save("task-paper-b", "main", idB);
    await save("task-paper-a", "lab", idLab);
    await save("task-paper-old", "main", idOld);
    await deps.receipts.reconcile(idA, [
      {
        uuid: "ep-a",
        name: "甲",
        content: stampSourceDescription("甲", idA),
        group_id: "main",
        source_description: stampSourceDescription("Codync", idA),
      },
    ]);
    await deps.receipts.reconcile(idB, [
      {
        uuid: "ep-b",
        name: "乙",
        content: stampSourceDescription("乙", idB),
        group_id: "main",
        source_description: stampSourceDescription("Codync", idB),
      },
    ]);
    await deps.receipts.reconcile(idLab, [
      {
        uuid: "ep-lab",
        name: "实验室",
        content: stampSourceDescription("实验室", idLab),
        group_id: "lab",
        source_description: stampSourceDescription("Codync", idLab),
      },
    ]);

    const oldLink = await readLink(app, "task-paper-old", "main");
    expect(oldLink.body.state).toBe("received");
    expect(oldLink.body.facts).toEqual([]);
    expect(oldLink.body.note).toContain("Graphiti 已接收");
    expect(oldLink.body.note).toContain("待索引");
    expect(calls.map((call) => call.name)).not.toContain("get_episode_entities");

    const mainA = await readLink(app, "task-paper-a", "main");
    const mainB = await readLink(app, "task-paper-b", "main");
    const labA = await readLink(app, "task-paper-a", "lab");
    expect(mainA.body.facts.map((item) => item.uuid)).toEqual(["fact-a"]);
    expect(mainB.body.facts.map((item) => item.uuid)).toEqual(["fact-b"]);
    expect(labA.body.facts.map((item) => item.uuid)).toEqual(["fact-lab"]);
    const entityCalls = calls.filter((call) => call.name === "get_episode_entities");
    expect(entityCalls.map((call) => call.arguments)).toEqual([
      { episode_uuids: ["ep-a"], group_id: "main" },
      { episode_uuids: ["ep-b"], group_id: "main" },
      { episode_uuids: ["ep-lab"], group_id: "lab" },
    ]);

    const failed = build({ entities: "timeout" });
    await failed.deps.codyncImports.save({
      botId: "bot-paper",
      taskId: "task-paper-a",
      botName: "纸样助手",
      completedAt: "2026-11-30T16:40:00.000Z",
      groupId: "main",
      submissionId: idA,
      title: "甲",
    });
    await failed.deps.receipts.record({
      submissionId: idA,
      name: "甲",
      groupId: "main",
      source: "text",
      sourceDescription: "Codync",
      body: "甲",
      status: "queued",
      kind: "write",
      original: null,
      mode: "live",
    });
    await failed.deps.receipts.reconcile(idA, [
      {
        uuid: "ep-a",
        name: "甲",
        content: "甲",
        group_id: "main",
        source_description: stampSourceDescription("Codync", idA),
      },
    ]);
    const unreadable = await readLink(failed.app, "task-paper-a", "main");
    expect(unreadable.body.state).toBe("unreadable");
    expect(unreadable.body.facts).toEqual([]);
    expect(unreadable.body.note).toContain("不能把这次失败当成没有事实");
    expect(unreadable.body.note).not.toContain("待索引");
    expect(unreadable.body.checkAvailable).toBe(true);
  });

  it("缺少分组时不读取回执", async () => {
    const { app, deps } = build();
    const response = await app.request("/api/codync/tasks/bot-paper/task-paper-a/receipt");
    expect(response.status).toBe(400);
    expect(deps.logs.list().some((entry) => entry.summary.includes("fact-a"))).toBe(false);
  });
});

describe("loadCodyncReceiptLink", () => {
  it("回执属于另一模式时当作没有这条", async () => {
    const { deps } = build();
    await deps.settings.save({ mode: "sample" });
    await deps.codyncImports.save({
      botId: "bot-paper",
      taskId: "task-paper-a",
      botName: "纸样助手",
      completedAt: "",
      groupId: "main",
      submissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
      title: "甲",
    });
    await deps.receipts.record({
      submissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
      name: "甲",
      groupId: "main",
      source: "text",
      sourceDescription: "Codync",
      body: "甲",
      status: "queued",
      kind: "write",
      original: null,
      mode: "live",
    });
    const link = await loadCodyncReceiptLink(deps, { botId: "bot-paper", taskId: "task-paper-a", groupId: "main" });
    expect(link?.state).toBe("absent");
    expect(link?.facts).toEqual([]);
  });
});
