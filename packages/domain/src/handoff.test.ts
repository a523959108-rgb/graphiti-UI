import { describe, expect, it } from "vitest";
import { DISPATCH_SAMPLE_DRAFT, DispatchBook, type TaskDraftSnapshot } from "./dispatch.js";
import { SettingsError } from "./errors.js";
import {
  HANDOFF_SAMPLE_IDS,
  HandoffBook,
  buildHandoffComparison,
  buildHandoffMemoryDraft,
  buildHandoffReviewPrompt,
  createHandoffSample,
  parseHandoffs,
  runHandoffBlocker,
  type RunHandoffSource,
} from "./handoff.js";

const SECRET = "sk-abcdefghij";
const NOW = new Date("2026-11-30T08:30:00.000Z");

describe("多 Agent 交接单", () => {
  it("三份样例都标出 Cursor 和来源任务，评审提示要求逐条结论、代码依据和剩余问题", () => {
    const agree = createHandoffSample("agree");
    const diverge = createHandoffSample("diverge");
    const failed = createHandoffSample("failed");
    expect(agree.id).toBe(HANDOFF_SAMPLE_IDS.agree);
    expect([agree, diverge, failed].map((sheet) => sheet.agent)).toEqual(["Cursor", "Cursor", "Cursor"]);
    expect(agree.taskId).toBe("cursor-task-beijing-time");
    expect(agree.review?.agent).toBe("评审助手");
    expect(agree.review?.taskId).toBe("review-task-beijing-time");
    expect(agree.commitRef).toContain("a1b2c3d4e5f678901234567890abcdef12345678");
    expect(agree.requirements.length).toBeGreaterThan(0);
    expect(agree.acceptance.length).toBeGreaterThan(0);
    expect(agree.questions.map((question) => question.id)).toEqual(["q-beijing", "q-nav"]);

    const prompt = buildHandoffReviewPrompt(agree);
    expect(prompt).toContain("逐条给出结论、代码依据和剩余问题");
    expect(prompt).toContain("实现方：Cursor");
    expect(prompt).toContain("来源任务：cursor-task-beijing-time");
    expect(prompt).toContain("问题 q-beijing\n结论：\n代码依据：\n剩余问题：");
    expect(prompt).toContain("问题 q-nav\n结论：\n代码依据：\n剩余问题：");
    expect(prompt).not.toContain(SECRET);
  });

  it("双方一致时可以直接生成草稿，需复查和暂缓不能生成", () => {
    const book = new HandoffBook(() => NOW);
    const sheet = book.materialize("agree");
    const draft = buildHandoffMemoryDraft(sheet, { questionId: "q-beijing" });
    expect(draft.divergent).toBe(false);
    expect(draft.body).toContain("最终决策：");
    expect(draft.body).toContain("理由：");
    expect(draft.body).toContain("适用范围：");
    expect(draft.body).toContain("Cursor（cursor-task-beijing-time）");
    expect(draft.body).toContain("评审助手（review-task-beijing-time）");
    expect(draft.body).not.toContain("最终选择：");
    expect(draft.sourceDescription).toContain("Cursor");
    expect(draft.sourceDescription.startsWith("submission:")).toBe(false);

    const recheck = book.setDisposition(sheet.id, "q-beijing", { disposition: "recheck" });
    expect(() => buildHandoffMemoryDraft(recheck, { questionId: "q-beijing" })).toThrow(SettingsError);
    const deferred = book.setDisposition(sheet.id, "q-beijing", { disposition: "defer" });
    expect(() => buildHandoffMemoryDraft(deferred, { questionId: "q-beijing" })).toThrow(/暂缓/);
    const adopted = book.setDisposition(sheet.id, "q-nav", { disposition: "adopt" });
    expect(buildHandoffMemoryDraft(adopted, { questionId: "q-nav" }).body).toContain("工作台主导航没有增加入口");
  });

  it("双方有分歧时保留双方依据和最终选择", () => {
    const book = new HandoffBook(() => NOW);
    const sheet = book.materialize("diverge");
    expect(buildHandoffComparison(sheet).rows[0]?.divergent).toBe(true);
    expect(() => buildHandoffMemoryDraft(sheet, { questionId: "q-channel" })).toThrow(/采纳/);

    const adopted = book.setDisposition(sheet.id, "q-channel", { disposition: "adopt" });
    const draft = buildHandoffMemoryDraft(adopted, { questionId: "q-channel", finalChoice: "改走现有写入回执" });
    expect(draft.divergent).toBe(true);
    expect(draft.body).toContain("实现依据：");
    expect(draft.body).toContain("自己组装 add_memory");
    expect(draft.body).toContain("评审依据：");
    expect(draft.body).toContain("stampSourceDescription");
    expect(draft.body).toContain("最终选择：改走现有写入回执");
    expect(draft.body).toContain("Cursor（cursor-task-receipt-reuse）");
    expect(draft.body).toContain("评审助手（review-task-receipt-reuse）");
    expect(draft.implementationEvidence).toContain("本地回执");
    expect(draft.reviewEvidence).toContain("source_description");
  });

  it("评审失败时显示失败并保留实现结果，仍能复制评审提示", () => {
    const sheet = createHandoffSample("failed");
    const comparison = buildHandoffComparison(sheet);
    expect(comparison.failed).toBe(true);
    expect(comparison.review?.failure).toContain("没有跑完");
    expect(comparison.rows[0]?.canDraft).toBe(false);
    expect(sheet.conclusions).toContain("实现栏仍可编辑");
    expect(sheet.questions[0]?.text).toContain("实现结果还留在交接单上");
    expect(() => buildHandoffMemoryDraft(sheet, { questionId: "q-keep" })).toThrow(/评审失败/);
    expect(sheet.conclusions).toContain("实现栏仍可编辑");
    const prompt = buildHandoffReviewPrompt(sheet);
    expect(prompt).toContain("cursor-task-review-keep");
    expect(prompt).toContain("问题 q-keep\n结论：\n代码依据：\n剩余问题：");
  });

  it("解析丢掉未声明字段，拒绝像密钥的正文，编辑后仍留下对得上的评审", () => {
    const sample = createHandoffSample("agree");
    const parsed = parseHandoffs({
      version: 1,
      apiKey: SECRET,
      token: SECRET,
      password: "hidden",
      startCommand: ["drop-me"],
      handoffs: [{ ...sample, mcpUrl: "http://127.0.0.1:9", embedding: [1, 2, 3] }],
    });
    expect(parsed).toHaveLength(1);
    expect(JSON.stringify(parsed)).not.toContain(SECRET);
    expect(JSON.stringify(parsed)).not.toContain("startCommand");
    expect(JSON.stringify(parsed)).not.toContain("mcpUrl");
    expect(parsed[0]?.conclusions).toBe(sample.conclusions);

    expect(() =>
      parseHandoffs({
        version: 1,
        handoffs: [{ ...sample, conclusions: `token: ${SECRET}` }],
      }),
    ).toThrow(/密钥/);

    const failed = createHandoffSample("failed");
    const kept = parseHandoffs({
      version: 1,
      handoffs: [
        {
          ...failed,
          review: {
            ...failed.review,
            opinions: [{ questionId: "q-keep", conclusion: `token: ${SECRET}`, evidence: "x", remaining: "无", agrees: false }],
          },
        },
      ],
    });
    expect(kept[0]?.review?.status).toBe("failed");
    expect(kept[0]?.review?.opinions).toEqual([]);
    expect(kept[0]?.conclusions).toContain("没有评审结论");
    expect(JSON.stringify(kept)).not.toContain(SECRET);

    const book = new HandoffBook(() => NOW);
    book.replaceAll(parsed);
    const edited = book.updateImplementation(sample.id, {
      ...sample,
      conclusions: "改过的实现结论，仍标明北京时间。",
      questions: [sample.questions[0]],
      apiKey: SECRET,
    });
    expect(edited.conclusions).toContain("改过的实现结论");
    expect(edited.review?.opinions.map((item) => item.questionId)).toEqual(["q-beijing"]);
    expect(edited.agent).toBe("Cursor");
    expect(JSON.stringify(edited)).not.toContain(SECRET);
  });

  it("从派单建立交接单，再次打开不复制也不覆盖编辑，同名项目按分组隔开", () => {
    const dispatch = new DispatchBook(() => NOW);
    const north = finishCollaboration(dispatch, twin("task-north", "北窗样衣放在最上层。"), {
      implement: "11111111-1111-4111-8111-111111111111",
      review: "22222222-2222-4222-8222-222222222222",
      conclusion: "同意沿用北窗分组。",
    });
    const south = finishCollaboration(dispatch, twin("task-south", "南窗使用另一套目录。"), {
      implement: "33333333-3333-4333-8333-333333333333",
      review: "44444444-4444-4444-8444-444444444444",
      conclusion: "同意沿用南窗分组。",
    });
    const sheets = new HandoffBook(() => NOW);
    const opened = sheets.openFromDispatch(north);
    expect(opened.created).toBe(true);
    expect(opened.handoff?.origin?.groupId).toBe("task-north");
    expect(opened.handoff?.origin?.projectId).toBe("project-task-north");
    expect(opened.handoff?.taskId).toBe("task-task-north");
    expect(opened.handoff?.agent).toBe("纸样 Cursor");
    expect(opened.handoff?.requirements).toBe("task-north 的摆放决定");
    expect(opened.handoff?.origin?.implementation).toMatchObject({ botId: "bot-cursor", taskId: "task-task-north" });
    expect(opened.handoff?.origin?.review).toMatchObject({ botId: "bot-codex", taskId: "review-task-north" });
    expect(opened.handoff?.origin?.citations.map((item) => item.fact)).toEqual(["北窗样衣放在最上层。", "task-north 的旧决定"]);
    expect(opened.handoff?.origin?.citations.map((item) => item.groupId)).toEqual(["task-north", "task-north"]);
    expect(opened.context.sourceTask).toContain("bot-cursor / task-task-north");
    expect(opened.context.sourceTask).toContain("bot-codex / review-task-north");
    expect(opened.context.phaseLabel).toBe("完成");
    expect(JSON.stringify(opened)).not.toContain("南窗不该出现");

    const edited = sheets.updateImplementation(opened.handoff!.id, {
      ...opened.handoff,
      conclusions: "北窗改过的实现结论，仍留在这张单上。",
      origin: { ...opened.handoff!.origin, groupId: "task-south", projectId: "project-task-south" },
      groupId: "task-south",
      botId: "bot-forged",
    });
    expect(edited.origin?.groupId).toBe("task-north");
    expect(edited.origin?.projectId).toBe("project-task-north");

    const again = sheets.openFromDispatch(sourceFor(dispatch, north.collaboration.reviewRunId!));
    expect(again.created).toBe(false);
    expect(again.handoff?.id).toBe(opened.handoff?.id);
    expect(again.handoff?.conclusions).toContain("北窗改过的实现结论");
    expect(again.context.roleLabel).toBe("评审");
    expect(sheets.list()).toHaveLength(1);

    const other = sheets.openFromDispatch(south);
    expect(other.created).toBe(true);
    expect(other.handoff?.id).not.toBe(opened.handoff?.id);
    expect(other.handoff?.origin?.groupId).toBe("task-south");
    expect(other.handoff?.origin?.projectName).toBe("北窗纸样");
    expect(other.handoff?.requirements).toBe("task-south 的摆放决定");
    expect(sheets.list()).toHaveLength(2);
    expect(again.handoff?.conclusions).toContain("北窗改过的实现结论");

    const roundTrip = parseHandoffs({
      version: 1,
      apiKey: SECRET,
      handoffs: [{ ...opened.handoff, conclusions: edited.conclusions, apiKey: SECRET, embedding: [1] }],
    });
    expect(roundTrip[0]?.origin?.groupId).toBe("task-north");
    expect(roundTrip[0]?.conclusions).toContain("北窗改过的实现结论");
    expect(JSON.stringify(roundTrip)).not.toContain(SECRET);
    expect(JSON.stringify(roundTrip)).not.toContain("embedding");
  });

  it("无效派单和缺少引用时给出可读原因，并且不建立交接单", () => {
    const dispatch = new DispatchBook(() => NOW);
    const draft = twin("task-north", "北窗样衣放在最上层。");
    const opened = dispatch.openImplement({
      draft,
      target: { botId: "bot-cursor", botName: "纸样 Cursor", folder: "/Users/demo/paper-studio", approval: "ask" },
      clientRequestId: "55555555-5555-4555-8555-555555555555",
    });
    const bare = sourceFor(dispatch, opened.run.id);
    expect(runHandoffBlocker(bare)).toMatch(/还没有编号/);
    const sheets = new HandoffBook(() => NOW);
    expect(() => sheets.openFromDispatch(bare)).toThrow(/还没有编号/);
    expect(sheets.list()).toEqual([]);

    const empty = finishCollaboration(dispatch, { ...draft, id: "draft-empty", facts: [] }, {
      implement: "66666666-6666-4666-8666-666666666666",
      review: "77777777-7777-4777-8777-777777777777",
      conclusion: "同意。",
    });
    expect(runHandoffBlocker(empty)).toMatch(/还没有已复核引用/);
    expect(() => sheets.openFromDispatch(empty)).toThrow(/已复核引用/);

    const crossed = finishCollaboration(
      dispatch,
      {
        ...draft,
        id: "draft-crossed",
        facts: draft.facts.map((fact) => ({ ...fact, groupId: "task-south" })),
      },
      {
        implement: "88888888-8888-4888-8888-888888888888",
        review: "99999999-9999-4999-8999-999999999999",
        conclusion: "同意。",
      },
    );
    expect(runHandoffBlocker(crossed)).toMatch(/分组对不上/);
  });

  it("评审失败时留下实现结论，不能据此生成草稿", () => {
    const dispatch = new DispatchBook(() => NOW);
    const source = finishCollaboration(dispatch, twin("task-north", "北窗样衣放在最上层。"), {
      implement: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      review: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      conclusion: "同意。",
      failReview: true,
    });
    const sheet = new HandoffBook(() => NOW).openFromDispatch(source).handoff;
    expect(sheet?.review?.status).toBe("failed");
    expect(sheet?.review?.failure).toContain("评审没有完成");
    expect(sheet?.conclusions).toContain("北窗已经写完");
    expect(sheet?.requirements).toContain("task-north");
    expect(() => buildHandoffMemoryDraft(sheet!, { questionId: "q-citations" })).toThrow(/评审失败/);
  });
});

function twin(groupId: string, fact: string): TaskDraftSnapshot {
  const current = DISPATCH_SAMPLE_DRAFT.facts[0]!;
  const history = DISPATCH_SAMPLE_DRAFT.facts[2]!;
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${groupId}`,
    projectId: `project-${groupId}`,
    projectName: "北窗纸样",
    groupId,
    goal: `${groupId} 的摆放决定`,
    acceptance: `写回分组 ${groupId}。`,
    facts: [
      { ...current, uuid: `fact-${groupId}`, fact, groupId },
      { ...history, uuid: `old-${groupId}`, fact: `${groupId} 的旧决定`, groupId },
      { ...current, uuid: "fact-foreign", fact: "南窗不该出现", groupId: "task-other" },
    ],
  };
}

function finishCollaboration(
  dispatch: DispatchBook,
  draft: TaskDraftSnapshot,
  input: { implement: string; review: string; conclusion: string; failReview?: boolean },
): RunHandoffSource {
  const opened = dispatch.openImplement({
    draft,
    target: { botId: draft.botId, botName: draft.botName, folder: draft.folder, approval: "ask" },
    clientRequestId: input.implement,
  });
  dispatch.markLaunched(opened.run.id, { botId: draft.botId, taskId: `task-${draft.groupId}`, status: "working", replayed: false });
  const conclusion = "北窗已经写完。";
  dispatch.applyWait(opened.run.id, {
    status: "done",
    activity: "已经写完",
    needsApproval: false,
    result: conclusion,
    cursor: null,
    timedOut: false,
  });
  dispatch.applyRead(opened.run.id, {
    status: "done",
    title: "实现",
    result: conclusion,
    lastReply: conclusion,
    conclusion,
    completedAt: NOW.toISOString(),
  });
  const review = dispatch.openReview({
    handoffId: opened.handoff.id,
    target: { botId: "bot-codex", botName: "墨线 Codex", folder: draft.folder, approval: "ask" },
    clientRequestId: input.review,
  });
  dispatch.markLaunched(review.run.id, {
    botId: "bot-codex",
    taskId: `review-${draft.groupId}`,
    status: "working",
    replayed: false,
  });
  if (input.failReview) {
    dispatch.applyWait(review.run.id, {
      status: "failed",
      activity: "评审没有完成",
      needsApproval: false,
      result: "",
      cursor: null,
      timedOut: false,
    });
  } else {
    dispatch.applyWait(review.run.id, {
      status: "done",
      activity: "已经写完",
      needsApproval: false,
      result: input.conclusion,
      cursor: null,
      timedOut: false,
    });
    dispatch.applyRead(review.run.id, {
      status: "done",
      title: "评审",
      result: input.conclusion,
      lastReply: input.conclusion,
      conclusion: input.conclusion,
      completedAt: NOW.toISOString(),
    });
  }
  return sourceFor(dispatch, opened.run.id);
}

function sourceFor(dispatch: DispatchBook, runId: string): RunHandoffSource {
  const run = dispatch.getRun(runId);
  if (!run) throw new Error("missing run");
  const collaboration = dispatch.getHandoff(run.handoffId);
  if (!collaboration) throw new Error("missing handoff");
  return {
    run,
    collaboration,
    implementRun: collaboration.implementationRunId ? dispatch.getRun(collaboration.implementationRunId) : null,
    reviewRun: collaboration.reviewRunId ? dispatch.getRun(collaboration.reviewRunId) : null,
  };
}
