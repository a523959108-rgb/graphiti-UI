import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DISPATCH_SAMPLE_DRAFT,
  SampleCodyncBoard,
  parseTaskDraftFile,
  parseThreadLaunch,
  stripSensitive,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { CodyncCaller, CodyncUnavailable, assertCodyncTool } from "./codyncClient.js";
import { DispatchStore } from "./dispatchStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { RetrievalStore } from "./retrievalStore.js";
import { SettingsStore } from "./settingsStore.js";
import { SampleMemory } from "@graphiti-ui/domain";
import { ToolDeniedError } from "@graphiti-ui/domain";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const REQUEST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REVIEW_REQUEST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FAIL_REQUEST = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const GRAPHITI_URL = "http://127.0.0.1:9/mcp";

interface Script {
  timeout: boolean;
  ids: string[];
  board: SampleCodyncBoard;
  file: string;
}

function scripted(script: Script): CodyncCaller {
  return new CodyncCaller({
    transport: "sample",
    invoke: async (name, args) => {
    if (name === "worker_capabilities") return stripSensitive(script.board.capabilities());
    if (name === "thread_launch") {
      const id = String(args.clientRequestId ?? "");
      script.ids.push(id);
      const saved = await readFile(script.file, "utf8");
      if (!saved.includes(id)) throw new Error("超时前没有把 clientRequestId 落盘");
      if (script.timeout) {
        script.timeout = false;
        script.board.launch(args);
        const error = new Error("The operation was aborted due to timeout");
        error.name = "TimeoutError";
        throw error;
      }
      return stripSensitive(script.board.launch(args));
    }
    if (name === "thread_wait") return stripSensitive(script.board.wait(String(args.botId ?? ""), String(args.taskId ?? "")));
    if (name === "thread_read") return stripSensitive(script.board.read(String(args.botId ?? ""), String(args.taskId ?? "")));
    if (name === "thread_list") return stripSensitive(script.board.listDone());
    throw new ToolDeniedError(name);
  },
  });
}

function refusingTransport(calls: string[], urls: string[]): McpTransport {
  return {
    async post(url, body) {
      urls.push(url);
      const message = body as { method?: string; params?: { name?: string } };
      calls.push(message.method === "tools/call" ? message.params?.name ?? "tools/call" : message.method ?? "unknown");
      if (new URL(url).port === "8765") throw new Error("假 Graphiti 不应使用 8765 端口");
      throw new Error("样例测试不应连接 MCP");
    },
  };
}

async function harness(options: { mode?: "sample" | "live"; timeout?: boolean; caller?: CodyncCaller } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "graphiti-dispatch-"));
  const file = path.join(dir, "dispatch-runs.json");
  const settings = new SettingsStore(null);
  await settings.save({
    mode: options.mode ?? "sample",
    groupId: "main",
    mcpUrl: GRAPHITI_URL,
    startCommand: [],
  });
  const calls: string[] = [];
  const urls: string[] = [];
  const script: Script = {
    timeout: options.timeout ?? false,
    ids: [],
    board: new SampleCodyncBoard(),
    file,
  };
  const caller = options.caller ?? scripted(script);
  const logs = new LogBuffer(() => NOW);
  const sample = new SampleMemory(NOW);
  const receipts = new ReceiptStore(path.join(dir, "receipts.json"), () => NOW);
  const retrievalTests = new RetrievalStore(path.join(dir, "retrieval-tests.json"), () => NOW);
  const dispatch = new DispatchStore(file, () => NOW);
  await dispatch.load();
  const deps: AppDeps = {
    settings,
    logs,
    mcp: new McpClient(refusingTransport(calls, urls), () => GRAPHITI_URL),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    sample,
    receipts,
    retrievalTests,
    dispatch,
    codyncFor: () => caller,
    readTaskDrafts: async () => ({ drafts: null, gap: null }),
    now: () => NOW,
    readLogFile: async () => "",
  };
  return { app: createApp(deps), dir, file, script, calls, urls, sample, dispatch, receipts };
}

async function post(app: ReturnType<typeof createApp>, pathName: string, body: Record<string, unknown> = {}) {
  return app.request(pathName, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("派单集成", () => {
  it("超时后沿用同一个 clientRequestId，跟踪、换 Bot 评审、回写并命中检索", async () => {
    const first = await harness({ timeout: true });
    const board = await first.app.request("/api/dispatch");
    const listed = (await board.json()) as {
      message: string;
      draftSource: string;
      gaps: string[];
      capabilities: { bots: Array<{ botId: string }> };
    };
    expect(listed.message).toContain("样例");
    expect(listed.draftSource).toBe("contract-sample");
    expect(listed.gaps.join("\n")).toContain("task-prep.json");
    expect(listed.gaps.join("\n")).toContain("集成诊断");
    expect(listed.gaps.join("\n")).not.toContain("交接单");
    expect(listed.capabilities.bots.map((bot) => bot.botId)).toEqual(["bot-cursor", "bot-codex"]);
    expect(JSON.stringify(listed)).not.toContain("cdy_mcp_sample_must_drop");
    expect(JSON.stringify(listed)).not.toContain("sk-samplemustdrop");

    const timed = await post(first.app, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      clientRequestId: REQUEST,
    });
    expect(timed.status).toBe(504);
    const timedBody = (await timed.json()) as { run: { status: string; taskId: string | null; clientRequestId: string } };
    expect(timedBody.run.status).toBe("launching");
    expect(timedBody.run.taskId).toBeNull();
    expect(timedBody.run.clientRequestId).toBe(REQUEST);
    expect(first.script.ids).toEqual([REQUEST]);

    const again = await post(first.app, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      clientRequestId: REQUEST,
    });
    expect(again.status).toBe(200);
    const launched = (await again.json()) as {
      run: { id: string; taskId: string; replayed: boolean; clientRequestId: string; statusLabel: string };
      handoff: { id: string; implementation: { taskId: string } | null };
    };
    expect(launched.run.replayed).toBe(true);
    expect(launched.run.clientRequestId).toBe(REQUEST);
    expect(launched.run.statusLabel).toBe("排队");
    expect(launched.handoff.implementation?.taskId).toBe(launched.run.taskId);
    expect(first.script.ids).toEqual([REQUEST, REQUEST]);
    expect(first.script.board.toJSON().threads).toHaveLength(1);

    const info = await stat(first.file);
    expect(info.mode & 0o777).toBe(0o600);
    const dirty = JSON.parse(await readFile(first.file, "utf8")) as { token?: string; runs: unknown[] };
    dirty.token = "cdy_mcp_sample_must_drop";
    await writeFile(first.file, JSON.stringify(dirty));
    const reloaded = new DispatchStore(first.file, () => NOW);
    await reloaded.load();
    const resumed = createApp({
      settings: (await sampleSettings()),
      logs: new LogBuffer(() => NOW),
      mcp: new McpClient(refusingTransport(first.calls, first.urls), () => GRAPHITI_URL),
      probe: async () => ({ listening: false, pid: null, command: null }),
      fetchHealth: async () => ({ ok: true, detail: "healthy" }),
      processes: new ProcessControl(),
      sample: first.sample,
      receipts: first.receipts,
      retrievalTests: new RetrievalStore(null, () => NOW),
      dispatch: reloaded,
      codyncFor: () => scripted(first.script),
      readTaskDrafts: async () => ({ drafts: null, gap: null }),
      now: () => NOW,
      readLogFile: async () => "",
    });
    const runId = launched.run.id;
    const working = await post(resumed, `/api/dispatch/runs/${runId}/wait`);
    expect(working.status).toBe(200);
    expect(((await working.json()) as { run: { statusLabel: string } }).run.statusLabel).toBe("执行");
    const approval = await post(resumed, `/api/dispatch/runs/${runId}/wait`);
    const approvalBody = (await approval.json()) as { approvalNote: string | null; run: { statusLabel: string } };
    expect(approvalBody.run.statusLabel).toBe("等待你审批");
    expect(approvalBody.approvalNote).toContain("Codync");
    const done = await post(resumed, `/api/dispatch/runs/${runId}/wait`);
    const doneBody = (await done.json()) as {
      run: { conclusion: string };
      handoff: { id: string; implementationConclusion: string; implementation: { taskId: string } };
    };
    expect(doneBody.run.conclusion).toBe("冬季样衣应放在最上层，标签写着「冬」。");
    expect(doneBody.handoff.implementationConclusion).toBe(doneBody.run.conclusion);
    expect(doneBody.run.conclusion).not.toContain("最后一句");
    const stored = await readFile(first.file, "utf8");
    expect(stored).not.toContain("cdy_mcp_sample_must_drop");
    expect(stored).toContain(doneBody.handoff.implementation.taskId);

    const review = await post(resumed, `/api/dispatch/handoffs/${doneBody.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      clientRequestId: REVIEW_REQUEST,
    });
    expect(review.status).toBe(200);
    const reviewBody = (await review.json()) as {
      run: { id: string; target: { botId: string } };
      handoff: { implementation: { taskId: string }; review: { taskId: string; botId: string } | null };
    };
    expect(reviewBody.run.target.botId).toBe("bot-codex");
    await post(resumed, `/api/dispatch/runs/${reviewBody.run.id}/wait`);
    const reviewed = await post(resumed, `/api/dispatch/runs/${reviewBody.run.id}/wait`);
    const reviewedBody = (await reviewed.json()) as {
      handoff: {
        implementation: { taskId: string; botId: string };
        review: { taskId: string; botId: string };
        reviewConclusion: string;
      };
    };
    expect(reviewedBody.handoff.implementation.taskId).toBe(doneBody.handoff.implementation.taskId);
    expect(reviewedBody.handoff.implementation.botId).toBe("bot-cursor");
    expect(reviewedBody.handoff.review.botId).toBe("bot-codex");
    expect(reviewedBody.handoff.reviewConclusion).toContain("同意");

    const before = first.sample.episodes.length;
    const adopted = await post(resumed, `/api/dispatch/handoffs/${doneBody.handoff.id}/adopt`, {
      decision: "冬季样衣放在最上层，标签写着「冬」。",
      rationale: "实现和评审一致。",
      scope: "北窗纸样柜",
    });
    expect(adopted.status).toBe(200);
    const adoptedBody = (await adopted.json()) as {
      receipt: { status: string; submissionId: string; groupId: string };
      retrieval: { outcome: string; rank: number };
      handoff: { adopted: { submissionId: string } };
    };
    expect(adoptedBody.receipt.status).toBe("matched");
    expect(adoptedBody.receipt.groupId).toBe("dispatch-north");
    expect(adoptedBody.retrieval.outcome).toBe("hit");
    expect(adoptedBody.retrieval.rank).toBe(1);
    const episode = first.sample.episodes.find((item) => item.group_id === "dispatch-north");
    expect(episode?.source_description.startsWith(`submission:${adoptedBody.receipt.submissionId}`)).toBe(true);
    expect(episode?.content).toContain(reviewedBody.handoff.implementation.taskId);
    expect(episode?.content).toContain(reviewedBody.handoff.review.taskId);
    expect(first.sample.episodes.length).toBe(before + 1);
    expect(first.calls).toEqual([]);
    expect(first.urls).not.toContain(expect.stringContaining("8765"));

    const duplicate = await post(resumed, `/api/dispatch/handoffs/${doneBody.handoff.id}/adopt`, {
      decision: "不应再写一次",
      rationale: "重复",
      scope: "北窗",
    });
    expect(duplicate.status).toBe(200);
    expect(((await duplicate.json()) as { duplicate: boolean }).duplicate).toBe(true);
    expect(first.sample.episodes.length).toBe(before + 1);
  });

  it("评审失败时仍保留实现任务", async () => {
    const { app } = await harness();
    const launched = await post(app, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      clientRequestId: REQUEST,
    });
    const launchedBody = (await launched.json()) as { run: { id: string }; handoff: { id: string } };
    const runId = launchedBody.run.id;
    const handoffId = launchedBody.handoff.id;
    await post(app, `/api/dispatch/runs/${runId}/wait`);
    await post(app, `/api/dispatch/runs/${runId}/wait`);
    await post(app, `/api/dispatch/runs/${runId}/wait`);
    const review = await post(app, `/api/dispatch/handoffs/${handoffId}/review`, {
      botId: "bot-codex",
      clientRequestId: FAIL_REQUEST,
      simulateFailure: true,
    });
    const reviewRun = ((await review.json()) as { run: { id: string } }).run.id;
    await post(app, `/api/dispatch/runs/${reviewRun}/wait`);
    const failed = await post(app, `/api/dispatch/runs/${reviewRun}/wait`);
    const body = (await failed.json()) as {
      run: { statusLabel: string };
      handoff: { implementation: { taskId: string }; review: { taskId: string }; reviewFailure: string };
    };
    expect(body.run.statusLabel).toBe("失败");
    expect(body.handoff.reviewFailure).toContain("评审没有完成");
    expect(body.handoff.implementation.taskId).toBeTruthy();
    expect(body.handoff.review.taskId).not.toBe(body.handoff.implementation.taskId);
  });

  it("实时模式连不上 Codync 时返回未连接，不用样例装成已连接", async () => {
    const caller = new CodyncCaller({
      transport: "stdio",
      invoke: async () => {
        throw new CodyncUnavailable("Codync 未连接");
      },
    });
    const { app, calls } = await harness({ mode: "live", caller });
    const listed = await app.request("/api/dispatch");
    const body = (await listed.json()) as { connected: boolean; message: string; error?: string };
    expect(listed.status).toBe(200);
    expect(body.connected).toBe(false);
    expect(body.message).toBe("Codync 未连接");
    expect(JSON.stringify(body)).not.toContain("已连接");
    const denied = await post(app, "/api/dispatch/launch", { draftId: DISPATCH_SAMPLE_DRAFT.id, botId: "bot-cursor" });
    expect(denied.status).toBe(503);
    expect(await denied.json()).toEqual({ error: "Codync 未连接" });
    expect(calls).toEqual([]);
  });

  it("拒绝派单以外的 Codync 工具，非回环地址不会被当成已连接", async () => {
    expect(() => assertCodyncTool("thread_send")).toThrow(ToolDeniedError);
    expect(() => assertCodyncTool("thread_steer")).toThrow(ToolDeniedError);
    expect(() => assertCodyncTool("thread_interrupt")).toThrow(ToolDeniedError);
    expect(() => assertCodyncTool("routine_run")).toThrow(ToolDeniedError);
    expect(() => assertCodyncTool("workflow_run")).toThrow(ToolDeniedError);
    expect(assertCodyncTool("thread_launch")).toBe("thread_launch");
    const secret = "cdy_mcp_secretvalue";
    let fetched = false;
    const caller = new CodyncCaller({
      env: { CODYNC_MCP_URL: "http://example.com/mcp", CODYNC_MCP_TOKEN: secret },
      fetchImpl: (async () => {
        fetched = true;
        throw new Error(secret);
      }) as typeof fetch,
    });
    await expect(caller.capabilities()).rejects.toThrow(/回环/);
    expect(fetched).toBe(false);
    try {
      await caller.capabilities();
    } catch (error) {
      expect(error instanceof Error ? error.message : "").not.toContain(secret);
    }
    expect(parseThreadLaunch({ thread: { botId: "bot-cursor", taskId: "task-1" }, status: "waiting", replayed: false, token: secret }).taskId).toBe(
      "task-1",
    );
  });

  it("任务准备草稿的 Bot ID 和目录可以派单", () => {
    const drafts = parseTaskDraftFile({
      version: 1,
      drafts: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          projectId: "22222222-2222-4222-8222-222222222222",
          projectName: "北窗控制台",
          groupId: "task-north",
          codyncBot: "纸样 Cursor",
          botId: "bot-cursor",
          workdir: "/Users/demo/paper-studio",
          goal: "写一条决定",
          acceptance: "能检索到",
          constraints: "只用勾选的事实",
          facts: [],
        },
      ],
    });
    expect(drafts[0]?.botId).toBe("bot-cursor");
    expect(drafts[0]?.botName).toBe("纸样 Cursor");
    expect(drafts[0]?.folder).toBe("/Users/demo/paper-studio");
    expect(drafts[0]?.groupId).toBe("task-north");
  });
});

async function sampleSettings(): Promise<SettingsStore> {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample", groupId: "main", mcpUrl: GRAPHITI_URL, startCommand: [] });
  return settings;
}
