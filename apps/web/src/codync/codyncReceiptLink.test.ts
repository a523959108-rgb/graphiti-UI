import { describe, expect, it } from "vitest";
import { codyncReceiptLinkPath, codyncTaskByReceiptPath, parseCodyncReceiptLink } from "./codyncClient";

const requested = { botId: "bot-paper", taskId: "task-a", groupId: "main" };

describe("任务回执的读取地址和解析", () => {
  it("地址带上任务、提交标识和实际分组", () => {
    expect(codyncReceiptLinkPath("bot paper", "task/a", " main ")).toBe(
      "/api/codync/tasks/bot%20paper/task%2Fa/receipt?groupId=main",
    );
    expect(codyncTaskByReceiptPath("AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAA11", " lab ")).toBe(
      "/api/codync/receipts/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAA11/task?groupId=lab",
    );
    expect(codyncReceiptLinkPath("bot-paper", "task-a", "main")).not.toContain("/api/memory");
  });

  it("另一条任务或另一个分组的事实不会留下来", () => {
    const parsed = parseCodyncReceiptLink(
      {
        botId: "bot-paper",
        taskId: "task-a",
        groupId: "main",
        submissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
        receiptStatus: "matched",
        statusLabel: "已找到对应片段",
        state: "linked",
        note: "这些事实带有这条回执的片段标识。",
        checkAvailable: false,
        episodeUuid: "ep-a",
        episodeName: "甲",
        facts: [
          { uuid: "fact-a", name: "REMEMBERS", fact: "甲", groupId: "main", episodeUuid: "ep-a" },
          { uuid: "fact-b", name: "REMEMBERS", fact: "乙", groupId: "main", episodeUuid: "ep-b" },
          { uuid: "fact-lab", name: "REMEMBERS", fact: "实验室", groupId: "lab", episodeUuid: "ep-a" },
        ],
      },
      requested,
    );
    expect(parsed?.facts.map((fact) => fact.uuid)).toEqual(["fact-a"]);
    expect(
      parseCodyncReceiptLink(
        { botId: "bot-paper", taskId: "task-b", groupId: "main", state: "linked", facts: [] },
        requested,
      ),
    ).toBeNull();
    expect(
      parseCodyncReceiptLink(
        { botId: "bot-paper", taskId: "task-a", groupId: "lab", state: "received", facts: [] },
        requested,
      ),
    ).toBeNull();
  });
});
