import { describe, expect, it } from "vitest";
import {
  CODYNC_BOT_REVOKED_MESSAGE,
  CODYNC_SAMPLE_INK_COMPLETED_AT,
  CODYNC_SAMPLE_INK_COMPLETED_MS,
  CODYNC_SAMPLE_PAPER_COMPLETED_AT,
  CODYNC_SAMPLE_PAPER_COMPLETED_MS,
  SampleMemory,
  isSubmissionId,
} from "@graphiti-ui/domain";
import type { CodyncImportRecord } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { CodyncCaller } from "./codyncClient.js";
import { CodyncStore } from "./codyncStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

/**
 * 假 Codync 与假 Graphiti。批量里的四条依次是：新写入、同一分组重复、写入超时、授权已撤销。
 * 超时后的核对走现有回执接口，不会再次 add_memory。
 */

const NOW = new Date("2026-11-30T04:00:00.000Z");
const GRAPHITI_URL = "http://127.0.0.1:9/mcp";
const TOKEN = "cdy_mcp_batch_must_drop";
const DYE_BODY = "染料只保留虚构色名。藤黄写在标签上。";
const SEAL_BODY = "封存标签写着「勿动」。这一条会因为授权撤销而失败。";

interface BatchRow {
  botId: string;
  taskId: string;
  outcome: string;
  retryable: boolean;
  reconcile: boolean;
  permissionRevoked: boolean;
  status: number;
  duplicate: boolean;
  unconfirmed: boolean;
  message: string;
  error: string;
  checkHint: string;
  receipt: { submissionId: string; groupId: string; status: string; statusLabel: string } | null;
  import: CodyncImportRecord | null;
}

function thread(botId: string, bot: string, taskId: string, title: string, endedAt: number | string, result: string) {
  return {
    botId,
    bot,
    taskId,
    title,
    status: "done",
    endedAt,
    result,
    token: TOKEN,
  };
}

function readOf(title: string, endedAt: number | string, result: string) {
  return {
    thread: { title, status: "done", endedAt, result, apiKey: "sk-batch-must-drop" },
    lastReply: `${result}这是最后一句。`,
  };
}

const THREADS = [
  thread("bot-paper", "纸样助手", "task-paper-001", "整理纸样柜的结论", CODYNC_SAMPLE_PAPER_COMPLETED_MS, "纸样柜按季节分三层。"),
  thread("bot-ink", "墨线助手", "task-ink-002", "墨线对照的结论", CODYNC_SAMPLE_INK_COMPLETED_MS, "墨线对照只保留虚构色号。"),
  thread("bot-dye", "染料助手", "task-dye-003", "染料标签的结论", "2026-11-30T19:10:00.000Z", DYE_BODY),
  thread("bot-seal", "封存助手", "task-seal-004", "封存标签的结论", "2026-11-30T20:15:00.000Z", SEAL_BODY),
];

const READS: Record<string, unknown> = {
  "bot-paper/task-paper-001": readOf("整理纸样柜的结论", CODYNC_SAMPLE_PAPER_COMPLETED_MS, "纸样柜按季节分三层。"),
  "bot-ink/task-ink-002": readOf("墨线对照的结论", CODYNC_SAMPLE_INK_COMPLETED_MS, "墨线对照只保留虚构色号。"),
  "bot-dye/task-dye-003": readOf("染料标签的结论", "2026-11-30T19:10:00.000Z", DYE_BODY),
  "bot-seal/task-seal-004": readOf("封存标签的结论", "2026-11-30T20:15:00.000Z", SEAL_BODY),
};

function capabilities(botIds: readonly string[]) {
  return {
    you: { level: "read", folders: ["/tmp/studio"] },
    bots: botIds.map((botId) => ({
      botId,
      name: botId,
      agent: "cursor",
      folder: "/tmp/studio",
      projects: [],
      level: "read",
    })),
    agents: [],
    token: TOKEN,
  };
}

function jsonResponse(body: unknown): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId: "sess", body: JSON.stringify(body) };
}

async function fixture() {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "live", groupId: "main", mcpUrl: GRAPHITI_URL, startCommand: [] });
  const trace: string[] = [];
  const memoryCalls: string[] = [];
  const memoryArgs: Array<Record<string, unknown>> = [];
  let allowed = ["bot-paper", "bot-ink", "bot-dye"];
  const caller = {
    transport: "stdio",
    async probe() {
      return { connected: true };
    },
    async capabilities() {
      trace.push("capabilities");
      return capabilities(allowed);
    },
    async listDone() {
      trace.push("list");
      return { threads: THREADS, next: null };
    },
    async read(botId: string, taskId: string) {
      trace.push(`read:${botId}/${taskId}`);
      const raw = READS[`${botId}/${taskId}`];
      if (!raw) {
        const error = new Error("没有这条已完成的任务");
        error.name = "CodyncToolError";
        throw error;
      }
      return raw;
    },
    async launch() {
      throw new Error("批量导入不能派单");
    },
    async wait() {
      throw new Error("批量导入不能等待");
    },
  } as CodyncCaller;
  const transport: McpTransport = {
    async post(_url, body) {
      const message = body as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (message.method === "initialize") {
        return jsonResponse({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-03-26" } });
      }
      if (message.method === "notifications/initialized") {
        return { status: 202, contentType: "application/json", sessionId: "sess", body: "" };
      }
      if (message.method === "tools/call" && message.params?.name === "get_episodes") {
        memoryCalls.push("get_episodes");
        return jsonResponse({ jsonrpc: "2.0", id: message.id, result: { structuredContent: { episodes: [] } } });
      }
      if (message.method === "tools/call" && message.params?.name === "add_memory") {
        memoryCalls.push("add_memory");
        const args = { ...(message.params.arguments ?? {}) };
        memoryArgs.push(args);
        if (String(args.name).includes("染料")) {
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
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
  const receipts = new ReceiptStore(null, () => NOW);
  const imports = new CodyncStore(null);
  const deps: AppDeps = {
    settings,
    logs: new LogBuffer(() => NOW),
    mcp: new McpClient(transport, () => GRAPHITI_URL),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    sample: new SampleMemory(NOW),
    receipts,
    now: () => NOW,
    readLogFile: async () => "",
    codync: caller,
    codyncImports: imports,
  };
  return {
    app: createApp(deps),
    trace,
    memoryCalls,
    memoryArgs,
    imports,
    allowSeal() {
      allowed = [...allowed, "bot-seal"];
    },
    resetTrace() {
      trace.length = 0;
      memoryCalls.length = 0;
      memoryArgs.length = 0;
    },
  };
}

function item(botId: string, taskId: string, name: string, body: string) {
  return { botId, taskId, name, body, source: "text", token: TOKEN };
}

async function postBatch(app: ReturnType<typeof createApp>, body: Record<string, unknown>) {
  return app.request("/api/codync/imports/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function postImport(app: ReturnType<typeof createApp>, body: Record<string, unknown>) {
  return app.request("/api/codync/imports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Codync 批量结论导入", () => {
  it("按顺序走单条导入，混合成功、重复、超时和授权撤销", async () => {
    const env = await fixture();
    const seeded = await postImport(env.app, {
      ...item("bot-ink", "task-ink-002", "墨线对照的结论", "墨线对照只保留虚构色号。"),
      groupId: "studio",
    });
    expect(seeded.status).toBe(200);
    const seededBody = (await seeded.json()) as {
      duplicate: boolean;
      receipt: { submissionId: string; groupId: string };
      import: CodyncImportRecord;
    };
    expect(seededBody.duplicate).toBe(false);
    expect(seededBody.receipt.groupId).toBe("studio");
    expect(isSubmissionId(seededBody.receipt.submissionId)).toBe(true);
    expect(seededBody.import.completedAt).toBe(CODYNC_SAMPLE_INK_COMPLETED_AT);
    env.resetTrace();

    const response = await postBatch(env.app, {
      groupId: "studio",
      groupConfirmed: true,
      items: [
        item("bot-paper", "task-paper-001", "整理纸样柜的结论", "纸样柜按季节分三层。"),
        { ...item("bot-ink", "task-ink-002", "墨线对照的结论", "第二次改过的墨线，不应再写。"), groupId: "main" },
        item("bot-dye", "task-dye-003", "染料标签的结论", DYE_BODY),
        item("bot-seal", "task-seal-004", "封存标签的结论", SEAL_BODY),
      ],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { groupId: string; partial: boolean; summary: string; rows: BatchRow[] };
    expect(body.groupId).toBe("studio");
    expect(body.partial).toBe(true);
    expect(body.summary).toContain("1 条已写入");
    expect(body.summary).toContain("1 条已有回执");
    expect(body.summary).toContain("1 条尚未确认");
    expect(body.summary).toContain("1 条失败");
    expect(body.rows.map((row) => row.outcome)).toEqual(["imported", "duplicate", "unconfirmed", "failed"]);

    const [paper, ink, dye, seal] = body.rows;
    expect(paper?.retryable).toBe(false);
    expect(paper?.receipt?.groupId).toBe("studio");
    expect(paper?.receipt?.status).toBe("queued");
    expect(paper?.import?.botName).toBe("纸样助手");
    expect(paper?.import?.completedAt).toBe(CODYNC_SAMPLE_PAPER_COMPLETED_AT);
    expect(isSubmissionId(paper?.receipt?.submissionId ?? "")).toBe(true);

    expect(ink?.duplicate).toBe(true);
    expect(ink?.retryable).toBe(false);
    expect(ink?.reconcile).toBe(false);
    expect(ink?.receipt?.submissionId).toBe(seededBody.receipt.submissionId);
    expect(ink?.receipt?.groupId).toBe("studio");
    expect(ink?.message).toContain("已经导入过");

    expect(dye?.unconfirmed).toBe(true);
    expect(dye?.retryable).toBe(false);
    expect(dye?.reconcile).toBe(true);
    expect(dye?.receipt?.status).toBe("unconfirmed");
    expect(dye?.receipt?.statusLabel).toBe("暂未确认");
    expect(dye?.receipt?.groupId).toBe("studio");
    expect(dye?.checkHint).toContain("查一下是否已提交");
    expect(dye?.import?.submissionId).toBe(dye?.receipt?.submissionId);

    expect(seal?.permissionRevoked).toBe(true);
    expect(seal?.retryable).toBe(true);
    expect(seal?.reconcile).toBe(false);
    expect(seal?.receipt).toBeNull();
    expect(seal?.import).toBeNull();
    expect(seal?.error).toBe(CODYNC_BOT_REVOKED_MESSAGE);

    expect(env.trace).toEqual([
      "capabilities",
      "read:bot-paper/task-paper-001",
      "list",
      "capabilities",
      "read:bot-dye/task-dye-003",
      "list",
      "capabilities",
    ]);
    expect(env.memoryCalls).toEqual(["add_memory", "add_memory"]);
    expect(env.memoryArgs[0]?.group_id).toBe("studio");
    expect(String(env.memoryArgs[0]?.source_description)).toContain(`submission:${paper?.receipt?.submissionId}`);
    expect(String(env.memoryArgs[0]?.source_description)).toContain("Codync 纸样助手");
    expect(String(env.memoryArgs[1]?.source_description)).toContain(`submission:${dye?.receipt?.submissionId}`);
    expect(env.memoryArgs.some((args) => String(args.episode_body).includes("第二次改过") || String(args.name).includes("封存"))).toBe(
      false,
    );
    expect(JSON.stringify(body)).not.toContain(TOKEN);
    expect(JSON.stringify(body)).not.toContain("sk-batch");
    expect(env.imports.list().map((record) => record.taskId).sort()).toEqual(["task-dye-003", "task-ink-002", "task-paper-001"]);

    const seen = env.memoryCalls.length;
    const retryDenied = await postImport(env.app, {
      ...item("bot-seal", "task-seal-004", "封存标签的结论", SEAL_BODY),
      groupId: "studio",
    });
    expect(retryDenied.status).toBe(403);
    expect(env.memoryCalls).toHaveLength(seen);

    env.allowSeal();
    const afterDenied = env.trace.length;
    const retried = await postImport(env.app, {
      ...item("bot-seal", "task-seal-004", "封存标签的结论", SEAL_BODY),
      groupId: "studio",
    });
    expect(retried.status).toBe(200);
    const retriedBody = (await retried.json()) as { duplicate: boolean; receipt: { groupId: string; submissionId: string } };
    expect(retriedBody.duplicate).toBe(false);
    expect(retriedBody.receipt.groupId).toBe("studio");
    expect(env.memoryCalls).toHaveLength(seen + 1);
    expect(env.trace.slice(afterDenied)).toEqual(["capabilities", "read:bot-seal/task-seal-004", "list"]);

    const again = await postImport(env.app, {
      ...item("bot-dye", "task-dye-003", "染料标签的结论", "不该自动再交一次。"),
      groupId: "studio",
    });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { duplicate: boolean; unconfirmed: boolean; resubmitted: boolean; receipt: { submissionId: string } };
    expect(againBody.duplicate).toBe(true);
    expect(againBody.unconfirmed).toBe(true);
    expect(againBody.resubmitted).toBe(false);
    expect(againBody.receipt.submissionId).toBe(dye?.receipt?.submissionId);
    expect(env.memoryCalls.filter((name) => name === "add_memory")).toHaveLength(seen + 1);

    const checked = await env.app.request(`/api/receipts/${dye?.receipt?.submissionId}/check`, { method: "POST" });
    expect(checked.status).toBe(200);
    const checkedBody = (await checked.json()) as { resubmitted: boolean; receipt: { status: string } };
    expect(checkedBody.resubmitted).toBe(false);
    expect(checkedBody.receipt.status).toBe("unconfirmed");
    expect(env.memoryCalls.filter((name) => name === "add_memory")).toHaveLength(seen + 1);
    expect(env.memoryCalls).toContain("get_episodes");
  });

  it("没有确认分组或超过 10 条时一条都不写", async () => {
    const env = await fixture();
    env.resetTrace();
    const unconfirmed = await postBatch(env.app, {
      groupId: "studio",
      groupConfirmed: false,
      items: [item("bot-paper", "task-paper-001", "整理纸样柜的结论", "纸样柜按季节分三层。")],
    });
    expect(unconfirmed.status).toBe(400);
    expect(JSON.stringify(await unconfirmed.json())).toContain("先确认");

    const blank = await postBatch(env.app, {
      groupId: " ",
      groupConfirmed: true,
      items: [item("bot-paper", "task-paper-001", "整理纸样柜的结论", "纸样柜按季节分三层。")],
    });
    expect(blank.status).toBe(400);

    const tooMany = await postBatch(env.app, {
      groupId: "studio",
      groupConfirmed: true,
      items: Array.from({ length: 11 }, (_, index) => item("bot-paper", `task-${index}`, "标题", "正文")),
    });
    expect(tooMany.status).toBe(400);
    expect(JSON.stringify(await tooMany.json())).toContain("10 条");
    expect(env.trace).toEqual([]);
    expect(env.memoryCalls).toEqual([]);
    expect(env.imports.list()).toEqual([]);
  });
});
