import { describe, expect, it } from "vitest";
import { retrievalSuiteDocument, retrievalSuiteFilename } from "./retrievalSuiteClient";
import type { RetrievalSuiteDownload } from "@graphiti-ui/domain";

describe("检索范围结果下载", () => {
  it("文件名去掉路径字符，正文就是脱敏后的 JSON", () => {
    expect(retrievalSuiteFilename("main")).toBe("retrieval-suite-main.json");
    expect(retrievalSuiteFilename("field/../secret")).toBe("retrieval-suite-field..secret.json");
    expect(retrievalSuiteFilename("")).toBe("retrieval-suite-group.json");
    const download = {
      version: 1,
      exportedAt: "2026-03-15T04:00:00.000Z",
      scope: { mode: "cases", groupId: "main", caseIds: ["case-1"] },
      summary: {
        status: "none",
        total: 1,
        match: 0,
        regression: 0,
        recovered: 0,
        partial: 0,
        isolated: 0,
        drift: 0,
        none: 1,
        waiting: 0,
      },
      cases: [],
      reports: [],
    } as RetrievalSuiteDownload;
    expect(retrievalSuiteDocument(download)).toBe(`${JSON.stringify(download, null, 2)}\n`);
    expect(retrievalSuiteDocument(download)).not.toContain("由甲负责");
  });
});
