import { describe, expect, it } from "vitest";
import { navigationHash, pageHash, parseAppHash, type AppPage } from "./location";

const PAGES: AppPage[] = [
  "status",
  "query",
  "retrieval",
  "activity",
  "project",
  "codync",
  "write",
  "dispatch",
  "diagnostic",
  "logs",
  "graph",
  "review",
  "timeline",
  "settings",
];

const RECEIPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

describe("一级页面 hash", () => {
  it("每个一级页面都能从自己的 hash 回到原页", () => {
    for (const page of PAGES) {
      const hash = pageHash(page);
      const parsed = parseAppHash(`#${hash}`);
      expect(parsed.fellBack).toBe(false);
      expect(parsed.page).toBe(page);
    }
  });

  it("空 hash 打开状态页，不算坏链接", () => {
    expect(parseAppHash("")).toEqual({ page: "status", submissionId: null, hash: "", fellBack: false });
    expect(parseAppHash("#")).toEqual({ page: "status", submissionId: null, hash: "", fellBack: false });
  });

  it("保留工作台子入口、派单和诊断回执", () => {
    expect(parseAppHash("#workbench")).toMatchObject({ page: "project", fellBack: false, hash: "workbench" });
    expect(parseAppHash("#workbench/draft-1/handoff/run-9")).toMatchObject({
      page: "project",
      fellBack: false,
      hash: "workbench/draft-1/handoff/run-9",
    });
    expect(parseAppHash("#dispatch")).toMatchObject({ page: "dispatch", fellBack: false });
    expect(parseAppHash(`#diagnostic/${RECEIPT.toUpperCase()}`)).toEqual({
      page: "diagnostic",
      submissionId: RECEIPT,
      hash: `diagnostic/${RECEIPT}`,
      fellBack: false,
    });
    expect(parseAppHash("#diagnostic")).toMatchObject({ page: "diagnostic", submissionId: null, fellBack: false });
  });

  it("坏 hash 回落到状态页", () => {
    for (const hash of ["#nope", "#query/extra", "#dispatch/extra", "#diagnostic/not-a-receipt", "#%E0%A4%A", "#查询"]) {
      const parsed = parseAppHash(hash);
      expect(parsed.page).toBe("status");
      expect(parsed.fellBack).toBe(true);
      expect(parsed.submissionId).toBeNull();
      expect(parsed.hash).toBe("status");
    }
  });

  it("再次点开项目工作台时不覆盖已有子路径", () => {
    expect(navigationHash("project", "#workbench/draft-1/inbox")).toBeNull();
    expect(navigationHash("project", "#query")).toBe("workbench");
    expect(navigationHash("codync", "#workbench/draft-1")).toBe("codync");
    expect(navigationHash("diagnostic", "#status", RECEIPT)).toBe(`diagnostic/${RECEIPT}`);
  });
});
