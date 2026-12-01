import { describe, expect, it } from "vitest";
import { CODYNC_BOT_REVOKED_MESSAGE } from "./codyncBatch.js";
import type { CodyncImportRecord } from "./codync.js";
import {
  CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE,
  CODYNC_BATCH_RECOVERY_CHECKED_MESSAGE,
  CODYNC_BATCH_RECOVERY_FOUND_MESSAGE,
  CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE,
  CODYNC_BATCH_RECOVERY_WRITING_MESSAGE,
  beginCodyncBatchRecovery,
  checkCodyncBatchRecovery,
  codyncBatchCheckIds,
  confirmCodyncBatchRecovery,
  emptyCodyncBatchRecoveryDocument,
  failCodyncBatchRecoveryItem,
  lastCodyncBatchGroup,
  loadCodyncBatchRecovery,
  markCodyncBatchItemWriting,
  putCodyncBatchRecovery,
  readCodyncBatchRecoveryReceipts,
  recallCodyncBatchRecovery,
  rememberCodyncBatchRecovery,
  restoreCodyncBatchRecovery,
  selectCodyncBatchRecovery,
  settleCodyncBatchRecovery,
  type CodyncBatchRecoveryEvidence,
  type CodyncBatchRecoveryIo,
  type CodyncBatchRecoveryOutcome,
  type CodyncBatchRecoveryStore,
  type CodyncBatchStoredReceipt,
} from "./codyncBatchRecovery.js";
import { summarizeCodyncBatch } from "./codyncBatch.js";

const NOW = new Date("2026-12-01T08:00:00.000Z");
const LATER = new Date("2026-12-01T08:05:00.000Z");

const PAPER = { botId: "bot-paper", taskId: "task-paper-001", name: "整理纸样柜的结论" };
const INK = { botId: "bot-ink", taskId: "task-ink-002", name: "墨线对照的结论" };
const SEAL = { botId: "bot-seal", taskId: "task-seal-004", name: "封存标签的结论" };
const CLOTH = { botId: "bot-cloth", taskId: "task-cloth-005", name: "暖纸色号的结论" };

const ID_PAPER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const ID_INK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const ID_SEAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";

describe("批量进度只留恢复所需的字段，并按模式和分组分开", () => {
  it("部分成功可以刷新后再读回，密钥和正文不会留下", () => {
    const writing = beginCodyncBatchRecovery({
      mode: "live",
      groupId: " studio ",
      items: [PAPER, INK, SEAL, CLOTH],
      now: NOW,
      id: "batch-partial",
    });
    const settled = settleCodyncBatchRecovery(
      writing,
      [
        outcome(PAPER, "imported", { submissionId: ID_PAPER, receiptStatus: "queued", statusLabel: "已入队", message: "已入队" }),
        outcome(INK, "duplicate", {
          submissionId: ID_INK,
          duplicate: true,
          retryable: true,
          receiptStatus: "queued",
          statusLabel: "已入队",
          message: "这条结论已经导入过这一分组，返回已有回执。",
        }),
        outcome(SEAL, "unconfirmed", {
          submissionId: ID_SEAL,
          receiptStatus: "unconfirmed",
          statusLabel: "暂未确认",
          message: "请求超时，尚未确认是否入队。",
          checkHint: "查一下是否已提交",
        }),
        outcome(CLOTH, "failed", { retryable: false, error: "没有这条已完成的任务" }),
      ],
      LATER,
    );
    expect(settled.groupId).toBe("studio");
    expect(settled.phase).toBe("settled");
    expect(settled.items.map((item) => item.outcome)).toEqual(["imported", "duplicate", "unconfirmed", "failed"]);
    expect(settled.items[1]?.retryable).toBe(false);
    expect(settled.items[2]?.retryable).toBe(false);
    expect(settled.items[2]?.reconcile).toBe(true);
    expect(settled.items[3]?.retryable).toBe(true);
    expect(summarizeCodyncBatch(settled.items.flatMap((item) => (item.outcome ? [{ outcome: item.outcome }] : []))).partial).toBe(
      true,
    );

    const store = memoryStore();
    rememberCodyncBatchRecovery(store, settled);
    const raw = store.read() ?? "";
    expect(raw).not.toContain("body");
    expect(raw).not.toContain("apiKey");
    expect(raw).not.toContain("token");
    expect(raw).not.toContain("纸样柜按季节");
    const loaded = recallCodyncBatchRecovery(store, "live", "studio");
    expect(loaded).toEqual(settled);

    const dirty = JSON.parse(raw) as { batches: Array<{ items: Array<Record<string, unknown>> }> };
    const dirtyItem = dirty.batches[0]?.items[0];
    if (!dirtyItem) throw new Error("没有恢复条目");
    dirtyItem.body = "纸样柜按季节分三层。";
    dirtyItem.token = "cdy_mcp_batch";
    dirtyItem.apiKey = "sk-batch";
    dirtyItem.receipt = { episodeUuid: "secret" };
    store.write(JSON.stringify(dirty));
    const parsed = loadCodyncBatchRecovery(store);
    const first = parsed.batches[0]?.items[0];
    expect(first && "body" in first).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain("sk-batch");
    expect(JSON.stringify(parsed)).not.toContain("cdy_mcp_batch");
    expect(JSON.stringify(parsed)).not.toContain("纸样柜按季节");
  });

  it("切换分组或模式时，只看得到当前范围的最近一批", () => {
    let doc = emptyCodyncBatchRecoveryDocument();
    const liveStudio = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER], now: NOW, id: "live-studio" });
    const liveLab = beginCodyncBatchRecovery({
      mode: "live",
      groupId: "lab",
      items: [INK],
      now: LATER,
      id: "live-lab",
    });
    const sampleStudio = beginCodyncBatchRecovery({
      mode: "sample",
      groupId: "studio",
      items: [SEAL],
      now: LATER,
      id: "sample-studio",
    });
    doc = putCodyncBatchRecovery(doc, liveStudio);
    doc = putCodyncBatchRecovery(doc, liveLab);
    doc = putCodyncBatchRecovery(doc, sampleStudio);
    const replaced = beginCodyncBatchRecovery({
      mode: "live",
      groupId: "studio",
      items: [CLOTH],
      now: LATER,
      id: "live-studio-next",
    });
    doc = putCodyncBatchRecovery(doc, replaced);

    expect(selectCodyncBatchRecovery(doc, "live", "studio")?.id).toBe("live-studio-next");
    expect(selectCodyncBatchRecovery(doc, "live", "studio")?.items.map((item) => item.taskId)).toEqual([CLOTH.taskId]);
    expect(selectCodyncBatchRecovery(doc, "live", "lab")?.items.map((item) => item.taskId)).toEqual([INK.taskId]);
    expect(selectCodyncBatchRecovery(doc, "sample", "studio")?.items.map((item) => item.taskId)).toEqual([SEAL.taskId]);
    expect(selectCodyncBatchRecovery(doc, "sample", "lab")).toBeNull();
    expect(doc.batches.filter((batch) => batch.mode === "live" && batch.groupId === "studio")).toHaveLength(1);
    expect(lastCodyncBatchGroup(doc, "live")).toBe("studio");
    expect(lastCodyncBatchGroup(doc, "sample")).toBe("studio");
  });
});

describe("响应丢失后先对已落库回执", () => {
  it("已经写入但响应没回来时，对上同一条导入记录，不能重试", () => {
    const writing = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER], now: NOW });
    const restored = restoreCodyncBatchRecovery(writing, evidence([importOf(PAPER, "studio", ID_PAPER)], [receipt(ID_PAPER, "queued")]), LATER);
    expect(restored.items[0]).toMatchObject({
      progress: "settled",
      outcome: "imported",
      submissionId: ID_PAPER,
      retryable: false,
      reconcile: false,
      message: CODYNC_BATCH_RECOVERY_FOUND_MESSAGE,
    });
    expect(restored.phase).toBe("settled");
  });

  it("超时回执也先读落库结果，仍然只核对、不重试", () => {
    const writing = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [SEAL], now: NOW });
    const restored = restoreCodyncBatchRecovery(
      writing,
      evidence([importOf(SEAL, "studio", ID_SEAL)], [receipt(ID_SEAL, "unconfirmed")]),
      LATER,
    );
    expect(restored.items[0]).toMatchObject({
      outcome: "unconfirmed",
      submissionId: ID_SEAL,
      retryable: false,
      reconcile: true,
    });
  });

  it("刷新发生在写入途中时，只结算已经落库的条目", () => {
    const writing = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER, INK, SEAL], now: NOW });
    const restored = restoreCodyncBatchRecovery(
      writing,
      evidence(
        [importOf(PAPER, "studio", ID_PAPER), importOf(INK, "studio", ID_INK)],
        [receipt(ID_PAPER, "matched", "已找到对应片段"), receipt(ID_INK, "unconfirmed")],
      ),
      LATER,
    );
    expect(restored.items.map((item) => item.outcome)).toEqual(["imported", "unconfirmed", null]);
    expect(restored.items[2]).toMatchObject({
      progress: "writing",
      retryable: false,
      submissionId: "",
      message: CODYNC_BATCH_RECOVERY_WRITING_MESSAGE,
    });
    expect(restored.phase).toBe("writing");
    const summary = summarizeCodyncBatch([
      { outcome: "imported" },
      { outcome: "unconfirmed" },
      { outcome: "unconfirmed" },
    ]);
    expect(summary.partial).toBe(true);
  });

  it("别的模式或别的分组里的回执不会填进当前范围", () => {
    const sample = beginCodyncBatchRecovery({ mode: "sample", groupId: "studio", items: [PAPER], now: NOW });
    const liveReceipt = receipt(ID_PAPER, "queued");
    const untouched = restoreCodyncBatchRecovery(sample, evidence([importOf(PAPER, "studio", ID_PAPER)], [liveReceipt]), LATER);
    expect(untouched).toBe(sample);
    expect(untouched.items[0]?.submissionId).toBe("");

    const otherGroup = beginCodyncBatchRecovery({ mode: "live", groupId: "lab", items: [PAPER], now: NOW });
    const stillWriting = restoreCodyncBatchRecovery(
      otherGroup,
      evidence([importOf(PAPER, "studio", ID_PAPER)], [liveReceipt]),
      LATER,
    );
    expect(stillWriting.items[0]?.progress).toBe("writing");
    expect(stillWriting.items[0]?.submissionId).toBe("");
  });

  it("同一条任务沿用原来的导入去重键，对上之后不再标成可重试", () => {
    expect(() => beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER, PAPER], now: NOW })).toThrow(/两次/);
    const once = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER], now: NOW });
    const restored = restoreCodyncBatchRecovery(once, evidence([importOf(PAPER, "studio", ID_PAPER)], [receipt(ID_PAPER, "queued")]), LATER);
    expect(restored.items).toHaveLength(1);
    expect(restored.items[0]?.submissionId).toBe(ID_PAPER);
    expect(restored.items[0]?.retryable).toBe(false);
    const retry = markCodyncBatchItemWriting(restored, PAPER.botId, PAPER.taskId, LATER);
    const again = restoreCodyncBatchRecovery(retry, evidence([importOf(PAPER, "studio", ID_PAPER)], [receipt(ID_PAPER, "queued")]), LATER);
    expect(again.items[0]?.submissionId).toBe(ID_PAPER);
    expect(failCodyncBatchRecoveryItem(again, PAPER, "写入失败", false, LATER)).toBe(again);
  });
});

describe("核对未确认项", () => {
  it("服务读不到回执时保持原进度，也不去核对", async () => {
    const writing = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER, SEAL], now: NOW });
    let checked = false;
    const result = await checkCodyncBatchRecovery(
      writing,
      {
        readEvidence: async () => {
          throw new Error("connect ECONNREFUSED");
        },
        checkSubmission: async () => {
          checked = true;
          throw new Error("不应该核对");
        },
      },
      LATER,
    );
    expect(checked).toBe(false);
    expect(result.record).toBe(writing);
    expect(result.error).toBe(CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE);
    const read = await readCodyncBatchRecoveryReceipts(writing, resultIo(async () => {
      throw new Error("unavailable");
    }), LATER);
    expect(read.record).toBe(writing);
    expect(read.error).toBe(CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE);
  });

  it("重复点击只重复读取，未确认的状态不会变成新的提交", async () => {
    const settled = settleCodyncBatchRecovery(
      beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER, SEAL], now: NOW }),
      [
        outcome(PAPER, "imported", { submissionId: ID_PAPER, receiptStatus: "queued", statusLabel: "已入队" }),
        outcome(SEAL, "unconfirmed", { submissionId: ID_SEAL, receiptStatus: "unconfirmed", statusLabel: "暂未确认" }),
      ],
      NOW,
    );
    const calls: string[] = [];
    const io = tracker(calls, evidence([importOf(SEAL, "studio", ID_SEAL)], [receipt(ID_SEAL, "unconfirmed")]), async (submissionId) => {
      expect(submissionId).toBe(ID_SEAL);
      return {
        submissionId,
        status: "unconfirmed" as const,
        statusLabel: "暂未确认",
        groupId: "studio",
        mode: "live" as const,
      };
    });
    const first = await checkCodyncBatchRecovery(settled, io, LATER);
    const second = await checkCodyncBatchRecovery(first.record, io, new Date("2026-12-01T09:00:00.000Z"));
    expect(second.record).toEqual(first.record);
    expect(second.record.items[1]).toMatchObject({ outcome: "unconfirmed", submissionId: ID_SEAL, retryable: false });
    expect(calls).toEqual(["read", `check:${ID_SEAL}`, "read", `check:${ID_SEAL}`]);
    expect(calls.some((call) => call.startsWith("submit"))).toBe(false);
  });

  it("写入途中先核对，没有回执才允许重试；再次核对对上后取消重试", async () => {
    const writing = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER, SEAL], now: NOW });
    let imports = [importOf(PAPER, "studio", ID_PAPER)];
    let receipts = [receipt(ID_PAPER, "queued")];
    const calls: string[] = [];
    const io: CodyncBatchRecoveryIo = {
      readEvidence: async () => {
        calls.push("read");
        return evidence(imports, receipts);
      },
      checkSubmission: async (submissionId) => {
        calls.push(`check:${submissionId}`);
        return {
          submissionId,
          status: "matched",
          statusLabel: "已找到对应片段",
          groupId: "studio",
          mode: "live",
        };
      },
    };
    const first = await checkCodyncBatchRecovery(writing, io, LATER);
    expect(first.record.items[0]).toMatchObject({ outcome: "imported", submissionId: ID_PAPER, retryable: false });
    expect(first.record.items[1]).toMatchObject({
      progress: "absent",
      outcome: "failed",
      retryable: true,
      error: CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE,
    });
    expect(calls).toEqual(["read"]);

    imports = [...imports, importOf(SEAL, "studio", ID_SEAL)];
    receipts = [...receipts, receipt(ID_SEAL, "queued")];
    const second = await checkCodyncBatchRecovery(first.record, io, new Date("2026-12-01T08:06:00.000Z"));
    expect(second.record.items[1]).toMatchObject({
      outcome: "imported",
      submissionId: ID_SEAL,
      retryable: false,
      progress: "settled",
    });
    expect(second.record.items[1]?.submissionId).toBe(ID_SEAL);
    expect(calls).toEqual(["read", "read"]);
  });

  it("未确认项核对到片段后不再提供核对，服务失败时不改成可重试", async () => {
    const settled = settleCodyncBatchRecovery(
      beginCodyncBatchRecovery({ mode: "sample", groupId: "studio", items: [SEAL], now: NOW }),
      [outcome(SEAL, "unconfirmed", { submissionId: ID_SEAL, receiptStatus: "unconfirmed", statusLabel: "暂未确认" })],
      NOW,
    );
    expect(codyncBatchCheckIds(settled)).toEqual([ID_SEAL]);
    const matched = confirmCodyncBatchRecovery(
      settled,
      evidence([importOf(SEAL, "studio", ID_SEAL)], [receipt(ID_SEAL, "unconfirmed")]),
      [
        {
          submissionId: ID_SEAL,
          status: "matched",
          statusLabel: "已找到对应片段",
          groupId: "studio",
          mode: "sample",
        },
      ],
      LATER,
    );
    expect(matched.items[0]).toMatchObject({
      outcome: "imported",
      reconcile: false,
      retryable: false,
      message: CODYNC_BATCH_RECOVERY_CHECKED_MESSAGE,
      receiptStatus: "matched",
    });

    const revoked = settleCodyncBatchRecovery(
      beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [CLOTH], now: NOW }),
      [outcome(CLOTH, "failed", { error: CODYNC_BOT_REVOKED_MESSAGE, permissionRevoked: true })],
      NOW,
    );
    let checks = 0;
    const kept = await checkCodyncBatchRecovery(
      revoked,
      {
        readEvidence: async () => evidence([], []),
        checkSubmission: async () => {
          checks += 1;
          throw new Error("服务不可用");
        },
      },
      LATER,
    );
    expect(checks).toBe(0);
    expect(kept.record.items[0]).toMatchObject({
      outcome: "failed",
      retryable: true,
      permissionRevoked: true,
      error: CODYNC_BOT_REVOKED_MESSAGE,
    });

    const wrongMode = confirmCodyncBatchRecovery(
      settled,
      evidence([], []),
      [{ submissionId: ID_SEAL, status: "matched", statusLabel: "已找到对应片段", groupId: "studio", mode: "live" }],
      LATER,
    );
    expect(wrongMode.items[0]?.outcome).toBe("unconfirmed");
  });
});

function outcome(
  task: { botId: string; taskId: string; name: string },
  kind: CodyncBatchRecoveryOutcome["outcome"],
  patch: Partial<CodyncBatchRecoveryOutcome> = {},
): CodyncBatchRecoveryOutcome {
  return {
    botId: task.botId,
    taskId: task.taskId,
    name: task.name,
    outcome: kind,
    retryable: kind === "failed",
    reconcile: kind === "unconfirmed",
    permissionRevoked: false,
    duplicate: kind === "duplicate",
    message: "",
    error: "",
    checkHint: "",
    submissionId: "",
    receiptStatus: null,
    statusLabel: "",
    ...patch,
  };
}

function importOf(
  task: { botId: string; taskId: string; name: string },
  groupId: string,
  submissionId: string,
): CodyncImportRecord {
  return {
    botId: task.botId,
    taskId: task.taskId,
    botName: "纸样助手",
    completedAt: "2026-11-30T16:40:00.000Z",
    groupId,
    submissionId,
    title: task.name,
  };
}

function receipt(
  submissionId: string,
  status: CodyncBatchStoredReceipt["status"],
  statusLabel = status === "queued" ? "已入队" : status === "matched" ? "已找到对应片段" : "暂未确认",
): CodyncBatchStoredReceipt {
  return { submissionId, groupId: "studio", mode: "live", status, statusLabel };
}

function evidence(
  imports: CodyncImportRecord[],
  receipts: CodyncBatchStoredReceipt[],
): CodyncBatchRecoveryEvidence {
  return { imports, receipts };
}

function memoryStore(): CodyncBatchRecoveryStore {
  let raw: string | null = null;
  return {
    read: () => raw,
    write: (serialized) => {
      raw = serialized;
    },
  };
}

function tracker(
  calls: string[],
  found: CodyncBatchRecoveryEvidence,
  check: CodyncBatchRecoveryIo["checkSubmission"],
): CodyncBatchRecoveryIo {
  return {
    readEvidence: async () => {
      calls.push("read");
      return found;
    },
    checkSubmission: async (submissionId) => {
      calls.push(`check:${submissionId}`);
      return check(submissionId);
    },
  };
}

function resultIo(readEvidence: CodyncBatchRecoveryIo["readEvidence"]): Pick<CodyncBatchRecoveryIo, "readEvidence"> {
  return { readEvidence };
}
