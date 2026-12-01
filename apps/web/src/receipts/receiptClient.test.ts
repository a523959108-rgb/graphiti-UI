import { describe, expect, it } from "vitest";
import { RECEIPT_HISTORY_PAGE_SIZE, receiptCheckPath, receiptDetailPath, receiptHistoryPath } from "./receiptClient";

describe("回执历史请求", () => {
  it("列表、详情和核对都带上分组，核对仍走原来的只读路径", () => {
    const groupId = "lab";
    const submissionId = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAA12";
    expect(receiptHistoryPath({ groupId: "main", query: "同名备忘", status: "queued", kind: "write", limit: 2 })).toBe(
      "/api/receipts?groupId=main&status=queued&kind=write&q=%E5%90%8C%E5%90%8D%E5%A4%87%E5%BF%98&limit=2",
    );
    expect(receiptHistoryPath({ groupId: "main" })).toBe("/api/receipts?groupId=main");
    expect(receiptHistoryPath({ groupId: "main", limit: RECEIPT_HISTORY_PAGE_SIZE }).includes("groupId=main")).toBe(true);
    expect(receiptDetailPath(submissionId, groupId)).toBe(
      `/api/receipts/${encodeURIComponent(submissionId)}?groupId=${encodeURIComponent(groupId)}`,
    );
    expect(receiptCheckPath(submissionId, "main")).toBe(
      `/api/receipts/${encodeURIComponent(submissionId)}/check?groupId=main`,
    );
    expect(receiptCheckPath(submissionId)).toBe(`/api/receipts/${encodeURIComponent(submissionId)}/check`);
    expect(receiptCheckPath(submissionId, "main")).not.toContain("/api/memory");
  });
});
