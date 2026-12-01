import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DISPATCH_SAMPLE_DRAFT,
  SampleCodyncBoard,
  buildAdoptedMemory,
  parseTaskDraftFile,
  parseThreadLaunch,
  stampSourceDescription,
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
  return { app: createApp(deps), deps, dir, file, script, calls, urls, sample, dispatch, receipts };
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
    expect(listed.gaps).toHaveLength(1);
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

  it("写入已经落图但回执还没记下时，批准沿用预留的 submissionId，不再提交一次", async () => {
    const env = await readyForAdopt();
    const reserved = "dddddddd-dddd-4ddd-8ddd-dddddddddd42";
    const handoff = env.dispatch.book.getHandoff(env.handoffId);
    if (!handoff) throw new Error("没有交接");
    const decision = "冬季样衣放在最上层，标签写着「冬」。";
    const memory = buildAdoptedMemory({
      decision,
      rationale: "实现和评审一致。",
      scope: "北窗纸样柜",
      implementation: handoff.implementation,
      review: handoff.review,
    });
    env.sample.add({
      name: memory.name,
      body: memory.body,
      groupId: handoff.draft.groupId,
      source: "text",
      sourceDescription: stampSourceDescription(memory.sourceDescription, reserved),
      now: NOW,
    });
    env.dispatch.book.reserveSubmission(env.handoffId, reserved);
    await env.dispatch.save();
    const before = env.sample.episodes.filter((episode) => episode.group_id === "dispatch-north");
    const adopted = await post(env.app, `/api/dispatch/handoffs/${env.handoffId}/adopt`, {
      decision,
      rationale: "实现和评审一致。",
      scope: "北窗纸样柜",
    });
    expect(adopted.status).toBe(200);
    const body = (await adopted.json()) as {
      duplicate: boolean;
      resubmitted: boolean;
      receipt: { submissionId: string; status: string; groupId: string };
      retrieval: { outcome: string };
    };
    expect(body.duplicate).toBe(false);
    expect(body.resubmitted).toBe(false);
    expect(body.receipt.submissionId).toBe(reserved);
    expect(body.receipt.status).toBe("matched");
    expect(body.receipt.groupId).toBe("dispatch-north");
    expect(body.retrieval.outcome).toBe("hit");
    const after = env.sample.episodes.filter((episode) => episode.group_id === "dispatch-north");
    expect(after).toHaveLength(before.length);
    expect(env.sample.episodes.some((episode) => episode.group_id !== "dispatch-north" && episode.source_description.includes(reserved))).toBe(
      false,
    );
    const again = await post(env.app, `/api/dispatch/handoffs/${env.handoffId}/adopt`, {
      decision: "不应再写一次",
      rationale: "重复",
      scope: "北窗",
    });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { duplicate: boolean; resubmitted: boolean; receipt: { submissionId: string } };
    expect(againBody.duplicate).toBe(true);
    expect(againBody.resubmitted).toBe(false);
    expect(againBody.receipt.submissionId).toBe(reserved);
    expect(env.sample.episodes.filter((episode) => episode.group_id === "dispatch-north")).toHaveLength(before.length);
    expect(env.calls).toEqual([]);
  });

  it("写入超时后核对保持原 submissionId，已经写入或尚未写入都不会再提交", async () => {
    const landed = await readyForAdopt();
    let landedAdds = 0;
    const landedAdd = landed.sample.add.bind(landed.sample);
    landed.sample.add = (input) => {
      landedAdds += 1;
      landedAdd(input);
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    };
    const recovered = await post(landed.app, `/api/dispatch/handoffs/${landed.handoffId}/adopt`, {
      decision: "冬季样衣放在最上层，标签写着「冬」。",
      rationale: "超时前已经写入。",
      scope: "北窗纸样柜",
    });
    expect(recovered.status).toBe(200);
    const recoveredBody = (await recovered.json()) as {
      resubmitted: boolean;
      unconfirmed: boolean;
      message: string;
      receipt: { submissionId: string; status: string };
    };
    expect(recoveredBody.resubmitted).toBe(false);
    expect(recoveredBody.unconfirmed).toBe(false);
    expect(recoveredBody.receipt.status).toBe("matched");
    expect(recoveredBody.message).toContain("没有再次写入");
    const landedId = recoveredBody.receipt.submissionId;
    const landedCheck = await landed.app.request(`/api/receipts/${landedId}/check`, { method: "POST" });
    const landedChecked = (await landedCheck.json()) as { resubmitted: boolean; receipt: { submissionId: string; status: string } };
    expect(landedChecked.resubmitted).toBe(false);
    expect(landedChecked.receipt.submissionId).toBe(landedId);
    expect(landedChecked.receipt.status).toBe("matched");
    const landedAgain = await post(landed.app, `/api/dispatch/handoffs/${landed.handoffId}/adopt`, {
      decision: "不应再写一次",
      rationale: "重复",
      scope: "北窗",
    });
    expect(landedAgain.status).toBe(200);
    expect(((await landedAgain.json()) as { duplicate: boolean; resubmitted: boolean; receipt: { submissionId: string } }).receipt.submissionId).toBe(
      landedId,
    );
    expect(landedAdds).toBe(1);
    expect(landed.sample.episodes.filter((episode) => episode.source_description.includes(landedId))).toHaveLength(1);

    const missed = await readyForAdopt();
    let missedAdds = 0;
    const missedAdd = missed.sample.add.bind(missed.sample);
    missed.sample.add = () => {
      missedAdds += 1;
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    };
    const timed = await post(missed.app, `/api/dispatch/handoffs/${missed.handoffId}/adopt`, {
      decision: "冬季样衣放在最上层，标签写着「冬」。",
      rationale: "超时前没有写入。",
      scope: "北窗纸样柜",
    });
    expect(timed.status).toBe(504);
    const timedBody = (await timed.json()) as {
      unconfirmed: boolean;
      resubmitted: boolean;
      error: string;
      checkHint: string;
      receipt: { submissionId: string; status: string };
    };
    expect(timedBody.unconfirmed).toBe(true);
    expect(timedBody.resubmitted).toBe(false);
    expect(timedBody.checkHint).toBe("查一下是否已提交");
    expect(timedBody.error).toContain("不会自动重新提交");
    expect(timedBody.receipt.status).toBe("unconfirmed");
    const missedId = timedBody.receipt.submissionId;
    const still = await missed.app.request(`/api/receipts/${missedId}/check`, { method: "POST" });
    expect(((await still.json()) as { resubmitted: boolean; receipt: { status: string; submissionId: string } }).receipt).toMatchObject({
      status: "unconfirmed",
      submissionId: missedId,
    });
    const stored = new DispatchStore(missed.file, () => NOW);
    await stored.load();
    expect(stored.book.getHandoff(missed.handoffId)?.reservedSubmissionId).toBe(missedId);
    expect(stored.book.getHandoff(missed.handoffId)?.adopted?.submissionId).toBe(missedId);
    const memory = buildAdoptedMemory({
      decision: "冬季样衣放在最上层，标签写着「冬」。",
      rationale: "超时前没有写入。",
      scope: "北窗纸样柜",
      implementation: missed.dispatch.book.getHandoff(missed.handoffId)?.implementation ?? null,
      review: missed.dispatch.book.getHandoff(missed.handoffId)?.review ?? null,
    });
    missedAdd({
      name: memory.name,
      body: memory.body,
      groupId: "dispatch-north",
      source: "text",
      sourceDescription: stampSourceDescription(memory.sourceDescription, missedId),
      now: NOW,
    });
    const found = await missed.app.request(`/api/receipts/${missedId}/check`, { method: "POST" });
    const foundBody = (await found.json()) as { resubmitted: boolean; receipt: { submissionId: string; status: string } };
    expect(foundBody.resubmitted).toBe(false);
    expect(foundBody.receipt.submissionId).toBe(missedId);
    expect(foundBody.receipt.status).toBe("matched");
    const retry = await post(missed.app, `/api/dispatch/handoffs/${missed.handoffId}/adopt`, {
      decision: "不应再写一次",
      rationale: "重复",
      scope: "北窗",
    });
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as { duplicate: boolean; resubmitted: boolean; receipt: { submissionId: string; status: string } };
    expect(retryBody.duplicate).toBe(true);
    expect(retryBody.resubmitted).toBe(false);
    expect(retryBody.receipt.submissionId).toBe(missedId);
    expect(retryBody.receipt.status).toBe("matched");
    expect(missedAdds).toBe(1);
    expect(missed.sample.episodes.filter((episode) => episode.source_description.includes(missedId))).toHaveLength(1);
    expect(missed.calls).toEqual([]);
  });

  it("并发确认只写一次，并保留首份决策", async () => {
    const env = await readyForAdopt();
    const url = `/api/dispatch/handoffs/${env.handoffId}/adopt`;
    const form = { decision: "按原方案入库", rationale: "评审通过", scope: "北窗" };
    const first = post(env.app, url, form);
    const second = post(env.app, url, { ...form, decision: "不要覆盖原方案" });
    const responses = await Promise.all([first, second]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const results = await Promise.all(responses.map(async (response) => await response.json() as {
      receipt: { submissionId: string };
      handoff: { adopted: { decision: string } };
    }));
    expect(results[1]?.receipt.submissionId).toBe(results[0]?.receipt.submissionId);
    const id = results[0]?.receipt.submissionId;
    expect(id).toBeTruthy();
    expect(results[1]?.handoff.adopted.decision).toBe(form.decision);
    expect(env.sample.episodes.filter((episode) => id && episode.source_description.includes(id))).toHaveLength(1);
  });

  it("重启遇到已落盘但尚无回执或片段的回写，只核对原提交", async () => {
    const env = await readyForAdopt();
    env.dispatch.book.recordAdopted(env.handoffId, {
      submissionId: "dddddddd-dddd-4ddd-8ddd-dddddddddd43",
      decision: "原来的决策",
      rationale: "已确认",
      scope: "北窗",
      receiptStatus: "unconfirmed",
      retrievalCaseId: null,
      retrievalOutcome: null,
      factUuid: null,
    });
    await env.dispatch.save();
    const dispatch = new DispatchStore(env.file, () => NOW);
    await dispatch.load();
    const receipts = new ReceiptStore(path.join(env.dir, "receipts.json"), () => NOW);
    await receipts.load();
    const app = createApp({ ...env.deps, dispatch, receipts });
    const before = env.sample.episodes.length;
    const res = await post(app, `/api/dispatch/handoffs/${env.handoffId}/adopt`);
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({
      duplicate: true,
      resubmitted: false,
      receipt: { submissionId: "dddddddd-dddd-4ddd-8ddd-dddddddddd43", status: "unconfirmed", name: "原来的决策" },
    });
    expect(env.sample.episodes).toHaveLength(before);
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

async function readyForAdopt() {
  const env = await harness();
  const launched = await post(env.app, "/api/dispatch/launch", {
    draftId: DISPATCH_SAMPLE_DRAFT.id,
    botId: "bot-cursor",
    folder: DISPATCH_SAMPLE_DRAFT.folder,
    clientRequestId: REQUEST,
  });
  const launchedBody = (await launched.json()) as { run: { id: string }; handoff: { id: string } };
  await post(env.app, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
  await post(env.app, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
  await post(env.app, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
  const review = await post(env.app, `/api/dispatch/handoffs/${launchedBody.handoff.id}/review`, {
    botId: "bot-codex",
    folder: DISPATCH_SAMPLE_DRAFT.folder,
    clientRequestId: REVIEW_REQUEST,
  });
  const reviewRun = ((await review.json()) as { run: { id: string } }).run.id;
  await post(env.app, `/api/dispatch/runs/${reviewRun}/wait`);
  await post(env.app, `/api/dispatch/runs/${reviewRun}/wait`);
  return { ...env, handoffId: launchedBody.handoff.id };
}

describe("派单并发和失败恢复", () => {
  it("同一 clientRequestId 的确认与重试入口不会同时调用 thread_launch", async () => {
    const board = new SampleCodyncBoard();
    const ids: string[] = [];
    let started = 0;
    let capabilities = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let file = "";
    let armed = false;
    const caller = new CodyncCaller({
      transport: "sample",
      invoke: async (name, args) => {
        if (name === "worker_capabilities") {
          capabilities += 1;
          return stripSensitive(board.capabilities());
        }
        if (name === "thread_wait") return stripSensitive(board.wait(String(args.botId ?? ""), String(args.taskId ?? "")));
        if (name === "thread_read") return stripSensitive(board.read(String(args.botId ?? ""), String(args.taskId ?? "")));
        if (name === "thread_launch") {
          const id = String(args.clientRequestId ?? "");
          const saved = await readFile(file, "utf8");
          if (!saved.includes(id)) throw new Error("超时前没有把 clientRequestId 落盘");
          if (!armed) {
            armed = true;
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          ids.push(id);
          started += 1;
          await gate;
          return stripSensitive(board.launch(args));
        }
        throw new ToolDeniedError(name);
      },
    });
    const env = await harness({ caller });
    file = env.file;
    const timed = await post(env.app, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      approval: "ask",
      clientRequestId: REQUEST,
    });
    expect(timed.status).toBe(504);
    const timedBody = (await timed.json()) as { run: { id: string; taskId: string | null; clientRequestId: string } };
    expect(timedBody.run.taskId).toBeNull();
    expect(timedBody.run.clientRequestId).toBe(REQUEST);
    expect(started).toBe(0);

    const pending = Promise.all([
      post(env.app, "/api/dispatch/launch", {
        draftId: DISPATCH_SAMPLE_DRAFT.id,
        botId: "bot-cursor",
        folder: DISPATCH_SAMPLE_DRAFT.folder,
        approval: "ask",
        clientRequestId: REQUEST,
      }),
      post(env.app, `/api/dispatch/runs/${timedBody.run.id}/launch`),
    ]);
    try {
      await vi.waitFor(() => expect(started).toBe(1));
      await vi.waitFor(() => expect(capabilities).toBeGreaterThanOrEqual(2));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(started).toBe(1);
      expect(ids).toEqual([REQUEST]);
    } finally {
      release();
    }
    const [again, relaunched] = await pending;
    expect(again.status).toBe(200);
    expect(relaunched.status).toBe(200);
    const againBody = (await again.json()) as { run: { id: string; taskId: string; clientRequestId: string } };
    const relaunchedBody = (await relaunched.json()) as { run: { id: string; taskId: string; clientRequestId: string } };
    expect(againBody.run.id).toBe(timedBody.run.id);
    expect(relaunchedBody.run.id).toBe(timedBody.run.id);
    expect(againBody.run.taskId).toBe(relaunchedBody.run.taskId);
    expect(againBody.run.clientRequestId).toBe(REQUEST);
    expect(board.toJSON().threads).toHaveLength(1);

    const quiet = await Promise.all([
      post(env.app, "/api/dispatch/launch", {
        draftId: DISPATCH_SAMPLE_DRAFT.id,
        botId: "bot-cursor",
        clientRequestId: REQUEST,
      }),
      post(env.app, `/api/dispatch/runs/${timedBody.run.id}/launch`),
      post(env.app, "/api/dispatch/launch", {
        draftId: DISPATCH_SAMPLE_DRAFT.id,
        botId: "bot-cursor",
        clientRequestId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      }),
    ]);
    expect(quiet.map((item) => item.status)).toEqual([200, 200, 200]);
    expect(started).toBe(1);
    expect(board.toJSON().threads).toHaveLength(1);
    for (const response of quiet) {
      const body = (await response.json()) as { run: { taskId: string; clientRequestId: string } };
      expect(body.run.taskId).toBe(againBody.run.taskId);
      expect(body.run.clientRequestId).toBe(REQUEST);
    }
  });

  it("并发的两个新编号在未确认前只 launch 一次", async () => {
    const board = new SampleCodyncBoard();
    const ids: string[] = [];
    let started = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const caller = new CodyncCaller({
      transport: "sample",
      invoke: async (name, args) => {
        if (name === "worker_capabilities") return stripSensitive(board.capabilities());
        if (name === "thread_launch") {
          ids.push(String(args.clientRequestId ?? ""));
          started += 1;
          await gate;
          return stripSensitive(board.launch(args));
        }
        throw new ToolDeniedError(name);
      },
    });
    const env = await harness({ caller });
    const pending = Promise.all([
      post(env.app, "/api/dispatch/launch", {
        draftId: DISPATCH_SAMPLE_DRAFT.id,
        botId: "bot-cursor",
        folder: DISPATCH_SAMPLE_DRAFT.folder,
        approval: "ask",
        clientRequestId: REQUEST,
      }),
      post(env.app, "/api/dispatch/launch", {
        draftId: DISPATCH_SAMPLE_DRAFT.id,
        botId: "bot-cursor",
        folder: DISPATCH_SAMPLE_DRAFT.folder,
        approval: "auto",
        clientRequestId: other,
        fresh: true,
      }),
    ]);
    try {
      await vi.waitFor(() => expect(started).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(started).toBe(1);
      expect(ids).toHaveLength(1);
    } finally {
      release();
    }
    const [left, right] = await pending;
    expect(left.status).toBe(200);
    expect(right.status).toBe(200);
    const leftBody = (await left.json()) as { run: { id: string; clientRequestId: string; taskId: string; target: { approval: string } } };
    const rightBody = (await right.json()) as { run: { id: string; clientRequestId: string; taskId: string } };
    expect(rightBody.run.id).toBe(leftBody.run.id);
    expect(rightBody.run.taskId).toBe(leftBody.run.taskId);
    expect(leftBody.run.clientRequestId).toBe(ids[0]);
    expect(rightBody.run.clientRequestId).toBe(ids[0]);
    expect(board.toJSON().threads).toHaveLength(1);
    expect(leftBody.run.target.approval === "ask" || leftBody.run.target.approval === "auto").toBe(true);
  });

  it("评审超时后重开沿用原来的 pending run，已保存 taskId 只继续跟踪", async () => {
    const board = new SampleCodyncBoard();
    const ids: string[] = [];
    let reviewAttempts = 0;
    let file = "";
    const caller = new CodyncCaller({
      transport: "sample",
      invoke: async (name, args) => {
        if (name === "worker_capabilities") return stripSensitive(board.capabilities());
        if (name === "thread_wait") return stripSensitive(board.wait(String(args.botId ?? ""), String(args.taskId ?? "")));
        if (name === "thread_read") return stripSensitive(board.read(String(args.botId ?? ""), String(args.taskId ?? "")));
        if (name === "thread_launch") {
          const id = String(args.clientRequestId ?? "");
          ids.push(id);
          const saved = await readFile(file, "utf8");
          if (!saved.includes(id)) throw new Error("超时前没有把 clientRequestId 落盘");
          if (id === REVIEW_REQUEST && reviewAttempts === 0) {
            reviewAttempts += 1;
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          return stripSensitive(board.launch(args));
        }
        throw new ToolDeniedError(name);
      },
    });
    const env = await harness({ caller });
    file = env.file;
    const launched = await post(env.app, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      approval: "auto",
      clientRequestId: REQUEST,
    });
    expect(launched.status).toBe(200);
    const launchedBody = (await launched.json()) as {
      run: { id: string; taskId: string; target: { approval: string } };
      handoff: { id: string };
    };
    expect(launchedBody.run.target.approval).toBe("auto");
    await post(env.app, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
    await post(env.app, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
    const done = await post(env.app, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
    expect(done.status).toBe(200);

    const stored = new DispatchStore(env.file, () => NOW);
    await stored.load();
    const reopened = createApp({ ...env.deps, dispatch: stored, codyncFor: () => caller });
    const before = ids.length;
    const resumed = await post(reopened, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      clientRequestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });
    expect(resumed.status).toBe(200);
    const resumedBody = (await resumed.json()) as { run: { id: string; taskId: string; clientRequestId: string } };
    expect(resumedBody.run.id).toBe(launchedBody.run.id);
    expect(resumedBody.run.taskId).toBe(launchedBody.run.taskId);
    expect(resumedBody.run.clientRequestId).toBe(REQUEST);
    expect(ids).toHaveLength(before);
    const tracked = await post(reopened, `/api/dispatch/runs/${launchedBody.run.id}/wait`);
    expect(tracked.status).toBe(200);
    expect(((await tracked.json()) as { run: { taskId: string } }).run.taskId).toBe(launchedBody.run.taskId);

    const timed = await post(reopened, `/api/dispatch/handoffs/${launchedBody.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      approval: "ask",
      clientRequestId: REVIEW_REQUEST,
    });
    expect(timed.status).toBe(504);
    const timedBody = (await timed.json()) as { run: { id: string; taskId: string | null; clientRequestId: string }; unconfirmed: boolean };
    expect(timedBody.unconfirmed).toBe(true);
    expect(timedBody.run.taskId).toBeNull();
    expect(timedBody.run.clientRequestId).toBe(REVIEW_REQUEST);
    const persisted = JSON.parse(await readFile(env.file, "utf8")) as { runs: Array<{ id: string; clientRequestId: string; taskId: string | null; status: string }> };
    const pendingRun = persisted.runs.find((item) => item.id === timedBody.run.id);
    expect(pendingRun?.status).toBe("launching");
    expect(pendingRun?.taskId).toBeNull();
    expect(pendingRun?.clientRequestId).toBe(REVIEW_REQUEST);

    const restored = new DispatchStore(env.file, () => NOW);
    await restored.load();
    const recovered = createApp({ ...env.deps, dispatch: restored, codyncFor: () => caller });
    const other = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const review = await post(recovered, `/api/dispatch/handoffs/${launchedBody.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      approval: "ask",
      clientRequestId: other,
    });
    expect(review.status).toBe(200);
    const reviewBody = (await review.json()) as { run: { id: string; taskId: string; clientRequestId: string; target: { approval: string } } };
    expect(reviewBody.run.id).toBe(timedBody.run.id);
    expect(reviewBody.run.clientRequestId).toBe(REVIEW_REQUEST);
    expect(reviewBody.run.target.approval).toBe("ask");
    expect(ids.filter((id) => id === REVIEW_REQUEST)).toEqual([REVIEW_REQUEST, REVIEW_REQUEST]);
    expect(ids).not.toContain(other);
    expect(board.toJSON().threads).toHaveLength(2);

    const freshId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const fresh = await post(recovered, "/api/dispatch/launch", {
      draftId: DISPATCH_SAMPLE_DRAFT.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_DRAFT.folder,
      approval: "auto",
      clientRequestId: freshId,
      fresh: true,
    });
    expect(fresh.status).toBe(200);
    const freshBody = (await fresh.json()) as { run: { id: string; taskId: string; clientRequestId: string } };
    expect(freshBody.run.id).not.toBe(launchedBody.run.id);
    expect(freshBody.run.clientRequestId).toBe(freshId);
    expect(freshBody.run.taskId).not.toBe(launchedBody.run.taskId);
    expect(ids).toContain(freshId);
    expect(board.toJSON().threads).toHaveLength(3);
  });
});

async function sampleSettings(): Promise<SettingsStore> {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample", groupId: "main", mcpUrl: GRAPHITI_URL, startCommand: [] });
  return settings;
}
