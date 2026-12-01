import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import {
  HANDOFF_SAMPLE_IDS,
  HandoffBook,
  buildHandoffComparison,
  buildHandoffMemoryDraft,
  buildHandoffReviewPrompt,
  createHandoffSample,
  parseHandoffs,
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
});
