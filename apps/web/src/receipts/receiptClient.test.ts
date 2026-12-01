import { describe, expect, it } from "vitest";
import {
  RECEIPT_HISTORY_PAGE_SIZE,
  receiptCheckPath,
  receiptDetailPath,
  receiptDetailRequestId,
  receiptHistoryPath,
  receiptListInScope,
  receiptResponseCurrent,
  receiptTraceTarget,
  type ReceiptHistoryPage,
} from "./receiptClient";
import type { PublicReceipt } from "@graphiti-ui/domain";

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

const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
const NORTH = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";

function page(groupId: string, mode: "sample" | "live", ids: string[]): ReceiptHistoryPage {
  return {
    mode,
    groupId,
    receipts: ids.map((submissionId) => ({ submissionId }) as PublicReceipt),
    total: ids.length,
    limit: 10,
    nextCursor: null,
  };
}

function detail(groupId: string, mode: "sample" | "live", submissionId: string, episodeUuid: string | null) {
  return { groupId, mode, submissionId, episodeUuid };
}

describe("回执范围切换", () => {
  it("新分组的空列表不会为旧回执请求详情或溯源", () => {
    const oldDetail = detail("studio", "sample", STUDIO, "ep-studio");
    const empty = page("north", "sample", []);
    const scope = { mode: "sample" as const, groupId: "north" };
    expect(receiptListInScope(empty, scope)).toBe(true);
    expect(receiptDetailRequestId(empty, STUDIO, scope)).toBeNull();
    expect(receiptDetailRequestId(null, STUDIO, scope)).toBeNull();
    expect(receiptTraceTarget(oldDetail, null, scope)).toBeNull();
    expect(receiptTraceTarget(oldDetail, STUDIO, scope)).toBeNull();
  });

  it("旧详情迟到时不能因为切回原分组就写回去", () => {
    const firstVisit = 1;
    const left = 2;
    const returned = 3;
    expect(receiptResponseCurrent(firstVisit, returned)).toBe(false);
    expect(receiptResponseCurrent(left, returned)).toBe(false);
    expect(receiptResponseCurrent(returned, returned)).toBe(true);
    const scope = { mode: "sample" as const, groupId: "studio" };
    expect(receiptDetailRequestId(page("studio", "sample", [STUDIO]), STUDIO, scope)).toBe(STUDIO);
    expect(receiptTraceTarget(detail("studio", "sample", STUDIO, "ep-studio"), STUDIO, scope)).toEqual({
      groupId: "studio",
      episodeUuid: "ep-studio",
    });
  });

  it("模式不一致时不沿用另一边的选中项", () => {
    const samplePage = page("studio", "sample", [STUDIO]);
    const liveScope = { mode: "live" as const, groupId: "studio" };
    expect(receiptListInScope(samplePage, liveScope)).toBe(false);
    expect(receiptDetailRequestId(samplePage, STUDIO, liveScope)).toBeNull();
    expect(receiptTraceTarget(detail("studio", "sample", STUDIO, "ep-studio"), STUDIO, liveScope)).toBeNull();
    expect(receiptDetailRequestId(samplePage, NORTH, { mode: "sample", groupId: "studio" })).toBeNull();
  });
});
