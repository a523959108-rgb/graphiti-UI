import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import { RetrievalBook } from "./retrieval.js";
import { presentRetrievalSuite, selectRetrievalSuite } from "./retrievalSuite.js";
import { buildRegressionReports, retrievalConnectionIdentity } from "./retrievalRegression.js";

const AT = "2026-03-15T04:00:00.000Z";

function bookOf() {
  const book = new RetrievalBook(() => new Date(AT));
  const north = book.createCase({
    title: "同名项目",
    query: "验收同名项目",
    groupId: "main",
    topK: 5,
    includes: [{ uuid: "jia", fact: "由甲负责的正文", name: "验收负责人" }],
  });
  const south = book.createCase({
    title: "同名项目",
    query: "验收同名项目",
    groupId: "field",
    topK: 5,
    includes: [{ uuid: "yi", fact: "由乙负责的正文", name: "验收负责人" }],
  });
  const later = book.createCase({
    title: "同名项目",
    query: "检索探针",
    groupId: "main",
    topK: 5,
    includes: [{ uuid: "probe" }],
  });
  return { book, north, south, later };
}

describe("按分组选择检索用例", () => {
  it("同名查询只留下所选分组，顺序跟用例簿一致", () => {
    const { book, north, south, later } = bookOf();
    const cases = book.list();
    expect(selectRetrievalSuite(cases, { groupId: "main" })).toEqual({
      mode: "group",
      groupId: "main",
      caseIds: [north.id, later.id],
    });
    expect(selectRetrievalSuite(cases, { groupId: "main", caseIds: [later.id, north.id, north.id] }).caseIds).toEqual([
      north.id,
      later.id,
    ]);
    expect(selectRetrievalSuite(cases, {}).caseIds).toEqual([north.id, south.id, later.id]);
    expect(book.list().map((item) => item.lastRanAt)).toEqual([null, null, null]);
  });

  it("空范围、缺少分组和范围外编号都不会挑出别的用例", () => {
    const { book, north, south } = bookOf();
    const cases = book.list();
    expect(selectRetrievalSuite(cases, { groupId: "vacant" })).toEqual({
      mode: "empty",
      groupId: "vacant",
      caseIds: [],
    });
    expect(selectRetrievalSuite(cases, { groupId: "main", caseIds: [] })).toEqual({
      mode: "empty",
      groupId: "main",
      caseIds: [],
    });
    expect(() => selectRetrievalSuite(cases, { caseIds: [north.id] })).toThrow(SettingsError);
    expect(() => selectRetrievalSuite(cases, { groupId: "main", caseIds: [north.id, south.id] })).toThrow(/不在分组 main/);
    expect(book.get(north.id)?.lastRanAt).toBeNull();
  });

  it("导出的 JSON 只有排名和对照，不带事实正文", () => {
    const { book, north } = bookOf();
    const ran = book.applySuccess(north.id, [
      {
        uuid: "jia",
        fact: "由甲负责的正文",
        name: "验收负责人",
        valid_at: "2026-01-01T00:00:00.000Z",
        invalid_at: null,
        episodes: ["来源原文不该进下载"],
      },
    ]);
    const connection = retrievalConnectionIdentity({ mode: "sample", mcpUrl: "http://127.0.0.1:8765/mcp" });
    const built = buildRegressionReports({ cases: [ran], baselines: [], connection });
    const view = presentRetrievalSuite({
      scope: { mode: "cases", groupId: "main", caseIds: [north.id] },
      cases: [ran],
      reports: built.reports,
      summary: built.summary,
      exportedAt: AT,
    });
    expect(view.scoped[0]?.expectations[0]?.fact).toContain("由甲负责");
    const dumped = JSON.stringify(view.download);
    expect(dumped).not.toContain("由甲负责");
    expect(dumped).not.toContain("验收负责人");
    expect(dumped).not.toContain("来源原文");
    expect(dumped).not.toContain("\"fact\"");
    expect(view.download.cases[0]?.raw).toEqual([{ uuid: "jia", rank: 1 }]);
    expect(view.download.summary.total).toBe(1);
  });
});
