import { describe, expect, it } from "vitest";
import { ACCEPTANCE_SAMPLE_IDS, acceptanceSampleCases } from "./acceptanceSamples.js";
import { RetrievalBook, groupRetrievalCases, retrievalComparison, retrievalVerdict } from "./retrieval.js";
import {
  SAMPLE_ACCEPTANCE_ALIAS_FIELD,
  SAMPLE_ACCEPTANCE_ALIAS_MAIN,
  SAMPLE_ACCEPTANCE_ALIAS_QUERY,
  SAMPLE_ACCEPTANCE_EPISODE_ALIAS_MAIN,
  SAMPLE_ACCEPTANCE_FIELD_GROUP,
  SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
  SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
  SAMPLE_ACCEPTANCE_HANDOFF_QUERY,
  SAMPLE_ACCEPTANCE_OVERLAP_LEFT,
  SAMPLE_ACCEPTANCE_OVERLAP_QUERY,
  SAMPLE_ACCEPTANCE_OVERLAP_RIGHT,
  SAMPLE_ACCEPTANCE_SHEN_EXPIRED_AT,
  SAMPLE_MCP_TIMEOUT_QUERY,
  SAMPLE_RETRIEVAL_QUERY,
  SAMPLE_RETRIEVAL_RANK,
  SampleMemory,
} from "./sample.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const LATER = new Date("2026-11-30T05:00:00.000Z");
const AFTER = new Date("2026-11-30T06:00:00.000Z");

function installed(times: Date[] = [NOW]): { memory: SampleMemory; book: RetrievalBook } {
  let index = 0;
  const book = new RetrievalBook(() => times[Math.min(index++, times.length - 1)] ?? NOW);
  for (const draft of acceptanceSampleCases()) book.replaceCase(draft);
  return { memory: new SampleMemory(NOW), book };
}

function runAll(memory: SampleMemory, book: RetrievalBook) {
  for (const item of book.list()) {
    book.applySuccess(item.id, memory.searchFacts(item.query, item.groupId, item.topK));
  }
}

describe("项目记忆验收套件", () => {
  it("一个分组可以保存多条用例，旧的预期命中仍按查询词合并", () => {
    const book = new RetrievalBook(() => NOW);
    const first = book.createCase({
      title: "甲",
      query: "验收同名项目",
      groupId: "main",
      topK: 5,
      checkedAt: "2026-07-01T04:00:00.000Z",
      includes: [{ uuid: "fact-a" }],
      excludes: [{ uuid: "fact-b" }],
    });
    const second = book.createCase({
      title: "乙",
      query: "验收同名项目",
      groupId: "main",
      topK: 5,
      checkedAt: "2026-08-01T04:00:00.000Z",
      includes: [{ uuid: "fact-a" }],
    });
    expect(first.id).not.toBe(second.id);
    expect(groupRetrievalCases(book.list())).toEqual([
      expect.objectContaining({
        groupId: "main",
        cases: [expect.objectContaining({ id: first.id }), expect.objectContaining({ id: second.id })],
      }),
    ]);

    book.expect({ query: "探针", groupId: "main", topK: 4, uuid: "legacy-a" });
    book.expect({ query: "探针", groupId: "main", topK: 4, uuid: "legacy-b" });
    const legacy = book.list().filter((item) => item.title === "");
    expect(legacy).toHaveLength(1);
    expect(legacy[0]?.expectations.map((item) => item.uuid)).toEqual(["legacy-a", "legacy-b"]);
    expect(book.list().filter((item) => item.groupId === "main")).toHaveLength(3);
  });

  it("两个分组的同名项目：通过只认本组，故意失败会漏召回并错误纳入", () => {
    const { memory, book } = installed();
    const mainFacts = memory.searchFacts(SAMPLE_ACCEPTANCE_ALIAS_QUERY, "main", 10);
    const fieldFacts = memory.searchFacts(SAMPLE_ACCEPTANCE_ALIAS_QUERY, SAMPLE_ACCEPTANCE_FIELD_GROUP, 10);
    expect(mainFacts.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_ALIAS_MAIN]);
    expect(fieldFacts.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_ALIAS_FIELD]);

    runAll(memory, book);
    const passed = book.get(ACCEPTANCE_SAMPLE_IDS.aliasPass);
    const failed = book.get(ACCEPTANCE_SAMPLE_IDS.aliasFail);
    expect(retrievalVerdict(passed!)).toBe("passed");
    expect(passed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_ALIAS_MAIN)).toMatchObject({
      role: "include",
      outcome: "hit",
      decisionOutcome: "hit",
      rank: 1,
      decisionRank: 1,
    });
    expect(passed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_ALIAS_FIELD)).toMatchObject({
      role: "exclude",
      outcome: "clear",
      decisionOutcome: "clear",
    });
    expect(passed?.lastRun?.raw.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_ALIAS_MAIN]);
    expect(passed?.lastRun?.decision.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_ALIAS_MAIN]);
    expect(passed?.lastRun?.raw[0]?.episodes).toEqual([SAMPLE_ACCEPTANCE_EPISODE_ALIAS_MAIN]);

    expect(retrievalVerdict(failed!)).toBe("failed");
    expect(failed?.groupId).toBe("field");
    expect(failed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_ALIAS_MAIN)).toMatchObject({
      outcome: "miss",
      decisionOutcome: "miss",
      rank: null,
    });
    expect(failed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_ALIAS_FIELD)).toMatchObject({
      outcome: "wrong",
      decisionOutcome: "wrong",
      rank: 1,
      decisionRank: 1,
    });
  });

  it("更换负责人：原始结果两条都在，决策层按核对时间只留当时有效的一条", () => {
    const { memory, book } = installed();
    const facts = memory.searchFacts(SAMPLE_ACCEPTANCE_HANDOFF_QUERY, "main", 10);
    expect(facts.map((fact) => fact.uuid)).toEqual([
      SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
      SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
    ]);
    expect(facts[0]?.expired_at).toBe(SAMPLE_ACCEPTANCE_SHEN_EXPIRED_AT);

    runAll(memory, book);
    const passed = book.get(ACCEPTANCE_SAMPLE_IDS.handoffPass);
    expect(retrievalVerdict(passed!)).toBe("passed");
    expect(passed?.lastRun?.raw.map((fact) => fact.uuid)).toEqual([
      SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
      SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
    ]);
    expect(passed?.lastRun?.decision.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_HANDOFF_FORMER]);
    expect(passed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_FORMER)).toMatchObject({
      outcome: "hit",
      decisionOutcome: "hit",
    });
    expect(passed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_CURRENT)).toMatchObject({
      role: "exclude",
      outcome: "wrong",
      decisionOutcome: "clear",
      rank: 2,
      decisionRank: null,
    });

    const failed = book.get(ACCEPTANCE_SAMPLE_IDS.handoffFail);
    expect(retrievalVerdict(failed!)).toBe("failed");
    expect(failed?.lastRun?.decision.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_HANDOFF_CURRENT]);
    expect(failed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_FORMER)).toMatchObject({
      outcome: "hit",
      decisionOutcome: "miss",
      rank: 1,
      decisionRank: null,
    });
    expect(failed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_CURRENT)).toMatchObject({
      outcome: "wrong",
      decisionOutcome: "wrong",
    });
  });

  it("有效期重叠：核对时间落在重叠里时两条都可作决策，故意排除其中一条算错误纳入", () => {
    const { memory, book } = installed();
    const facts = memory.searchFacts(SAMPLE_ACCEPTANCE_OVERLAP_QUERY, "main", 10);
    expect(facts.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_OVERLAP_LEFT, SAMPLE_ACCEPTANCE_OVERLAP_RIGHT]);

    runAll(memory, book);
    const passed = book.get(ACCEPTANCE_SAMPLE_IDS.overlapPass);
    expect(retrievalVerdict(passed!)).toBe("passed");
    expect(passed?.lastRun?.raw.map((fact) => fact.uuid)).toEqual(passed?.lastRun?.decision.map((fact) => fact.uuid));
    expect(passed?.expectations.map((item) => item.decisionOutcome)).toEqual(["hit", "hit"]);

    const failed = book.get(ACCEPTANCE_SAMPLE_IDS.overlapFail);
    expect(retrievalVerdict(failed!)).toBe("failed");
    expect(failed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_OVERLAP_LEFT)?.decisionOutcome).toBe("hit");
    expect(failed?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_OVERLAP_RIGHT)).toMatchObject({
      role: "exclude",
      decisionOutcome: "wrong",
      decisionRank: 2,
    });
  });

  it("请求失败保留上次成功运行，下一次通过再往前推一档", () => {
    const memory = new SampleMemory(NOW);
    let frozen = true;
    let index = 0;
    const times = [NOW, LATER, AFTER];
    const book = new RetrievalBook(() => (frozen ? NOW : (times[Math.min(index++, times.length - 1)] ?? AFTER)));
    for (const draft of acceptanceSampleCases()) book.replaceCase(draft);
    frozen = false;
    const id = ACCEPTANCE_SAMPLE_IDS.aliasPass;
    book.applySuccess(id, memory.searchFacts(SAMPLE_ACCEPTANCE_ALIAS_QUERY, "main", 5));
    const first = book.get(id);
    expect(retrievalVerdict(first!)).toBe("passed");
    expect(retrievalComparison(first!).kind).toBe("first-success");
    expect(first?.lastSuccess?.ranAt).toBe(NOW.toISOString());

    book.applyFailure(id, "The operation was aborted due to timeout");
    const failed = book.get(id);
    expect(retrievalVerdict(failed!)).toBe("error");
    expect(failed?.expectations[0]).toMatchObject({
      outcome: "failed",
      decisionOutcome: "failed",
      rank: null,
      previousRank: 1,
      previousDecisionRank: 1,
    });
    expect(failed?.lastSuccess?.ranAt).toBe(NOW.toISOString());
    expect(failed?.lastRun?.ranAt).toBe(NOW.toISOString());
    expect(retrievalComparison(failed!)).toMatchObject({
      kind: "against-success",
      current: null,
      baseline: { ranAt: NOW.toISOString() },
    });

    book.applySuccess(id, memory.searchFacts(SAMPLE_ACCEPTANCE_ALIAS_QUERY, "main", 5));
    const again = book.get(id);
    expect(retrievalVerdict(again!)).toBe("passed");
    expect(again?.previousSuccess?.ranAt).toBe(NOW.toISOString());
    expect(again?.lastSuccess?.ranAt).toBe(AFTER.toISOString());
    expect(retrievalComparison(again!).kind).toBe("between-successes");
  });

  it("样例查询词不会打乱原有检索探针，超时查询仍然失败", () => {
    const memory = new SampleMemory(NOW);
    expect(memory.searchFacts(SAMPLE_RETRIEVAL_QUERY, "main", 10).map((fact) => fact.uuid)).toEqual([
      ...SAMPLE_RETRIEVAL_RANK,
    ]);
    const alias = memory.searchFacts(SAMPLE_ACCEPTANCE_ALIAS_QUERY, "main", 10).map((fact) => fact.uuid);
    for (const uuid of SAMPLE_RETRIEVAL_RANK) expect(alias).not.toContain(uuid);
    expect(() => memory.searchFacts(SAMPLE_MCP_TIMEOUT_QUERY, "main", 5)).toThrow(/timeout/i);
  });

  it("再次载入样例会清掉运行结果，但不删掉用户自己的用例", () => {
    const { memory, book } = installed([NOW, LATER]);
    runAll(memory, book);
    const own = book.expect({ query: "探针", groupId: "lab", topK: 3, uuid: "user-fact" });
    for (const draft of acceptanceSampleCases()) book.replaceCase(draft);
    expect(book.get(ACCEPTANCE_SAMPLE_IDS.aliasPass)?.lastRanAt).toBeNull();
    expect(book.get(ACCEPTANCE_SAMPLE_IDS.aliasPass)?.lastSuccess).toBeNull();
    expect(book.get(own.id)?.expectations[0]?.uuid).toBe("user-fact");
    expect(book.list()).toHaveLength(acceptanceSampleCases().length + 1);
  });
});
