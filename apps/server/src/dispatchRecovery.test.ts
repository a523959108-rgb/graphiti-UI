import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DISPATCH_RETRIEVAL_QUERY,
  DISPATCH_SAMPLE_FOLDER,
  SAMPLE_CITATION_EPISODE_CLOSED,
  SAMPLE_CITATION_EXPIRED,
  SAMPLE_CITATION_EXPIRED_NAME,
  SAMPLE_CITATION_EXPIRED_THEN,
  SAMPLE_CITATION_OPEN_VALID_AT,
  SAMPLE_CITATION_TIMEOUT,
  TASK_PREP_CURRENT_VALID_AT,
  TASK_PREP_HISTORY_INVALID_AT,
  TASK_PREP_HISTORY_VALID_AT,
  TASK_PREP_NORTH_CURRENT,
  TASK_PREP_NORTH_EPISODES,
  TASK_PREP_NORTH_GROUP,
  TASK_PREP_NORTH_HISTORY,
  TASK_PREP_SOUTH_CURRENT,
  TASK_PREP_SOUTH_EPISODE,
  TASK_PREP_SOUTH_GROUP,
} from "@graphiti-ui/domain";
import { createRuntime } from "./runtime.js";
import { SettingsStore } from "./settingsStore.js";

const STAMP = "2026-11-30T04:00:00.000Z";
const NORTH_PROJECT = "11111111-1111-4111-8111-111111111111";
const SOUTH_PROJECT = "22222222-2222-4222-8222-222222222222";
const EXPIRED_PROJECT = "33333333-3333-4333-8333-333333333333";
const NORTH_DRAFT = "44444444-4444-4444-8444-444444444444";
const SOUTH_DRAFT = "55555555-5555-4555-8555-555555555555";
const EXPIRED_DRAFT = "66666666-6666-4666-8666-666666666666";
const NORTH_IMPLEMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
const NORTH_REVIEW_FAIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
const NORTH_REVIEW_RETRY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03";
const SOUTH_IMPLEMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04";
const SOUTH_REVIEW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa05";
const NORTH_DECISION = "北窗同名项目保持暖色纸面。";
const SOUTH_DECISION = "南窗同名项目使用另一套目录。";

function project(id: string, groupId: string) {
  return {
    id,
    name: "同名项目",
    groupId,
    codyncBot: "纸样 Cursor",
    botId: "bot-cursor",
    botName: "纸样 Cursor",
    workdir: DISPATCH_SAMPLE_FOLDER,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

function draft(id: string, projectId: string, groupId: string, facts: unknown[]) {
  return {
    id,
    projectId,
    projectName: "同名项目",
    groupId,
    codyncBot: "纸样 Cursor",
    botId: "bot-cursor",
    botName: "纸样 Cursor",
    workdir: DISPATCH_SAMPLE_FOLDER,
    goal: `把分组 ${groupId} 的决定写回去。`,
    acceptance: "只在这个分组里能检索到。",
    constraints: "不要写到另一个同名项目。",
    facts,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

function sameNameFixture() {
  return {
    version: 1,
    projects: [project(NORTH_PROJECT, TASK_PREP_NORTH_GROUP), project(SOUTH_PROJECT, TASK_PREP_SOUTH_GROUP), project(EXPIRED_PROJECT, "main")],
    drafts: [
      draft(NORTH_DRAFT, NORTH_PROJECT, TASK_PREP_NORTH_GROUP, [
        {
          uuid: TASK_PREP_NORTH_CURRENT[0],
          fact: "任务准备样例：北窗控制台当前决定保持暖色纸面。",
          name: "界面决定",
          groupId: TASK_PREP_NORTH_GROUP,
          validAt: TASK_PREP_CURRENT_VALID_AT,
          invalidAt: null,
          episodes: [TASK_PREP_NORTH_EPISODES[0]],
          temporal: "current",
          historical: false,
        },
        {
          uuid: TASK_PREP_NORTH_HISTORY,
          fact: "任务准备样例：北窗控制台曾经把工作目录写成旧路径，这段决策已经结束。",
          name: "工作目录",
          groupId: TASK_PREP_NORTH_GROUP,
          validAt: TASK_PREP_HISTORY_VALID_AT,
          invalidAt: TASK_PREP_HISTORY_INVALID_AT,
          episodes: [TASK_PREP_NORTH_EPISODES[3]],
          temporal: "expired",
          historical: true,
        },
        {
          uuid: SAMPLE_CITATION_TIMEOUT,
          fact: "按这条 UUID 再读会超时，不能因此禁止派单。",
          name: "超时引用",
          groupId: TASK_PREP_NORTH_GROUP,
          validAt: SAMPLE_CITATION_OPEN_VALID_AT,
          invalidAt: null,
          episodes: [TASK_PREP_NORTH_EPISODES[0]],
          temporal: "current",
          historical: false,
        },
      ]),
      draft(SOUTH_DRAFT, SOUTH_PROJECT, TASK_PREP_SOUTH_GROUP, [
        {
          uuid: TASK_PREP_SOUTH_CURRENT,
          fact: "任务准备样例：南窗实验室当前决定使用另一套工作目录。",
          name: "工作目录",
          groupId: TASK_PREP_SOUTH_GROUP,
          validAt: "2026-03-31T16:00:00.000Z",
          invalidAt: null,
          episodes: [TASK_PREP_SOUTH_EPISODE],
          temporal: "current",
          historical: false,
        },
      ]),
      draft(EXPIRED_DRAFT, EXPIRED_PROJECT, "main", [
        {
          uuid: SAMPLE_CITATION_EXPIRED,
          fact: SAMPLE_CITATION_EXPIRED_THEN,
          name: SAMPLE_CITATION_EXPIRED_NAME,
          groupId: "main",
          validAt: SAMPLE_CITATION_OPEN_VALID_AT,
          invalidAt: null,
          episodes: [SAMPLE_CITATION_EPISODE_CLOSED],
          temporal: "current",
          historical: false,
        },
      ]),
    ],
  };
}

async function post(app: Awaited<ReturnType<typeof createRuntime>>["app"], pathName: string, body: Record<string, unknown> = {}) {
  return app.request(pathName, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function untilSettled(app: Awaited<ReturnType<typeof createRuntime>>["app"], runId: string) {
  let body: RunBody | null = null;
  for (let step = 0; step < 5; step += 1) {
    const response = await post(app, `/api/dispatch/runs/${runId}/wait`);
    expect(response.status).toBe(200);
    body = (await response.json()) as RunBody;
    if (body.run.status === "done" || body.run.status === "failed") return body;
  }
  throw new Error(`任务没有结束：${body?.run.status ?? "未知"}`);
}

interface RunBody {
  run: {
    id: string;
    status: string;
    statusLabel: string;
    taskId: string | null;
    conclusion: string;
    role: string;
    target: { botId: string };
  };
  handoff: {
    id: string;
    draft: { id: string; groupId: string; projectName: string };
    implementation: { taskId: string; botId: string } | null;
    review: { taskId: string; botId: string } | null;
    implementationConclusion: string;
    reviewConclusion: string;
    reviewFailure: string | null;
    adopted: { submissionId: string } | null;
  };
}

describe("样例主链路回归", () => {
  it("同名项目按分组隔离，过期引用不能派单，重建后能恢复实现和评审并重试", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-dispatch-recovery-"));
    const settingsFile = path.join(dir, "settings.json");
    const settings = new SettingsStore(settingsFile);
    await settings.save({ mode: "sample", groupId: "main", mcpUrl: "http://127.0.0.1:9/mcp", startCommand: [] });
    await writeFile(path.join(dir, "task-prep.json"), `${JSON.stringify(sameNameFixture(), null, 2)}\n`);

    const first = await createRuntime(settingsFile);
    const board = await first.app.request("/api/dispatch");
    const listed = (await board.json()) as {
      draftSource: string;
      drafts: Array<{ id: string; projectName: string; groupId: string }>;
    };
    expect(listed.draftSource).toBe("task-prep");
    const named = listed.drafts.filter((item) => item.projectName === "同名项目");
    expect(named.map((item) => item.groupId).sort()).toEqual(["main", TASK_PREP_NORTH_GROUP, TASK_PREP_SOUTH_GROUP].sort());

    const blocked = await post(first.app, "/api/dispatch/launch", {
      draftId: EXPIRED_DRAFT,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa06",
    });
    expect(blocked.status).toBe(400);
    const blockedBody = (await blocked.json()) as { error: string };
    expect(blockedBody.error).toContain(SAMPLE_CITATION_EXPIRED);
    expect(blockedBody.error).toContain("不能派单");
    const afterBlock = (await (await first.app.request("/api/dispatch")).json()) as { runs: unknown[] };
    expect(afterBlock.runs).toEqual([]);

    const launched = await post(first.app, "/api/dispatch/launch", {
      draftId: NORTH_DRAFT,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: NORTH_IMPLEMENT,
    });
    expect(launched.status).toBe(200);
    const launchedBody = (await launched.json()) as RunBody;
    expect(launchedBody.handoff.draft.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(launchedBody.run.statusLabel).toBe("排队");
    const implemented = await untilSettled(first.app, launchedBody.run.id);
    expect(implemented.run.status).toBe("done");
    expect(implemented.handoff.implementation?.botId).toBe("bot-cursor");
    const implementTaskId = implemented.handoff.implementation?.taskId ?? "";
    expect(implementTaskId).toBeTruthy();

    const failedReview = await post(first.app, `/api/dispatch/handoffs/${implemented.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: NORTH_REVIEW_FAIL,
      simulateFailure: true,
    });
    expect(failedReview.status).toBe(200);
    const failedReviewBody = (await failedReview.json()) as RunBody;
    const failed = await untilSettled(first.app, failedReviewBody.run.id);
    expect(failed.run.statusLabel).toBe("失败");
    expect(failed.handoff.reviewFailure).toContain("评审没有完成");
    expect(failed.handoff.implementation?.taskId).toBe(implementTaskId);
    const failedReviewTaskId = failed.handoff.review?.taskId ?? "";
    expect(failedReviewTaskId).not.toBe(implementTaskId);

    const restarted = await createRuntime(settingsFile);
    const restored = (await (await restarted.app.request("/api/dispatch")).json()) as {
      handoffs: RunBody["handoff"][];
      runs: Array<{ id: string; role: string; status: string; taskId: string | null; groupId: string }>;
    };
    const northHandoff = restored.handoffs.find((item) => item.draft.id === NORTH_DRAFT);
    expect(northHandoff?.draft.projectName).toBe("同名项目");
    expect(northHandoff?.draft.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(northHandoff?.implementation?.taskId).toBe(implementTaskId);
    expect(northHandoff?.implementation?.botId).toBe("bot-cursor");
    expect(northHandoff?.review?.taskId).toBe(failedReviewTaskId);
    expect(northHandoff?.review?.botId).toBe("bot-codex");
    expect(northHandoff?.reviewFailure).toContain("评审没有完成");
    expect(restored.runs.find((item) => item.taskId === implementTaskId)?.status).toBe("done");
    expect(restored.runs.find((item) => item.taskId === failedReviewTaskId)?.status).toBe("failed");
    expect(restored.runs.find((item) => item.taskId === implementTaskId)?.groupId).toBe(TASK_PREP_NORTH_GROUP);

    const retried = await post(restarted.app, `/api/dispatch/handoffs/${northHandoff?.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: NORTH_REVIEW_RETRY,
    });
    expect(retried.status).toBe(200);
    const retriedBody = (await retried.json()) as RunBody;
    expect(retriedBody.run.id).not.toBe(failedReviewBody.run.id);
    const reviewed = await untilSettled(restarted.app, retriedBody.run.id);
    expect(reviewed.run.status).toBe("done");
    expect(reviewed.handoff.reviewFailure).toBeNull();
    expect(reviewed.handoff.reviewConclusion).toContain("同意");
    expect(reviewed.handoff.implementation?.taskId).toBe(implementTaskId);
    expect(reviewed.handoff.review?.taskId).not.toBe(failedReviewTaskId);

    const adopted = await post(restarted.app, `/api/dispatch/handoffs/${northHandoff?.id}/adopt`, {
      decision: NORTH_DECISION,
      rationale: "北窗的实现和评审一致。",
      scope: "北窗同名项目",
    });
    expect(adopted.status).toBe(200);
    const adoptedBody = (await adopted.json()) as {
      resubmitted: boolean;
      receipt: { status: string; submissionId: string; groupId: string };
      retrieval: { outcome: string };
      handoff: { adopted: { submissionId: string } };
    };
    expect(adoptedBody.resubmitted).toBe(false);
    expect(adoptedBody.receipt.status).toBe("matched");
    expect(adoptedBody.receipt.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(adoptedBody.retrieval.outcome).toBe("hit");
    expect(adoptedBody.handoff.adopted.submissionId).toBe(adoptedBody.receipt.submissionId);

    const southLaunched = await post(restarted.app, "/api/dispatch/launch", {
      draftId: SOUTH_DRAFT,
      botId: "bot-cursor",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: SOUTH_IMPLEMENT,
    });
    expect(southLaunched.status).toBe(200);
    const southLaunchedBody = (await southLaunched.json()) as RunBody;
    expect(southLaunchedBody.handoff.draft.groupId).toBe(TASK_PREP_SOUTH_GROUP);
    expect(southLaunchedBody.handoff.implementation?.taskId).not.toBe(implementTaskId);
    const southImplemented = await untilSettled(restarted.app, southLaunchedBody.run.id);
    const southReview = await post(restarted.app, `/api/dispatch/handoffs/${southImplemented.handoff.id}/review`, {
      botId: "bot-codex",
      folder: DISPATCH_SAMPLE_FOLDER,
      clientRequestId: SOUTH_REVIEW,
    });
    const southReviewBody = (await southReview.json()) as RunBody;
    await untilSettled(restarted.app, southReviewBody.run.id);
    const southAdopted = await post(restarted.app, `/api/dispatch/handoffs/${southImplemented.handoff.id}/adopt`, {
      decision: SOUTH_DECISION,
      rationale: "南窗单独写回自己的分组。",
      scope: "南窗同名项目",
    });
    expect(southAdopted.status).toBe(200);
    const southBody = (await southAdopted.json()) as {
      receipt: { submissionId: string; groupId: string; status: string };
      retrieval: { outcome: string };
    };
    expect(southBody.receipt.groupId).toBe(TASK_PREP_SOUTH_GROUP);
    expect(southBody.receipt.submissionId).not.toBe(adoptedBody.receipt.submissionId);
    expect(southBody.receipt.status).toBe("matched");
    expect(southBody.retrieval.outcome).toBe("hit");

    const northFacts = await search(restarted.app, TASK_PREP_NORTH_GROUP);
    const southFacts = await search(restarted.app, TASK_PREP_SOUTH_GROUP);
    const mainFacts = await search(restarted.app, "main");
    expect(northFacts.some((fact) => fact.includes(NORTH_DECISION))).toBe(true);
    expect(northFacts.some((fact) => fact.includes(SOUTH_DECISION))).toBe(false);
    expect(southFacts.some((fact) => fact.includes(SOUTH_DECISION))).toBe(true);
    expect(southFacts.some((fact) => fact.includes(NORTH_DECISION))).toBe(false);
    expect(mainFacts.some((fact) => fact.includes(NORTH_DECISION) || fact.includes(SOUTH_DECISION))).toBe(false);

    const duplicate = await post(restarted.app, `/api/dispatch/handoffs/${northHandoff?.id}/adopt`, {
      decision: "不应再写一次",
      rationale: "重复",
      scope: "北窗",
    });
    expect(duplicate.status).toBe(200);
    const duplicateBody = (await duplicate.json()) as { duplicate: boolean; resubmitted: boolean; receipt: { submissionId: string } };
    expect(duplicateBody.duplicate).toBe(true);
    expect(duplicateBody.resubmitted).toBe(false);
    expect(duplicateBody.receipt.submissionId).toBe(adoptedBody.receipt.submissionId);
    const northAfter = await search(restarted.app, TASK_PREP_NORTH_GROUP);
    expect(northAfter.filter((fact) => fact.includes(NORTH_DECISION))).toHaveLength(1);
  });
});

async function search(app: Awaited<ReturnType<typeof createRuntime>>["app"], groupId: string) {
  const response = await post(app, "/api/query/facts", { query: DISPATCH_RETRIEVAL_QUERY, groupId, limit: 10 });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { facts: Array<{ fact: string }> };
  return body.facts.map((fact) => fact.fact);
}
