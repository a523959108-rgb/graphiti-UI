import { describe, expect, it } from "vitest";
import {
  CODYNC_SAMPLE_INK_COMPLETED_AT,
  CODYNC_SAMPLE_PAPER_COMPLETED_AT,
  CODYNC_SAMPLE_TASKS,
  CODYNC_SAMPLE_THREAD_LIST,
  CODYNC_SAMPLE_THREAD_READ,
  buildCodyncDraft,
  codyncImportKey,
  codyncMarkForSource,
  codyncReadKey,
  codyncSourceDescription,
  findCodyncImport,
  parseCodyncImports,
  parseThreadList,
  parseThreadRead,
} from "./codync.js";
import { stampSourceDescription } from "./receipt.js";

const PAPER_ID = "11111111-1111-4111-8111-111111111111";

describe("Codync 任务结论样例", () => {
  it("列表只留下已完成任务，并丢掉未声明字段", () => {
    const page = parseThreadList(CODYNC_SAMPLE_THREAD_LIST);
    expect(page.next).toBeNull();
    expect(page.tasks).toEqual(CODYNC_SAMPLE_TASKS);
    expect(JSON.stringify(page)).not.toContain("cdy_mcp");
    expect(JSON.stringify(page)).not.toContain("task-paper-live");
    expect(page.tasks[0]?.completedAt).toBe(CODYNC_SAMPLE_PAPER_COMPLETED_AT);
    expect(page.tasks[1]?.completedAt).toBe(CODYNC_SAMPLE_INK_COMPLETED_AT);
  });

  it("详情优先用 result，来源说明还没盖提交标识", () => {
    const raw = CODYNC_SAMPLE_THREAD_READ[codyncReadKey("bot-paper", "task-paper-001")];
    const detail = parseThreadRead(raw, { botId: "bot-paper", taskId: "task-paper-001", botName: "纸样助手" });
    expect(detail.result.startsWith("纸样柜按季节分三层")).toBe(true);
    expect(JSON.stringify(detail)).not.toContain("sk-sample");
    const draft = buildCodyncDraft(detail, "main");
    expect(draft.body).toBe(detail.result);
    expect(draft.sourceDescription).toBe(codyncSourceDescription("纸样助手"));
    expect(draft.sourceDescription.startsWith("submission:")).toBe(false);
    expect(draft.referenceTime).toBe(CODYNC_SAMPLE_PAPER_COMPLETED_AT);
    expect(draft.groupId).toBe("main");
  });

  it("同一任务同一分组只对应一条导入记录", () => {
    const record = {
      botId: "bot-paper",
      taskId: "task-paper-001",
      botName: "纸样助手",
      completedAt: CODYNC_SAMPLE_PAPER_COMPLETED_AT,
      groupId: "main",
      submissionId: PAPER_ID,
      title: "整理纸样柜的结论",
    };
    const parsed = parseCodyncImports({ imports: [{ ...record, token: "cdy_mcp_file" }] });
    expect(parsed).toEqual([record]);
    expect(findCodyncImport(parsed, "bot-paper", "task-paper-001", "main")?.submissionId).toBe(PAPER_ID);
    expect(findCodyncImport(parsed, "bot-paper", "task-paper-001", "lab")).toBeNull();
    expect(codyncImportKey("bot-paper", "task-paper-001", "main")).toBe(codyncImportKey("bot-paper", "task-paper-001", " main "));
  });

  it("活动流用来源说明里的提交标识找回这条导入", () => {
    const record = {
      botId: "bot-ink",
      taskId: "task-ink-002",
      botName: "墨线助手",
      completedAt: CODYNC_SAMPLE_INK_COMPLETED_AT,
      groupId: "main",
      submissionId: PAPER_ID,
      title: "墨线对照的结论",
    };
    const stamped = stampSourceDescription(codyncSourceDescription(record.botName), PAPER_ID);
    expect(stamped.startsWith(`submission:${PAPER_ID}`)).toBe(true);
    expect(codyncMarkForSource(stamped, "main", [record])?.taskId).toBe("task-ink-002");
    expect(codyncMarkForSource(stamped, "lab", [record])).toBeNull();
  });
});
