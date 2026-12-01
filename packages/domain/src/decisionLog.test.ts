import { describe, expect, it } from "vitest";
import { collectProjectDecisions } from "./decisionLog.js";
import { DISPATCH_SAMPLE_DRAFT, type DispatchHandoff, type TaskDraftSnapshot } from "./dispatch.js";
import { SettingsError } from "./errors.js";
import { createHandoffSample, sheetIdForDispatch, type HandoffOrigin, type HandoffSheet } from "./handoff.js";
import type { WriteReceipt } from "./receipt.js";

const ALPHA = "alpha-memory";
const BETA = "beta-memory";
const NORTH_SUB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const SOUTH_SUB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const OLD_SUB = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";
const SHEET_SUB = "dddddddd-dddd-4ddd-8ddd-ddddddddddd4";
const RESERVED_SUB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5";
const LEGACY_SUB = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function draft(projectId: string, groupId: string, name = "同名项目"): TaskDraftSnapshot {
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${projectId}-${groupId}`,
    projectId,
    projectName: name,
    groupId,
    facts: [],
  };
}

function collaboration(input: {
  id: string;
  projectId: string;
  groupId: string;
  name?: string;
  updatedAt: string;
  submissionId?: string | null;
  reservedSubmissionId?: string | null;
  receiptStatus?: string;
  retrievalOutcome?: "hit" | "miss" | "failed" | null;
  decision?: string;
  implementationRunId?: string | null;
}): DispatchHandoff {
  const adopted = input.submissionId
    ? {
        decision: input.decision ?? `${input.groupId} 的决定`,
        rationale: `${input.groupId} 的理由`,
        scope: `${input.groupId} 的范围`,
        submissionId: input.submissionId,
        receiptStatus: input.receiptStatus ?? "queued",
        retrievalCaseId: input.retrievalOutcome ? "case-1" : null,
        retrievalOutcome: input.retrievalOutcome ?? null,
        factUuid: input.retrievalOutcome === "hit" ? "fact-1" : null,
      }
    : null;
  return {
    id: input.id,
    draft: draft(input.projectId, input.groupId, input.name),
    originalRequirement: "把决定写回去",
    acceptanceCriteria: "能按分组找回",
    implementationRunId: input.implementationRunId ?? "run-impl",
    reviewRunId: "run-review",
    implementation: {
      botId: "bot-cursor",
      botName: "纸样 Cursor",
      taskId: `impl-${input.groupId}`,
      clientRequestId: "11111111-1111-4111-8111-111111111111",
    },
    review: {
      botId: "bot-codex",
      botName: "墨线 Codex",
      taskId: `review-${input.groupId}`,
      clientRequestId: "22222222-2222-4222-8222-222222222222",
    },
    implementationConclusion: "",
    reviewConclusion: "",
    reviewFailure: null,
    reservedSubmissionId:
      input.reservedSubmissionId !== undefined ? input.reservedSubmissionId : (adopted?.submissionId ?? null),
    adopted,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: input.updatedAt,
  };
}

function origin(projectId: string, groupId: string, dispatchHandoffId: string, runId: string): HandoffOrigin {
  return {
    dispatchHandoffId,
    openedFromRunId: runId,
    draftId: `draft-${projectId}-${groupId}`,
    projectId,
    projectName: "同名项目",
    groupId,
    stage: "done",
    role: "review",
    implementation: { botId: "bot-cursor", botName: "纸样 Cursor", taskId: `impl-${groupId}` },
    review: { botId: "bot-codex", botName: "墨线 Codex", taskId: `review-${groupId}` },
    citations: [
      {
        uuid: "fact-1",
        fact: "一条已复核引用",
        name: "关系",
        groupId,
        historical: false,
        temporal: "current",
        episodes: ["ep-1"],
      },
    ],
  };
}

function sheetWith(input: {
  id: string;
  projectId: string;
  groupId: string;
  dispatchHandoffId: string;
  runId: string;
  submissionId: string;
  submittedAt: string;
  origin?: HandoffOrigin | null;
  conclusion?: string;
}): HandoffSheet {
  const base = createHandoffSample("agree");
  return {
    ...base,
    id: input.id,
    acceptance: `${input.groupId} 的验收`,
    writes: [{ questionId: "q-beijing", submissionId: input.submissionId, submittedAt: input.submittedAt }],
    origin: input.origin === undefined ? origin(input.projectId, input.groupId, input.dispatchHandoffId, input.runId) : input.origin,
    review: base.review
      ? {
          ...base.review,
          opinions: base.review.opinions.map((item) =>
            item.questionId === "q-beijing" && input.conclusion ? { ...item, conclusion: input.conclusion } : item,
          ),
        }
      : null,
  };
}

function receipt(input: {
  submissionId: string;
  groupId: string;
  status: WriteReceipt["status"];
  submittedAt: string;
  body?: string;
  name?: string;
}): WriteReceipt {
  return {
    submissionId: input.submissionId,
    name: input.name ?? "回执名称",
    groupId: input.groupId,
    submittedAt: input.submittedAt,
    status: input.status,
    source: "text",
    sourceDescription: `submission:${input.submissionId}`,
    bodyExcerpt: input.body ?? "",
    episodeUuid: null,
    episodeName: null,
    kind: "write",
    original: null,
    mode: "sample",
  };
}

describe("项目决策日志", () => {
  it("同名项目只返回这份草稿冻结的项目编号和分组", () => {
    const alpha = collaboration({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa10",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T03:00:00.000Z",
      submissionId: NORTH_SUB,
      decision: "只属于 alpha 分组的决定",
      receiptStatus: "matched",
      retrievalOutcome: "hit",
    });
    const beta = collaboration({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb20",
      projectId: "project-beta",
      groupId: BETA,
      updatedAt: "2026-12-01T04:00:00.000Z",
      submissionId: SOUTH_SUB,
      decision: "只属于 beta 分组的决定",
      receiptStatus: "unconfirmed",
    });
    const sameNameOtherProject = collaboration({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccc30",
      projectId: "project-other",
      groupId: ALPHA,
      updatedAt: "2026-12-01T05:00:00.000Z",
      submissionId: OLD_SUB,
      decision: "同组另一个项目的决定",
    });
    const decisions = collectProjectDecisions({
      projectId: "project-alpha",
      groupId: ALPHA,
      dispatchHandoffs: [alpha, beta, sameNameOtherProject],
      sheets: [],
      receipts: [],
    });
    expect(decisions.map((item) => item.decision)).toEqual(["只属于 alpha 分组的决定"]);
    expect(decisions[0]).toMatchObject({
      projectId: "project-alpha",
      projectName: "同名项目",
      groupId: ALPHA,
      submissionId: NORTH_SUB,
      receiptStatus: "matched",
      receiptStatusLabel: "已找到对应片段",
      retrievalOutcome: "hit",
      retrievalLabel: "命中",
      factUuid: "fact-1",
    });
    expect(JSON.stringify(decisions)).not.toContain("beta 分组");
    expect(JSON.stringify(decisions)).not.toContain("另一个项目");
  });

  it("同一提交合并派单回写和交接单写入，并按时间倒序", () => {
    const handoffId = "dddddddd-dddd-4ddd-8ddd-dddddddddd40";
    const adopted = collaboration({
      id: handoffId,
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T02:00:00.000Z",
      submissionId: NORTH_SUB,
      decision: "派单回写留下的决定",
      receiptStatus: "queued",
      retrievalOutcome: "miss",
      implementationRunId: "run-from-dispatch",
    });
    const older = collaboration({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee50",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-11-20T00:00:00.000Z",
      submissionId: OLD_SUB,
      decision: "更早的决定",
      receiptStatus: "unconfirmed",
    });
    const sheet = sheetWith({
      id: sheetIdForDispatch(handoffId),
      projectId: "project-alpha",
      groupId: ALPHA,
      dispatchHandoffId: handoffId,
      runId: "run-opened-sheet",
      submissionId: NORTH_SUB,
      submittedAt: "2026-12-01T01:00:00.000Z",
      conclusion: "交接单意见不应当覆盖派单决定",
    });
    const decisions = collectProjectDecisions({
      projectId: "project-alpha",
      groupId: ALPHA,
      dispatchHandoffs: [older, adopted],
      sheets: [sheet],
      receipts: [
        receipt({
          submissionId: NORTH_SUB,
          groupId: ALPHA,
          status: "matched",
          submittedAt: "2026-12-01T06:00:00.000Z",
          body: "最终决策：回执摘录不应当覆盖全文\n理由：摘录\n适用范围：摘录范围",
        }),
      ],
    });
    expect(decisions).toHaveLength(2);
    expect(decisions.map((item) => item.submissionId)).toEqual([NORTH_SUB, OLD_SUB]);
    expect(decisions[0]).toMatchObject({
      decision: "派单回写留下的决定",
      rationale: "alpha-memory 的理由",
      receiptStatus: "matched",
      receiptStatusLabel: "已找到对应片段",
      retrievalLabel: "未命中",
      recordedAt: "2026-12-01T06:00:00.000Z",
      handoffSheetId: sheet.id,
      handoffRunId: "run-opened-sheet",
      questionId: "q-beijing",
      implementation: { botId: "bot-cursor", taskId: "impl-alpha-memory" },
      review: { botId: "bot-codex", taskId: "review-alpha-memory" },
    });
    expect(decisions.filter((item) => item.submissionId === NORTH_SUB)).toHaveLength(1);
  });

  it("用回执的三种状态，并保留老记录里的中文状态和仅预留的提交", () => {
    const queued = collaboration({
      id: "11111111-1111-4111-8111-111111111101",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T01:00:00.000Z",
      submissionId: NORTH_SUB,
      receiptStatus: "已入队",
      decision: "老记录写的是已入队",
    });
    const matched = collaboration({
      id: "11111111-1111-4111-8111-111111111102",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T02:00:00.000Z",
      submissionId: SOUTH_SUB,
      receiptStatus: "done",
      decision: "状态无法识别时以回执为准",
    });
    const reservedOnly = collaboration({
      id: "11111111-1111-4111-8111-111111111103",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T03:00:00.000Z",
      reservedSubmissionId: RESERVED_SUB,
      decision: "这条不该出现，因为还没有采纳",
    });
    const legacyAdopted = collaboration({
      id: "11111111-1111-4111-8111-111111111104",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-11-01T00:00:00.000Z",
      submissionId: LEGACY_SUB,
      reservedSubmissionId: null,
      receiptStatus: "暂未确认",
      decision: "还没有预留字段的老采纳",
    });
    const handoffOnly = sheetWith({
      id: "custom-sheet-alpha",
      projectId: "project-alpha",
      groupId: ALPHA,
      dispatchHandoffId: "11111111-1111-4111-8111-111111111199",
      runId: "run-sheet-only",
      submissionId: SHEET_SUB,
      submittedAt: "2026-12-01T04:00:00.000Z",
      conclusion: "只在交接单里确认过",
    });
    const untouched = collaboration({
      id: "11111111-1111-4111-8111-111111111105",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T08:00:00.000Z",
    });
    const decisions = collectProjectDecisions({
      projectId: "project-alpha",
      groupId: ` ${ALPHA} `,
      dispatchHandoffs: [queued, matched, reservedOnly, legacyAdopted, untouched],
      sheets: [handoffOnly, sheetWith({
        id: "sample-looking",
        projectId: "project-beta",
        groupId: BETA,
        dispatchHandoffId: "11111111-1111-4111-8111-111111111188",
        runId: "run-beta",
        submissionId: OLD_SUB,
        submittedAt: "2026-12-01T09:00:00.000Z",
        conclusion: "别的分组的交接单",
      })],
      receipts: [
        receipt({
          submissionId: SOUTH_SUB,
          groupId: ALPHA,
          status: "matched",
          submittedAt: "2026-12-01T02:30:00.000Z",
        }),
        receipt({
          submissionId: RESERVED_SUB,
          groupId: BETA,
          status: "queued",
          submittedAt: "2026-12-01T03:30:00.000Z",
          body: "最终决策：别的分组回执不能被读进来",
        }),
        receipt({
          submissionId: SHEET_SUB,
          groupId: ALPHA,
          status: "unconfirmed",
          submittedAt: "2026-12-01T04:30:00.000Z",
          body: "最终决策：交接单回执里的决定\n理由：回执理由\n适用范围：回执范围",
        }),
      ],
    });
    const byId = Object.fromEntries(decisions.map((item) => [item.submissionId, item]));
    expect(byId[NORTH_SUB]).toMatchObject({ receiptStatus: "queued", receiptStatusLabel: "已入队" });
    expect(byId[SOUTH_SUB]).toMatchObject({ receiptStatus: "matched", receiptStatusLabel: "已找到对应片段" });
    expect(byId[LEGACY_SUB]).toMatchObject({
      decision: "还没有预留字段的老采纳",
      receiptStatus: "unconfirmed",
      receiptStatusLabel: "暂未确认",
    });
    expect(byId[RESERVED_SUB]).toMatchObject({
      decision: "回写已开始，决定正文还没有留下",
      receiptStatus: null,
      receiptStatusLabel: "回写已开始",
      retrievalLabel: "尚未跑",
    });
    expect(byId[RESERVED_SUB]?.decision).not.toContain("别的分组回执");
    expect(byId[SHEET_SUB]).toMatchObject({
      decision: "交接单回执里的决定",
      rationale: "回执理由",
      scope: "回执范围",
      receiptStatus: "unconfirmed",
      receiptStatusLabel: "暂未确认",
      handoffRunId: "run-sheet-only",
      implementation: { taskId: "impl-alpha-memory" },
      review: { taskId: "review-alpha-memory" },
    });
    expect(byId[OLD_SUB]).toBeUndefined();
    expect(decisions.map((item) => item.submissionId)).toEqual([SHEET_SUB, RESERVED_SUB, SOUTH_SUB, NORTH_SUB, LEGACY_SUB]);
    expect(JSON.stringify(decisions)).not.toContain("别的分组的交接单");
  });

  it("没有来源的老交接单只在能对上派单交接时进入该分组", () => {
    const handoffId = "abababab-abab-4aba-8aba-abababababab";
    const linked = collaboration({
      id: handoffId,
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T01:00:00.000Z",
      reservedSubmissionId: NORTH_SUB,
    });
    const orphan = createHandoffSample("agree");
    const joined = sheetWith({
      id: sheetIdForDispatch(handoffId),
      projectId: "ignored",
      groupId: ALPHA,
      dispatchHandoffId: handoffId,
      runId: "ignored-run",
      submissionId: NORTH_SUB,
      submittedAt: "2026-12-01T01:30:00.000Z",
      origin: null,
      conclusion: "老交接单上的意见",
    });
    const stray = {
      ...createHandoffSample("diverge"),
      writes: [{ questionId: "q-channel", submissionId: SOUTH_SUB, submittedAt: "2026-12-01T05:00:00.000Z" }],
      origin: null,
    };
    const decisions = collectProjectDecisions({
      projectId: "project-alpha",
      groupId: ALPHA,
      dispatchHandoffs: [linked],
      sheets: [orphan, joined, stray],
      receipts: [],
    });
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      submissionId: NORTH_SUB,
      decision: "老交接单上的意见",
      handoffSheetId: joined.id,
      handoffRunId: "run-impl",
      dispatchHandoffId: handoffId,
      receiptStatusLabel: "回执状态没有记下",
    });
    expect(JSON.stringify(decisions)).not.toContain(SOUTH_SUB);
  });

  it("缺少项目编号或分组不合法时拒绝，不把密钥原样带出去", () => {
    expect(() => collectProjectDecisions({ projectId: "  ", groupId: ALPHA, dispatchHandoffs: [], sheets: [], receipts: [] })).toThrow(SettingsError);
    expect(() => collectProjectDecisions({ projectId: "project-alpha", groupId: "有空格", dispatchHandoffs: [], sheets: [], receipts: [] })).toThrow(SettingsError);
    const leaked = collaboration({
      id: "99999999-9999-4999-8999-999999999999",
      projectId: "project-alpha",
      groupId: ALPHA,
      updatedAt: "2026-12-01T01:00:00.000Z",
      submissionId: NORTH_SUB,
      decision: "决定里夹着 sk-abcdefghij",
    });
    const [decision] = collectProjectDecisions({
      projectId: "project-alpha",
      groupId: ALPHA,
      dispatchHandoffs: [leaked],
      sheets: [],
      receipts: [],
    });
    expect(decision?.decision).toBe("决定里夹着 [已隐藏]");
    expect(decision?.decision).not.toContain("sk-abcdefghij");
  });
});
