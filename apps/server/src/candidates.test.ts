import { mkdir, mkdtemp, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DISPATCH_SAMPLE_DRAFT, DISPATCH_SAMPLE_FOLDER, SampleCodyncBoard, SampleMemory, type TaskDraftSnapshot } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { CandidatesStore } from "./candidatesStore.js";
import { CodyncCaller } from "./codyncClient.js";
import { DispatchStore } from "./dispatchStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-12-01T01:00:00.000Z");
const GRAPHITI_URL = "http://127.0.0.1:9/mcp";
const NORTH_IMPLEMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
const NORTH_REVIEW_FAIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
const NORTH_REVIEW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03";
const SOUTH_IMPLEMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04";

function namedDraft(groupId: string, projectId: string): TaskDraftSnapshot {
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${groupId}`,
    projectId,
    projectName: "同名项目",
    groupId,
    facts: [],
  };
}

const NORTH = namedDraft("task-north", "project-north");
const SOUTH = namedDraft("task-south", "project-south");

function refusingTransport(calls: string[]): McpTransport {
  return {
    async post(_url, body) {
      const message = body as { method?: string; params?: { name?: string } };
      calls.push(message.method === "tools/call" ? message.params?.name ?? "tools/call" : message.method ?? "unknown");
      throw new Error("待采纳队列不应连接 Graphiti");
    },
  };
}

async function harness() {
  const dir = await mkdtemp(path.join(tmpdir(), "graphiti-candidates-"));
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample", groupId: "main", mcpUrl: GRAPHITI_URL, startCommand: [] });
  const calls: string[] = [];
  const logs = new LogBuffer(() => NOW);
  const dispatch = new DispatchStore(path.join(dir, "dispatch-runs.json"), () => NOW);
  await dispatch.load();
  const candidates = new CandidatesStore(path.join(dir, "candidates.json"), () => NOW);
  await candidates.load();
  const receipts = new ReceiptStore(path.join(dir, "receipts.json"), () => NOW);
  const caller = new CodyncCaller({ transport: "sample", sampleBoard: new SampleCodyncBoard() });
  const deps: AppDeps = {
    settings,
    logs,
    mcp: new McpClient(refusingTransport(calls), () => GRAPHITI_URL),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    sample: new SampleMemory(NOW),
    receipts,
    dispatch,
    candidates,
    codyncFor: () => caller,
    readTaskDrafts: async () => ({ drafts: [NORTH, SOUTH], gap: null }),
    now: () => NOW,
    readLogFile: async () => "",
  };
  return { app: createApp(deps), deps, dir, calls, logs, receipts };
}

function post(app: ReturnType<typeof createApp>, pathName: string, body: Record<string, unknown> = {}) {
  return app.request(pathName, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function put(app: ReturnType<typeof createApp>, pathName: string, body: Record<string, unknown>) {
  return app.request(pathName, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface RunBody {
  run: { id: string; status: string; conclusion: string; taskId: string | null; role: string; target: { botId: string; botName: string } };
  handoff: { id: string; draft: { groupId: string; projectName: string; projectId: string } };
}

interface CandidateBody {
  duplicate?: boolean;
  candidate: {
    id: string;
    status: string;
    statusLabel: string;
    roleLabel: string;
    createdAt: string;
    updatedAt: string;
    source: {
      runId: string;
      role: string;
      botId: string;
      botName: string;
      taskId: string;
      groupId: string;
      projectId: string;
      projectName: string;
      summary: string;
      handoffId: string;
    };
    writeback: { runId: string; handoffId: string; note: string };
  };
}

async function untilSettled(app: ReturnType<typeof createApp>, runId: string) {
  let body: RunBody | null = null;
  for (let step = 0; step < 5; step += 1) {
    const response = await post(app, `/api/dispatch/runs/${runId}/wait`);
    expect(response.status).toBe(200);
    body = (await response.json()) as RunBody;
    if (body.run.status === "done" || body.run.status === "failed") return body;
  }
  throw new Error(`任务没有结束：${body?.run.status ?? "未知"}`);
}

describe("待采纳结论队列", () => {
  it("同名双分组、重复确认、状态迁移、重启和追源都不触碰 Graphiti", async () => {
    const first = await harness();
    const launched = await post(first.app, "/api/dispatch/launch", {
      draftId: NORTH.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: NORTH_IMPLEMENT,
    });
    expect(launched.status).toBe(200);
    const launchedBody = (await launched.json()) as RunBody;
    const early = await post(first.app, `/api/candidates/runs/${launchedBody.run.id}`);
    expect(early.status).toBe(400);
    expect(((await early.json()) as { error: string }).error).toContain("还没完成");

    const implemented = await untilSettled(first.app, launchedBody.run.id);
    expect(implemented.run.status).toBe("done");
    expect(implemented.run.conclusion).toBeTruthy();
    const preview = await first.app.request(`/api/candidates/runs/${implemented.run.id}`);
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as { source: CandidateBody["candidate"]["source"] };
    expect(previewBody.source.groupId).toBe("task-north");
    expect(previewBody.source.projectName).toBe("同名项目");
    expect(previewBody.source.taskId).toBe(implemented.run.taskId);

    const forged = await post(first.app, `/api/candidates/runs/${implemented.run.id}`, {
      groupId: "task-south",
      botId: "bot-evil",
      taskId: "task-forged",
      conclusion: "伪造结论",
    });
    expect(forged.status).toBe(400);
    expect(((await forged.json()) as { error: string }).error).toContain("冻结的分组");
    const northList = "/api/candidates?projectId=project-north&groupId=task-north";
    const southList = "/api/candidates?projectId=project-south&groupId=task-south";
    const empty = (await (await first.app.request(northList)).json()) as { candidates: unknown[] };
    expect(empty.candidates).toEqual([]);

    const queued = await post(first.app, `/api/candidates/runs/${implemented.run.id}`, {
      conclusion: `  ${implemented.run.conclusion}\n`,
    });
    expect(queued.status).toBe(200);
    const north = (await queued.json()) as CandidateBody;
    expect(north.duplicate).toBe(false);
    expect(north.candidate.statusLabel).toBe("待审");
    expect(north.candidate.source.groupId).toBe("task-north");
    expect(north.candidate.source.projectId).toBe("project-north");
    expect(north.candidate.source.projectName).toBe("同名项目");
    expect(north.candidate.source.botId).toBe("bot-cursor");
    expect(north.candidate.source.taskId).toBe(implemented.run.taskId);
    expect(north.candidate.source.runId).toBe(implemented.run.id);
    expect(north.candidate.source.summary).toBe(implemented.run.conclusion);
    expect(north.candidate.writeback.note).toContain("不会写入 Graphiti");
    expect(north.candidate.writeback.handoffId).toBe(implemented.handoff.id);

    const failedReview = await post(first.app, `/api/dispatch/handoffs/${implemented.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: NORTH_REVIEW_FAIL,
      simulateFailure: true,
    });
    expect(failedReview.status).toBe(200);
    const failedBody = (await failedReview.json()) as RunBody;
    const failed = await untilSettled(first.app, failedBody.run.id);
    expect(failed.run.status).toBe("failed");
    const rejected = await post(first.app, `/api/candidates/runs/${failed.run.id}`);
    expect(rejected.status).toBe(400);

    const reviewLaunch = await post(first.app, `/api/dispatch/handoffs/${implemented.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: NORTH_REVIEW,
    });
    expect(reviewLaunch.status).toBe(200);
    const reviewBody = (await reviewLaunch.json()) as RunBody;
    const reviewed = await untilSettled(first.app, reviewBody.run.id);
    expect(reviewed.run.status).toBe("done");
    const reviewQueued = await post(first.app, `/api/candidates/runs/${reviewed.run.id}`);
    expect(reviewQueued.status).toBe(200);
    const review = (await reviewQueued.json()) as CandidateBody;
    expect(review.candidate.source.role).toBe("review");
    expect(review.candidate.roleLabel).toBe("评审");
    expect(review.candidate.source.botId).toBe("bot-codex");
    expect(review.candidate.source.groupId).toBe("task-north");
    expect(review.candidate.source.runId).not.toBe(north.candidate.source.runId);
    expect(review.candidate.source.summary).not.toBe(north.candidate.source.summary);

    const southLaunch = await post(first.app, "/api/dispatch/launch", {
      draftId: SOUTH.id,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: SOUTH_IMPLEMENT,
    });
    expect(southLaunch.status).toBe(200);
    const southBody = (await southLaunch.json()) as RunBody;
    const southDone = await untilSettled(first.app, southBody.run.id);
    const southQueued = await post(first.app, `/api/candidates/runs/${southDone.run.id}`);
    const south = (await southQueued.json()) as CandidateBody;
    expect(south.candidate.source.projectName).toBe(north.candidate.source.projectName);
    expect(south.candidate.source.groupId).toBe("task-south");
    expect(south.candidate.source.projectId).not.toBe(north.candidate.source.projectId);
    expect(south.candidate.id).not.toBe(north.candidate.id);

    const adopted = await put(first.app, `/api/candidates/${north.candidate.id}`, { status: "adopted" });
    expect(adopted.status).toBe(200);
    const adoptedBody = (await adopted.json()) as CandidateBody;
    expect(adoptedBody.candidate.statusLabel).toBe("采纳");
    const duplicate = await post(first.app, `/api/candidates/runs/${implemented.run.id}`);
    const duplicateBody = (await duplicate.json()) as CandidateBody;
    expect(duplicateBody.duplicate).toBe(true);
    expect(duplicateBody.candidate.id).toBe(north.candidate.id);
    expect(duplicateBody.candidate.status).toBe("adopted");
    expect(duplicateBody.candidate.createdAt).toBe(north.candidate.createdAt);
    expect(duplicateBody.candidate.updatedAt).toBe(adoptedBody.candidate.updatedAt);

    const deferred = await put(first.app, `/api/candidates/${north.candidate.id}`, { status: "deferred" });
    expect(((await deferred.json()) as CandidateBody).candidate.statusLabel).toBe("暂缓");
    const pending = await put(first.app, `/api/candidates/${north.candidate.id}`, { status: "pending" });
    expect(((await pending.json()) as CandidateBody).candidate.statusLabel).toBe("待审");
    const unknown = await put(first.app, `/api/candidates/${north.candidate.id}`, { status: "shipped" });
    expect(unknown.status).toBe(400);
    const missing = await put(first.app, "/api/candidates/missing-id", { status: "adopted" });
    expect(missing.status).toBe(404);

    const traced = await first.app.request(`/api/candidates/${review.candidate.id}`);
    expect(traced.status).toBe(200);
    const tracedBody = (await traced.json()) as CandidateBody;
    expect(tracedBody.candidate.source).toMatchObject({
      runId: reviewed.run.id,
      botId: "bot-codex",
      taskId: reviewed.run.taskId,
      groupId: "task-north",
      projectName: "同名项目",
    });

    const info = await stat(path.join(first.dir, "candidates.json"));
    expect(info.mode & 0o777).toBe(0o600);
    expect(first.calls).toEqual([]);
    expect(first.receipts.book.list()).toEqual([]);
    expect(first.logs.list().some((entry) => entry.action === "工具" || entry.summary.includes("add_memory"))).toBe(false);

    const reloaded = new CandidatesStore(path.join(first.dir, "candidates.json"), () => NOW);
    await reloaded.load();
    const restarted = createApp({ ...first.deps, candidates: reloaded });
    const listedNorth = (await (await restarted.request(northList)).json()) as { candidates: CandidateBody["candidate"][] };
    const listedSouth = (await (await restarted.request(southList)).json()) as { candidates: CandidateBody["candidate"][] };
    const restoredNorth = listedNorth.candidates.find((item) => item.id === north.candidate.id);
    const restoredSouth = listedSouth.candidates.find((item) => item.id === south.candidate.id);
    const restoredReview = listedNorth.candidates.find((item) => item.id === review.candidate.id);
    expect(restoredNorth?.statusLabel).toBe("待审");
    expect(restoredNorth?.source.groupId).toBe("task-north");
    expect(restoredSouth?.source.groupId).toBe("task-south");
    expect(restoredSouth?.source.projectName).toBe("同名项目");
    expect(restoredReview?.source.role).toBe("review");
    expect(listedNorth.candidates).toHaveLength(2);
    expect(listedSouth.candidates).toHaveLength(1);
    const wrongGroup = await restarted.request("/api/candidates?projectId=project-north&groupId=task-south");
    expect(await wrongGroup.json()).toEqual({ candidates: [] });
    expect((await restarted.request("/api/candidates")).status).toBe(400);
  });
  it("落盘失败可重试，同一结论并发加入只保存一条", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-candidates-retry-"));
    const file = path.join(dir, "candidates.json");
    await mkdir(file);
    const store = new CandidatesStore(file, () => NOW);
    const source = {
      runId: NORTH_IMPLEMENT,
      role: "implement" as const,
      botId: "bot-cursor",
      botName: "纸样 Cursor",
      taskId: "sample-task",
      groupId: "task-north",
      projectId: "project-north",
      projectName: "同名项目",
      draftId: NORTH.id,
      handoffId: "handoff-north",
      summary: "保留原分组",
    };
    await expect(store.confirm(source)).rejects.toThrow();
    expect(store.book.list()).toEqual([]);
    await rmdir(file);
    const results = await Promise.all([store.confirm(source), store.confirm(source)]);
    expect(results.map((result) => result.duplicate)).toEqual([false, true]);
    expect(results[1].record.id).toBe(results[0].record.id);
    const restarted = new CandidatesStore(file);
    await restarted.load();
    expect(restarted.book.list()).toEqual([results[0].record]);
  });
});
