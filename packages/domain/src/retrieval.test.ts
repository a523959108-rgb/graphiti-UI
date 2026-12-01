import { describe, expect, it } from "vitest";
import { McpCallError } from "./errors.js";
import { RetrievalBook, parseRetrievalCases, presentRetrievalCase } from "./retrieval.js";
import {
  SAMPLE_LAB_FACT,
  SAMPLE_LAB_GROUP,
  SAMPLE_MCP_TIMEOUT_QUERY,
  SAMPLE_RETRIEVAL_QUERY,
  SAMPLE_RETRIEVAL_RANK,
  SampleMemory,
} from "./sample.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const LATER = new Date("2026-11-30T05:00:00.000Z");

function bookAt(times: Date[]): RetrievalBook {
  let index = 0;
  return new RetrievalBook(() => times[Math.min(index++, times.length - 1)] ?? NOW);
}

describe("检索测试", () => {
  it("命中时记下 1 基排名，连跑两次后上次排名是前一次的当前排名", () => {
    const book = bookAt([NOW, LATER]);
    const saved = book.expect({ query: "探针", groupId: "main", topK: 3, uuid: "fact-b" });
    book.expect({ query: "探针", groupId: "main", topK: 3, uuid: "fact-c" });
    const first = book.applySuccess(saved.id, [{ uuid: "fact-a" }, { uuid: "fact-b" }, { uuid: "fact-c" }]);
    expect(first.expectations.find((item) => item.uuid === "fact-b")).toMatchObject({
      outcome: "hit",
      rank: 2,
      previousRank: null,
    });
    expect(first.expectations.find((item) => item.uuid === "fact-c")).toMatchObject({
      outcome: "hit",
      rank: 3,
      previousRank: null,
    });

    const second = book.applySuccess(saved.id, [{ uuid: "fact-c" }, { uuid: "fact-a" }]);
    expect(second.expectations.find((item) => item.uuid === "fact-b")).toMatchObject({
      outcome: "miss",
      rank: null,
      previousRank: 2,
    });
    expect(second.expectations.find((item) => item.uuid === "fact-c")).toMatchObject({
      outcome: "hit",
      rank: 1,
      previousRank: 3,
    });
  });

  it("同一查询词、分组和 Top K 合并预期 UUID，已有的不重复", () => {
    const book = new RetrievalBook(() => NOW);
    book.expect({ query: " 探针 ", groupId: "main", topK: 10, uuid: "fact-a", fact: "甲" });
    book.expect({ query: "探针", groupId: "main", topK: 10, uuid: "fact-a", name: "PROBE" });
    const merged = book.expect({ query: "探针", groupId: "main", topK: 10, uuid: "fact-b" });
    expect(book.list()).toHaveLength(1);
    expect(merged.expectations.map((item) => item.uuid)).toEqual(["fact-a", "fact-b"]);
    expect(merged.expectations[0]).toMatchObject({ fact: "甲", name: "PROBE" });
    book.expect({ query: "探针", groupId: "lab", topK: 10, uuid: "fact-a" });
    book.expect({ query: "探针", groupId: "main", topK: 2, uuid: "fact-a" });
    expect(book.list()).toHaveLength(3);
  });

  it("排名超出 Top K 算未命中且排名为空；调大 Top K 后同一事实变成命中", () => {
    const memory = new SampleMemory(NOW);
    const ordered = memory.searchFacts(SAMPLE_RETRIEVAL_QUERY, "main", 10).map((fact) => fact.uuid);
    expect(ordered).toEqual([...SAMPLE_RETRIEVAL_RANK]);
    const narrow = memory.searchFacts(SAMPLE_RETRIEVAL_QUERY, "main", 2);
    expect(narrow.map((fact) => fact.uuid)).toEqual(SAMPLE_RETRIEVAL_RANK.slice(0, 2));

    const book = new RetrievalBook(() => NOW);
    const saved = book.expect({
      query: SAMPLE_RETRIEVAL_QUERY,
      groupId: "main",
      topK: 2,
      uuid: SAMPLE_RETRIEVAL_RANK[2],
    });
    const missed = book.applySuccess(saved.id, narrow);
    expect(missed.expectations[0]).toMatchObject({ outcome: "miss", rank: null, previousRank: null });

    book.setTopK(saved.id, 3);
    const wider = memory.searchFacts(SAMPLE_RETRIEVAL_QUERY, "main", 3);
    const hit = book.applySuccess(saved.id, wider);
    expect(hit.topK).toBe(3);
    expect(hit.expectations[0]).toMatchObject({ outcome: "hit", rank: 3, previousRank: null });
  });

  it("非默认分组的实验室事实能按稳定排名命中", () => {
    const memory = new SampleMemory(NOW);
    const facts = memory.searchFacts("实验室", SAMPLE_LAB_GROUP, 10);
    expect(facts.map((fact) => fact.uuid)).toEqual([SAMPLE_LAB_FACT]);
    expect(memory.searchFacts("实验室", "main", 10).map((fact) => fact.uuid)).not.toContain(SAMPLE_LAB_FACT);

    const book = new RetrievalBook(() => NOW);
    const saved = book.expect({
      query: "实验室",
      groupId: SAMPLE_LAB_GROUP,
      topK: 10,
      uuid: SAMPLE_LAB_FACT,
    });
    const ran = book.applySuccess(saved.id, facts);
    expect(ran.groupId).toBe("lab");
    expect(ran.expectations[0]).toMatchObject({ outcome: "hit", rank: 1, previousRank: null });
  });

  it("请求失败不会改掉上次排名，也不会记成未命中", () => {
    const book = new RetrievalBook(() => NOW);
    const saved = book.expect({ query: "探针", groupId: "main", topK: 5, uuid: "fact-a" });
    book.applySuccess(saved.id, [{ uuid: "fact-a" }, { uuid: "fact-b" }]);
    const failed = book.applyFailure(saved.id, "The operation was aborted due to timeout");
    expect(failed.lastError).toMatch(/timeout/i);
    expect(failed.expectations[0]).toMatchObject({ outcome: "failed", rank: null, previousRank: 1 });

    const again = book.applyFailure(saved.id, "MCP 调用超时");
    expect(again.expectations[0]).toMatchObject({ outcome: "failed", rank: null, previousRank: 1 });

    const recovered = book.applySuccess(saved.id, [{ uuid: "other" }, { uuid: "fact-a" }]);
    expect(recovered.expectations[0]).toMatchObject({ outcome: "hit", rank: 2, previousRank: 1 });
    expect(recovered.lastError).toBeNull();
  });

  it("样例预留查询词抛出超时类 McpCallError", () => {
    const memory = new SampleMemory(NOW);
    expect(() => memory.searchFacts(SAMPLE_MCP_TIMEOUT_QUERY, "main", 10)).toThrow(McpCallError);
    expect(() => memory.searchFacts(`  ${SAMPLE_MCP_TIMEOUT_QUERY}  `, "lab", 2)).toThrow(/timeout/i);
  });

  it("查询词像密钥时拒绝，解析丢掉未声明字段并脱敏", () => {
    const book = new RetrievalBook(() => NOW);
    expect(() => book.expect({ query: "sk-livekey", groupId: "main", topK: 10, uuid: "fact-a" })).toThrow(/密钥/);
    const saved = book.expect({
      query: "探针",
      groupId: "main",
      topK: 10,
      uuid: "fact-a",
      fact: "原文里有 sk-livekey 不能展示",
    });
    expect(saved.expectations[0]?.fact).toBe("原文里有 [已隐藏] 不能展示");
    expect(JSON.stringify(saved)).not.toContain("sk-livekey");

    const parsed = parseRetrievalCases({
      version: 1,
      apiKey: "sk-livekey",
      mcpUrl: "http://127.0.0.1:8765/mcp",
      cases: [
        {
          id: saved.id,
          query: "探针",
          groupId: "main",
          topK: 10,
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
          lastRanAt: NOW.toISOString(),
          lastError: null,
          token: "secret",
          expectations: [
            {
              uuid: "fact-a",
              fact: "可见原文",
              name: "PROBE",
              outcome: "hit",
              rank: 1,
              previousRank: null,
              password: "hidden",
            },
          ],
        },
      ],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).not.toHaveProperty("token");
    expect(parsed[0]).not.toHaveProperty("apiKey");
    expect(parsed[0]?.expectations[0]).not.toHaveProperty("password");
    expect(parsed[0]?.expectations[0]).toMatchObject({ role: "include", decisionOutcome: null, decisionRank: null });
    expect(parsed[0]?.title).toBe("");
    expect(parsed[0]?.checkedAt).toBeNull();
    expect(parsed[0]?.lastRun).toBeNull();
    expect(parsed[0]?.lastSuccess).toBeNull();
    expect(Object.keys(parsed[0] ?? {}).sort()).toEqual(
      [
        "checkedAt",
        "createdAt",
        "demonstration",
        "expectations",
        "groupId",
        "id",
        "lastError",
        "lastRanAt",
        "lastRun",
        "lastSuccess",
        "previousSuccess",
        "query",
        "title",
        "topK",
        "updatedAt",
      ].sort(),
    );
    const presented = presentRetrievalCase(parsed[0]!);
    expect(JSON.stringify(presented)).not.toContain("sk-livekey");
    expect(JSON.stringify(presented)).not.toContain("password");
  });

  it("可以取消一条预期，也可以删掉整条用例", () => {
    const book = new RetrievalBook(() => NOW);
    const saved = book.expect({ query: "探针", groupId: "main", topK: 4, uuid: "fact-a" });
    book.expect({ query: "探针", groupId: "main", topK: 4, uuid: "fact-b" });
    const left = book.cancel(saved.id, "fact-a");
    expect(left?.expectations.map((item) => item.uuid)).toEqual(["fact-b"]);
    expect(book.cancel(saved.id, "fact-b")).toBeNull();
    expect(book.list()).toHaveLength(0);
    const again = book.expect({ query: "探针", groupId: "main", topK: 4, uuid: "fact-c" });
    expect(book.remove(again.id)).toBe(true);
    expect(book.remove(again.id)).toBe(false);
  });
});
