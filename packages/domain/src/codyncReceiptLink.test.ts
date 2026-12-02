import { describe, expect, it } from "vitest";
import { codyncTaskForReceipt, presentCodyncReceiptLink } from "./codyncReceiptLink.js";
import type { CodyncImportRecord } from "./codync.js";
import type { MemoryFact } from "./types.js";
import type { WriteReceipt } from "./receipt.js";

const BOT = "bot-paper";
const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11";
const ID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb12";
const ID_LAB = "cccccccc-cccc-4ccc-8ccc-cccccccccc13";

function record(patch: Partial<CodyncImportRecord> = {}): CodyncImportRecord {
  return {
    botId: BOT,
    taskId: "task-a",
    botName: "纸样助手",
    completedAt: "2026-11-30T16:40:00.000Z",
    groupId: "main",
    submissionId: ID_A,
    title: "整理纸样柜的结论",
    ...patch,
  };
}

function receipt(patch: Partial<WriteReceipt> = {}): WriteReceipt {
  return {
    submissionId: ID_A,
    name: "整理纸样柜的结论",
    groupId: "main",
    submittedAt: "2026-11-30T04:00:00.000Z",
    status: "matched",
    source: "text",
    sourceDescription: "Codync 纸样助手",
    bodyExcerpt: "甲",
    episodeUuid: "ep-a",
    episodeName: "甲",
    kind: "write",
    original: null,
    mode: "live",
    ...patch,
  };
}

function fact(patch: Partial<MemoryFact> = {}): MemoryFact {
  return {
    uuid: "fact-a",
    name: "REMEMBERS",
    fact: "纸样甲在上层。",
    source_node_uuid: "n1",
    target_node_uuid: "n2",
    group_id: "main",
    created_at: null,
    valid_at: null,
    invalid_at: null,
    expired_at: null,
    episodes: ["ep-a"],
    attributes: {},
    ...patch,
  };
}

describe("Codync 回执和事实只按精确标识对齐", () => {
  it("同一 Bot 的两条任务不会串回执或事实", () => {
    const taskA = record({ taskId: "task-a", submissionId: ID_A, title: "甲" });
    const taskB = record({ taskId: "task-b", submissionId: ID_B, title: "乙" });
    const facts = [
      fact({ uuid: "fact-a", fact: "纸样甲在上层。", episodes: ["ep-a"] }),
      fact({ uuid: "fact-b", fact: "纸样乙在下层。", episodes: ["ep-b"], group_id: "main" }),
      fact({ uuid: "fact-name", fact: "纸样甲在上层。", episodes: ["ep-other"] }),
    ];
    const linkedA = presentCodyncReceiptLink({
      record: taskA,
      receipt: receipt({ submissionId: ID_A, episodeUuid: "ep-a" }),
      facts,
    });
    const linkedB = presentCodyncReceiptLink({
      record: taskB,
      receipt: receipt({ submissionId: ID_B, episodeUuid: "ep-b", bodyExcerpt: "乙" }),
      facts,
    });
    const crossed = presentCodyncReceiptLink({
      record: taskA,
      receipt: receipt({ submissionId: ID_B, episodeUuid: "ep-b" }),
      facts,
    });

    expect(linkedA.facts.map((item) => item.uuid)).toEqual(["fact-a"]);
    expect(linkedA.submissionId).toBe(ID_A);
    expect(linkedB.facts.map((item) => item.fact)).toEqual(["纸样乙在下层。"]);
    expect(linkedB.submissionId).toBe(ID_B);
    expect(crossed.state).toBe("absent");
    expect(crossed.facts).toEqual([]);
    expect(crossed.episodeUuid).toBeNull();
  });

  it("同一任务导入两个分组不会串结果", () => {
    const main = record({ groupId: "main", submissionId: ID_A });
    const lab = record({ groupId: "lab", submissionId: ID_LAB });
    const facts = [
      fact({ uuid: "fact-main", fact: "纸样在主分组。", episodes: ["ep-main"], group_id: "main" }),
      fact({ uuid: "fact-lab", fact: "纸样在实验室。", episodes: ["ep-lab"], group_id: "lab" }),
      fact({ uuid: "fact-wrong-group", fact: "纸样在主分组。", episodes: ["ep-main"], group_id: "lab" }),
    ];
    const mainLink = presentCodyncReceiptLink({
      record: main,
      receipt: receipt({ groupId: "main", episodeUuid: "ep-main" }),
      facts,
    });
    const labLink = presentCodyncReceiptLink({
      record: lab,
      receipt: receipt({ submissionId: ID_LAB, groupId: "lab", episodeUuid: "ep-lab" }),
      facts,
    });
    const wrongReceipt = presentCodyncReceiptLink({
      record: main,
      receipt: receipt({ submissionId: ID_A, groupId: "lab", episodeUuid: "ep-lab" }),
      facts,
    });

    expect(mainLink.groupId).toBe("main");
    expect(mainLink.facts.map((item) => item.uuid)).toEqual(["fact-main"]);
    expect(labLink.facts.map((item) => item.uuid)).toEqual(["fact-lab"]);
    expect(wrongReceipt.state).toBe("absent");
    expect(wrongReceipt.facts).toEqual([]);
  });

  it("旧回执和待索引没有事实时提示准确", () => {
    const named = [
      fact({ uuid: "fact-by-name", fact: "整理纸样柜的结论", episodes: [] }),
      fact({ uuid: "fact-other", fact: "别的片段", episodes: ["ep-other"] }),
    ];
    const legacy = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "matched", episodeUuid: null, episodeName: null }),
      facts: named,
    });
    const received = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "queued", episodeUuid: null, episodeName: null, mode: "live" }),
      facts: named,
    });
    const sampleReceived = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "queued", episodeUuid: null, episodeName: null, mode: "sample" }),
      facts: named,
    });
    const pending = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "queued", episodeUuid: "ep-a", mode: "live" }),
      facts: named,
    });
    const unconfirmed = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "unconfirmed", episodeUuid: null, episodeName: null }),
      facts: named,
    });

    expect(legacy.state).toBe("legacy");
    expect(legacy.facts).toEqual([]);
    expect(legacy.note).toContain("没有片段标识");
    expect(legacy.note).not.toContain("fact-by-name");
    expect(legacy.checkAvailable).toBe(true);
    expect(legacy.statusLabel).toBe("已找到对应片段");

    expect(received.state).toBe("received");
    expect(received.facts).toEqual([]);
    expect(received.note).toContain("Graphiti 已接收");
    expect(received.note).toContain("待索引");
    expect(received.statusLabel).toBe("已入队");

    expect(sampleReceived.note).toContain("样例");
    expect(sampleReceived.note).toContain("待索引");
    expect(sampleReceived.note).not.toContain("Graphiti 已接收");

    expect(pending.state).toBe("pending-index");
    expect(pending.facts).toEqual([]);
    expect(pending.note).toContain("待索引");
    expect(pending.episodeUuid).toBe("ep-a");

    expect(unconfirmed.state).toBe("unconfirmed");
    expect(unconfirmed.facts).toEqual([]);
    expect(unconfirmed.note).toContain("尚未确认");
  });

  it("片段标识对上才列出事实，读失败不说成没有事实", () => {
    const linked = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt(),
      facts: [
        fact(),
        fact({ uuid: "fact-blank-group", group_id: "" }),
        fact({ uuid: " ", episodes: ["ep-a"] }),
        fact({ uuid: "fact-a", fact: "重复的一条" }),
      ],
    });
    const unlinked = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "matched" }),
      facts: [fact({ episodes: [] }), fact({ uuid: "fact-else", episodes: ["ep-else"] })],
    });
    const unreadable = presentCodyncReceiptLink({
      record: record(),
      receipt: receipt({ status: "queued" }),
      facts: [fact({ episodes: [] })],
      factReadNote: "关联事实没有读到（超时）。",
    });

    expect(linked.state).toBe("linked");
    expect(linked.facts).toEqual([
      {
        uuid: "fact-a",
        name: "REMEMBERS",
        fact: "纸样甲在上层。",
        groupId: "main",
        episodeUuid: "ep-a",
      },
    ]);
    expect(linked.checkAvailable).toBe(false);
    expect(unlinked.state).toBe("unlinked");
    expect(unlinked.facts).toEqual([]);
    expect(unlinked.checkAvailable).toBe(true);
    expect(unreadable.state).toBe("unreadable");
    expect(unreadable.facts).toEqual([]);
    expect(unreadable.note).toContain("没有读到");
    expect(unreadable.note).toContain("不能把这次失败当成没有事实");
    expect(unreadable.note).not.toContain("待索引");
  });

  it("从回执回到原任务时，提交标识和分组要同时命中", () => {
    const imports = [
      record({ taskId: "task-a", submissionId: ID_A, groupId: "main", title: "甲" }),
      record({ taskId: "task-b", submissionId: ID_B, groupId: "main", title: "乙" }),
      record({ taskId: "task-a", submissionId: ID_LAB, groupId: "lab", title: "甲的实验室" }),
    ];
    expect(codyncTaskForReceipt(imports, ID_A.toUpperCase(), " main ")?.taskId).toBe("task-a");
    expect(codyncTaskForReceipt(imports, ID_A, " main ")?.groupId).toBe("main");
    expect(codyncTaskForReceipt(imports, ID_B, "main")?.title).toBe("乙");
    expect(codyncTaskForReceipt(imports, ID_A, "lab")).toBeNull();
    expect(codyncTaskForReceipt(imports, ID_LAB, "lab")?.title).toBe("甲的实验室");
    expect(codyncTaskForReceipt(imports, "not-a-uuid", "main")).toBeNull();
    expect(
      codyncTaskForReceipt(
        [record({ submissionId: ID_A }), record({ taskId: "task-copy", submissionId: ID_A })],
        ID_A,
        "main",
      ),
    ).toBeNull();
  });
});
