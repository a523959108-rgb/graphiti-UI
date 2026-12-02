import { describe, expect, it } from "vitest";
import type { MemoryFact } from "@graphiti-ui/domain";
import { checkPoints, clientChallenge, matchClientEvidence } from "./batchEvidence";

const questions = [
  {
    key: "1",
    question: "演示展品如何打包？",
    expected: ["source-fact"],
    points: [
      { phrase: "使用防震内衬", ids: ["source-fact"] },
      { phrase: "标记朝上", ids: ["source-fact"] },
    ],
  },
];
const read = (results: unknown, extra = {}) =>
  matchClientEvidence(
    JSON.stringify({
      run: "run",
      group: "lab",
      bot: "reader",
      results,
      ...extra,
    }),
    "run",
    "lab",
    "reader",
    questions,
  );

describe("真实客户端手动回传", () => {
  it("盲测问题单不泄漏期望标识", () => {
    expect(clientChallenge("run", "lab", "reader", questions)).not.toContain("source-fact");
  });
  it("区分命中、未命中、工具失败和缺行", () => {
    expect(
      read([
        {
          key: "1",
          answer: "使用防震内衬，标记朝上",
          facts: ["source-fact"],
        },
      ]),
    ).toEqual({ "1": "要点及引用匹配" });
    expect(read([{ key: "1", answer: "标记朝上", facts: ["source-fact"] }])["1"]).toContain(
      "使用防震内衬（回答需复核）",
    );
    expect(read([{ key: "1", facts: ["another"] }])["1"]).toContain("缺有效引用");
    expect(read([{ key: "1", facts: null }])).toEqual({ "1": "客户端未完成" });
    expect(read([])).toEqual({});
  });
  it("拒绝错组、过期、串助手、未知行和重复行", () => {
    for (const override of [{ run: "old" }, { bot: "other" }, { group: "other" }])
      expect(() => read([], override)).toThrow();
    for (const results of [
      [{ key: "2" }],
      [
        { key: "1", facts: [] },
        { key: "1", facts: [] },
      ],
    ])
      expect(() => read(results)).toThrow();
  });
});

it("分开缺原文、来源错配和事实失效", () => {
  const source = "使用防震内衬，标记朝上";
  const fact = {
    uuid: "fact",
    group_id: "main",
    episodes: ["source"],
    fact: source,
  } as MemoryFact;
  const check = (f: MemoryFact, phrase: string) =>
    checkPoints([phrase], [f], "main", "source", new Date("2026-12-02"), source)[0];
  expect(check(fact, "标记朝上").ids).toEqual(["fact"]);
  expect(check(fact, "拆除内衬").note).toBe("原文未找到该短语");
  expect(check({ ...fact, episodes: [] }, "标记朝上").ids).toEqual([]);
  expect(check({ ...fact, invalid_at: "2026-11-01" }, "标记朝上").note).toContain("失效");
  expect(check({ ...fact, valid_at: "2027-01-01" }, "标记朝上").ids).toEqual([]);
});
