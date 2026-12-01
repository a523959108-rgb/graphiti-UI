import { describe, expect, it } from "vitest";
import { CODYNC_BOT_REVOKED_MESSAGE } from "@graphiti-ui/domain";
import { batchRowFromImport, failedBatchRow, type CodyncImportResult } from "./codyncClient";

const item = { botId: "bot-seal", taskId: "task-seal-004", name: "封存标签的结论", body: "封存标签写着「勿动」。" };

function result(patch: Partial<CodyncImportResult>): CodyncImportResult {
  return {
    duplicate: false,
    receipt: null,
    import: null,
    message: "",
    unconfirmed: false,
    checkHint: "",
    ...patch,
  };
}

describe("批量行怎么从单条导入收口", () => {
  it("成功和重复不能重试，超时只去核对", () => {
    const imported = batchRowFromImport(
      item,
      result({
        message: "已入队",
        receipt: receipt("queued"),
      }),
      200,
    );
    expect(imported.outcome).toBe("imported");
    expect(imported.retryable).toBe(false);
    expect(imported.reconcile).toBe(false);

    const duplicate = batchRowFromImport(item, result({ duplicate: true, message: "已经导入过", receipt: receipt("queued") }), 200);
    expect(duplicate.outcome).toBe("duplicate");
    expect(duplicate.retryable).toBe(false);

    const timedOut = batchRowFromImport(
      item,
      result({
        unconfirmed: true,
        message: "请求超时，尚未确认是否入队。",
        checkHint: "查一下是否已提交",
        receipt: receipt("unconfirmed"),
      }),
      504,
    );
    expect(timedOut.outcome).toBe("unconfirmed");
    expect(timedOut.retryable).toBe(false);
    expect(timedOut.reconcile).toBe(true);
  });

  it("授权撤销是可以显式重试的失败，超时不是", () => {
    const revoked = failedBatchRow(item, CODYNC_BOT_REVOKED_MESSAGE, true);
    expect(revoked).toMatchObject({
      outcome: "failed",
      retryable: true,
      reconcile: false,
      permissionRevoked: true,
      receipt: null,
    });
    expect(revoked.error).toBe(CODYNC_BOT_REVOKED_MESSAGE);
  });
});

function receipt(status: "queued" | "unconfirmed" | "matched") {
  return {
    submissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    groupId: "studio",
    name: "封存标签的结论",
    source: "text" as const,
    sourceDescription: "Codync 封存助手",
    bodyExcerpt: "封存",
    status,
    statusLabel: status === "queued" ? "已入队" : status === "matched" ? "已找到对应片段" : "暂未确认",
    episodeUuid: null,
    episodeName: null,
    submittedAt: "2026-11-30T04:00:00.000Z",
    kind: "write" as const,
    mode: "live" as const,
    original: null,
  };
}
