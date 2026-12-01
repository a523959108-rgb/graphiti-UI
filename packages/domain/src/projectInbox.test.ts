import { describe, expect, it } from "vitest";
import type { CandidateRecord } from "./candidates.js";
import { DISPATCH_SAMPLE_DRAFT, type AdoptedMemory, type DispatchHandoff, type DispatchPhase, type DispatchRole, type DispatchRun, type TaskDraftSnapshot } from "./dispatch.js";
import { deriveProjectInbox, filterProjectInbox } from "./projectInbox.js";

const MATCHED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11";
const QUEUED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12";
const RESERVED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa13";
const SOUTH_RECEIPT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb11";

describe("项目待办", () => {
  it("同名项目按冻结的项目编号和分组分开，不看名字或 Bot", () => {
    const { drafts, runs, handoffs, candidates } = fixture();
    const view = deriveProjectInbox({
      projectId: "project-north",
      drafts,
      runs,
      handoffs,
      candidates,
    });

    expect(view.drafts.map((draft) => draft.id)).toEqual(["draft-na", "draft-nb", "draft-empty"]);
    expect(view.drafts.every((draft) => draft.projectId === "project-north")).toBe(true);
    expect(JSON.stringify(view)).not.toContain("project-south");
    expect(JSON.stringify(view)).not.toContain("Project-North");
    expect(JSON.stringify(view)).not.toContain("task-south");
    expect(JSON.stringify(view)).not.toContain("Task-North");
    expect(JSON.stringify(view)).not.toContain("南草稿");
    expect(JSON.stringify(view)).not.toContain("南侧结论");
    expect(JSON.stringify(view)).not.toContain("已采纳不该出现");
    expect(JSON.stringify(view)).not.toContain("暂缓不该出现");
    expect(JSON.stringify(view)).not.toContain("bot-shared");
    expect(JSON.stringify(view)).not.toContain("同名 Bot");
    expect(JSON.stringify(view)).not.toContain("没有结论不能准备评审");
    expect(JSON.stringify(view)).not.toContain(SOUTH_RECEIPT);
    expect(view.items.some((item) => item.runId === "run-mismatch")).toBe(false);
    expect(view.items.some((item) => item.runId === "run-failed")).toBe(false);
    expect(view.items.some((item) => item.runId === "run-no-conclusion")).toBe(false);
    expect(view.items.every((item) => !("botId" in item) && !("target" in item) && !("facts" in item))).toBe(true);
    expect(view.drafts.every((draft) => !("botId" in draft) && !("facts" in draft))).toBe(true);

    const byId = new Map(view.items.map((item) => [item.id, item]));
    expect(byId.get("track-implement:run-na-work")).toMatchObject({
      projectId: "project-north",
      groupId: "task-north",
      draftId: "draft-na",
      role: "implement",
      roleLabel: "实施",
      status: "needsYou",
      statusLabel: "等待你审批",
      disposition: "pending",
      actionLabel: "继续跟踪实施",
    });
    expect(byId.get("track-review:run-na-review")).toMatchObject({
      groupId: "task-north",
      draftId: "draft-na",
      role: "review",
      roleLabel: "评审",
      status: "working",
      statusLabel: "执行",
      actionLabel: "继续跟踪评审",
    });
    expect(byId.get("prepare-review:run-nb-implement")).toMatchObject({
      groupId: "task-other",
      draftId: "draft-nb",
      role: "implement",
      runId: "run-nb-implement",
      status: "done",
      statusLabel: "完成",
      disposition: "pending",
      actionLabel: "打开已完成的实施准备评审",
      note: "实施已完成，上一次评审已停止。",
    });
    expect(byId.get("view-pending:candidate-pending")).toMatchObject({
      groupId: "task-north",
      draftId: "draft-na",
      candidateId: "candidate-pending",
      runId: "run-na-review",
      status: "pending",
      statusLabel: "待审",
      note: "待处理的北侧结论",
      actionLabel: "查看待处理结论",
    });
    expect(byId.has("view-pending:candidate-adopted")).toBe(false);
    expect(byId.has("view-pending:candidate-deferred")).toBe(false);
    expect(byId.has("view-pending:candidate-south")).toBe(false);
    expect(byId.has("view-pending:candidate-wrong-group")).toBe(false);
  });

  it("用现有完成和待处理状态筛选下一步", () => {
    const { drafts, runs, handoffs, candidates } = fixture();
    const view = deriveProjectInbox({
      projectId: "project-north",
      drafts,
      runs,
      handoffs,
      candidates,
    });
    const pending = filterProjectInbox(view.items, "pending");
    const done = filterProjectInbox(view.items, "done");
    const all = filterProjectInbox(view.items, "all");

    expect(new Set(pending.map((item) => item.id))).toEqual(
      new Set([
        "track-implement:run-na-work",
        "track-review:run-na-review",
        "prepare-review:run-nb-implement",
        "view-pending:candidate-pending",
        "check-receipt:handoff-queued:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12",
        "check-receipt:handoff-reserved:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa13",
      ]),
    );
    expect(pending.every((item) => item.disposition === "pending")).toBe(true);
    expect(done.map((item) => item.id)).toEqual([
      "check-receipt:handoff-matched:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
    ]);
    expect(done[0]).toMatchObject({
      action: "check-receipt",
      actionLabel: "查写入回执",
      disposition: "done",
      status: "matched",
      statusLabel: "已找到对应片段",
      submissionId: MATCHED,
      groupId: "task-north",
      draftId: "draft-na",
    });
    expect(view.items.find((item) => item.id.endsWith(QUEUED))).toMatchObject({
      disposition: "pending",
      status: "queued",
      statusLabel: "已入队",
    });
    expect(view.items.find((item) => item.id.endsWith(RESERVED))).toMatchObject({
      disposition: "pending",
      status: "",
      statusLabel: "待核对",
      submissionId: RESERVED,
    });
    expect(all).toHaveLength(view.items.length);
    expect(pending.length + done.length).toBe(all.length);
  });
});

function fixture() {
  const northA = draft("draft-na", "project-north", "task-north", "北草稿甲");
  const northB = draft("draft-nb", "project-north", "task-other", "北草稿乙");
  const empty = draft("draft-empty", "project-north", "task-empty", "空草稿");
  const south = draft("draft-s", "project-south", "task-south", "南草稿");
  const otherCase = draft("draft-case", "Project-North", "task-north", "大小写不同");
  const frozenMismatch = draft("draft-na", "project-north", "task-south", "冻结分组不同");

  const runs = [
    run("run-na-work", "implement", "handoff-work", northA, "needsYou", "2026-12-01T01:00:00.000Z"),
    run("run-na-review-implement", "implement", "handoff-review", northA, "done", "2026-12-01T02:00:00.000Z", "实施结论"),
    run("run-na-review", "review", "handoff-review", northA, "working", "2026-12-01T02:10:00.000Z", "", "bot-other"),
    run("run-nb-implement", "implement", "handoff-prepare", northB, "done", "2026-12-01T03:00:00.000Z", "乙的实施"),
    run("run-nb-stopped", "review", "handoff-prepare", northB, "stopped", "2026-12-01T03:10:00.000Z"),
    run("run-queued-implement", "implement", "handoff-queued", northA, "done", "2026-12-01T04:00:00.000Z", "已写完"),
    run("run-queued-review", "review", "handoff-queued", northA, "done", "2026-12-01T04:10:00.000Z"),
    run("run-reserved-implement", "implement", "handoff-reserved", northA, "done", "2026-12-01T05:00:00.000Z", "预留实施"),
    run("run-reserved-review", "review", "handoff-reserved", northA, "done", "2026-12-01T05:10:00.000Z"),
    run("run-matched-implement", "implement", "handoff-matched", northA, "done", "2026-12-01T06:00:00.000Z", "回执实施"),
    run("run-matched-review", "review", "handoff-matched", northA, "done", "2026-12-01T06:10:00.000Z"),
    run("run-no-conclusion", "implement", "handoff-empty", northA, "done", "2026-12-01T07:00:00.000Z", "没有结论不能准备评审"),
    run("run-failed", "implement", "handoff-failed", northA, "failed", "2026-12-01T07:30:00.000Z"),
    run("run-mismatch", "implement", "handoff-mismatch", frozenMismatch, "working", "2026-12-01T08:00:00.000Z"),
    run("run-south", "implement", "handoff-south", south, "working", "2026-12-01T09:00:00.000Z", "南侧结论"),
  ];

  const handoffs = [
    handoff("handoff-work", northA, "run-na-work", null, ""),
    handoff("handoff-review", northA, "run-na-review-implement", "run-na-review", "实施结论"),
    handoff("handoff-prepare", northB, "run-nb-implement", "run-nb-stopped", "乙的实施"),
    handoff("handoff-queued", northA, "run-queued-implement", "run-queued-review", "已写完", {
      submissionId: QUEUED,
      receiptStatus: "queued",
    }),
    handoff("handoff-reserved", northA, "run-reserved-implement", "run-reserved-review", "预留实施", null, RESERVED),
    handoff("handoff-matched", northA, "run-matched-implement", "run-matched-review", "回执实施", {
      submissionId: MATCHED,
      receiptStatus: "matched",
    }),
    handoff("handoff-empty", northA, "run-no-conclusion", null, ""),
    handoff("handoff-failed", northA, "run-failed", null, ""),
    handoff("handoff-mismatch", frozenMismatch, "run-mismatch", null, ""),
    handoff("handoff-south", south, "run-south", null, "", { submissionId: SOUTH_RECEIPT, receiptStatus: "matched" }),
  ];

  const candidates = [
    candidate("candidate-pending", "pending", northA, "run-na-review", "handoff-review", "待处理的北侧结论", "bot-unrelated"),
    candidate("candidate-adopted", "adopted", northA, "run-na-review", "handoff-review", "已采纳不该出现"),
    candidate("candidate-deferred", "deferred", northA, "run-na-review", "handoff-review", "暂缓不该出现"),
    candidate("candidate-south", "pending", south, "run-south", "handoff-south", "南侧结论"),
    candidate("candidate-wrong-group", "pending", frozenMismatch, "run-mismatch", "handoff-mismatch", "分组对不上"),
    candidate("candidate-case-group", "pending", { ...northA, groupId: "Task-North" }, "run-na-work", "handoff-work", "大小写分组"),
  ];

  return { drafts: [south, otherCase, northA, northB, empty], runs, handoffs, candidates };
}

function draft(id: string, projectId: string, groupId: string, goal: string): TaskDraftSnapshot {
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id,
    projectId,
    projectName: "同名项目",
    groupId,
    goal,
    facts: [],
  };
}

function run(
  id: string,
  role: DispatchRole,
  handoffId: string,
  source: TaskDraftSnapshot,
  status: DispatchPhase,
  updatedAt: string,
  conclusion = "",
  botId = "bot-shared",
): DispatchRun {
  return {
    id,
    role,
    handoffId,
    clientRequestId: `request-${id}`,
    draftId: source.id,
    groupId: source.groupId,
    target: { botId, botName: "同名 Bot", folder: "/tmp/shared", approval: "ask" },
    taskId: `task-${id}`,
    status,
    activity: status === "working" ? "正在执行" : "",
    needsApproval: status === "needsYou",
    replayed: false,
    conclusion,
    lastError: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

function handoff(
  id: string,
  source: TaskDraftSnapshot,
  implementationRunId: string | null,
  reviewRunId: string | null,
  implementationConclusion: string,
  adopted: { submissionId: string; receiptStatus: string } | null = null,
  reservedSubmissionId: string | null = null,
): DispatchHandoff {
  const adoptedMemory: AdoptedMemory | null = adopted
    ? {
        decision: "决定",
        rationale: "理由",
        scope: "范围",
        submissionId: adopted.submissionId,
        receiptStatus: adopted.receiptStatus,
        retrievalCaseId: null,
        retrievalOutcome: null,
        factUuid: null,
      }
    : null;
  return {
    id,
    draft: source,
    originalRequirement: source.goal,
    acceptanceCriteria: source.acceptance,
    implementationRunId,
    reviewRunId,
    implementation: null,
    review: null,
    implementationConclusion,
    reviewConclusion: "",
    reviewFailure: null,
    reservedSubmissionId: reservedSubmissionId ?? adopted?.submissionId ?? null,
    adopted: adoptedMemory,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function candidate(
  id: string,
  status: CandidateRecord["status"],
  source: TaskDraftSnapshot,
  runId: string,
  handoffId: string,
  summary: string,
  botId = "bot-shared",
): CandidateRecord {
  return {
    id,
    status,
    source: {
      runId,
      role: "review",
      botId,
      botName: "同名 Bot",
      taskId: `task-${runId}`,
      groupId: source.groupId,
      projectId: source.projectId,
      projectName: source.projectName,
      draftId: source.id,
      handoffId,
      summary,
    },
    normalizedConclusion: summary,
    createdAt: "2026-12-01T02:20:00.000Z",
    updatedAt: "2026-12-01T02:20:00.000Z",
  };
}
