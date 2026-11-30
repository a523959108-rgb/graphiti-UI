import { describe, expect, it } from "vitest";
import { buildFactQuery } from "./args.js";
import {
  AS_OF_LABEL,
  asOfCutoff,
  filterFactsAsOf,
  filterSubgraphAsOf,
  phaseOfFact,
  shanghaiDate,
} from "./asOf.js";
import { buildEvidenceText, evidenceFromFact } from "./evidence.js";
import { SettingsError } from "./errors.js";
import {
  applySavedView,
  createSavedQuery,
  forgetSavedQuery,
  loadSavedQueries,
  parseSavedQueries,
  rememberSavedQuery,
  replaySavedQuery,
  type SavedQueryStore,
} from "./savedQuery.js";
import { createSampleSeed, SAMPLE_DATE_WINDOW, SAMPLE_LAB_FACT, SampleMemory } from "./sample.js";
import { assembleSubgraph } from "./subgraph.js";
import type { MemoryFact } from "./types.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");

function memoryStore(): SavedQueryStore & { raw(): string | null } {
  let text: string | null = null;
  return {
    read: () => text,
    write: (serialized) => {
      text = serialized;
    },
    raw: () => text,
  };
}

function windowFact(seed = createSampleSeed(NOW)): MemoryFact {
  const fact = seed.facts.find((item) => item.uuid === SAMPLE_DATE_WINDOW.uuid);
  if (!fact) throw new Error("样例日期窗不存在");
  return fact;
}

describe("截至某日", () => {
  it("截止时刻是北京时间该日 23:59:59.999", () => {
    expect(asOfCutoff("2026-04-15").toISOString()).toBe("2026-04-15T15:59:59.999Z");
    expect(shanghaiDate(asOfCutoff("2026-04-15"))).toBe("2026-04-15");
    expect(asOfCutoff("2024-02-29").toISOString()).toBe("2024-02-29T15:59:59.999Z");
    expect(() => asOfCutoff("2026-02-31")).toThrow(SettingsError);
    expect(() => asOfCutoff("04-15")).toThrow(SettingsError);
  });

  it("同一条样例事实在生效前、生效中、失效后结果不同", () => {
    const fact = windowFact();
    expect(fact.valid_at).toBe(SAMPLE_DATE_WINDOW.validAt);
    expect(fact.invalid_at).toBe(SAMPLE_DATE_WINDOW.invalidAt);
    expect(fact.expired_at).toBe(SAMPLE_DATE_WINDOW.expiredAt);
    const phases = [SAMPLE_DATE_WINDOW.before, SAMPLE_DATE_WINDOW.during, SAMPLE_DATE_WINDOW.after].map((date) =>
      phaseOfFact(fact, asOfCutoff(date)),
    );
    expect(phases).toEqual(["pending", "current", "expired"]);
    expect(phases.map((phase) => AS_OF_LABEL[phase])).toEqual(["尚未生效", "当时有效", "已失效"]);

    const loaded = createSampleSeed(NOW).facts;
    const onlyCurrent = [SAMPLE_DATE_WINDOW.before, SAMPLE_DATE_WINDOW.during, SAMPLE_DATE_WINDOW.after].map((date) =>
      filterFactsAsOf(loaded, date, ["current"]).some((item) => item.uuid === fact.uuid),
    );
    expect(onlyCurrent).toEqual([false, true, false]);
    expect(loaded).toHaveLength(createSampleSeed(NOW).facts.length);
  });

  it("invalid_at 等于截止时刻时不再有效，空的 invalid_at 和单独的 expired_at 仍可能有效", () => {
    const cutoff = asOfCutoff("2026-05-01");
    expect(phaseOfFact({ valid_at: "2026-04-01T00:00:00.000Z", invalid_at: cutoff.toISOString() }, cutoff)).toBe("expired");
    expect(
      phaseOfFact(
        { valid_at: "2026-04-01T00:00:00.000Z", invalid_at: new Date(cutoff.getTime() + 1).toISOString() },
        cutoff,
      ),
    ).toBe("current");
    expect(phaseOfFact({ valid_at: cutoff.toISOString(), invalid_at: null }, cutoff)).toBe("current");
    expect(phaseOfFact({ valid_at: new Date(cutoff.getTime() + 1).toISOString(), invalid_at: null }, cutoff)).toBe(
      "pending",
    );
    expect(phaseOfFact({ valid_at: "2026-04-01T00:00:00.000Z", invalid_at: null }, cutoff)).toBe("current");
    expect(phaseOfFact({ valid_at: "2026-04-01T00:00:00.000Z", invalid_at: "" }, cutoff)).toBe("current");
    expect(phaseOfFact({ valid_at: "2026-04-01T00:00:00.000Z", invalid_at: "   " }, cutoff)).toBe("current");
    expect(phaseOfFact({ valid_at: "2026-04-01T00:00:00.000Z", invalid_at: "not-a-date" }, cutoff)).toBe("current");
    const expiredAtOnly: MemoryFact = {
      ...windowFact(),
      invalid_at: null,
      expired_at: "2020-01-01T00:00:00.000Z",
    };
    expect(phaseOfFact(expiredAtOnly, asOfCutoff(SAMPLE_DATE_WINDOW.during))).toBe("current");
  });

  it("子图按已加载的边重算，不改原结果", () => {
    const seed = createSampleSeed(NOW);
    const graph = assembleSubgraph({ ...seed, now: NOW });
    const original = graph.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid);
    expect(original?.temporal).toBe("expired");
    expect(original?.state).not.toBe("active");
    const during = filterSubgraphAsOf(graph, SAMPLE_DATE_WINDOW.during, ["current"]);
    const before = filterSubgraphAsOf(graph, SAMPLE_DATE_WINDOW.before, ["pending", "current", "expired"]);
    const after = filterSubgraphAsOf(graph, SAMPLE_DATE_WINDOW.after, ["expired"]);
    const duringLink = during.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid);
    expect(duringLink?.temporal).toBe("current");
    expect(duringLink?.state).toBe("active");
    expect(before.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid)?.temporal).toBe("pending");
    expect(after.links.map((link) => link.id)).toContain(SAMPLE_DATE_WINDOW.uuid);
    expect(during.nodes.map((node) => node.id)).toContain(SAMPLE_DATE_WINDOW.nodeUuid);
    expect(after.nodes.map((node) => node.id)).toContain(SAMPLE_DATE_WINDOW.nodeUuid);
    expect(filterSubgraphAsOf(graph, SAMPLE_DATE_WINDOW.before, ["current"]).links.map((link) => link.id)).not.toContain(
      SAMPLE_DATE_WINDOW.uuid,
    );
    expect(graph.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid)?.temporal).toBe("expired");
    expect(graph.links).toHaveLength(seed.facts.length);
  });
});

describe("收藏查询", () => {
  it("保存查询词、分组和筛选后可以完整重跑", () => {
    const store = memoryStore();
    const draft = {
      target: "facts" as const,
      name: "日期窗",
      query: "样例日期窗",
      groupId: "main",
      limit: 10,
      filters: {
        asOfDate: SAMPLE_DATE_WINDOW.during,
        phases: ["current"] as Array<"current">,
        showInactive: false,
        disabledLabels: [],
      },
      now: NOW,
    };
    rememberSavedQuery(store, draft);
    rememberSavedQuery(store, { ...draft, name: "日期窗再存" });
    expect(loadSavedQueries(store)).toHaveLength(1);
    const [loaded] = loadSavedQueries(store);
    expect(loaded?.name).toBe("日期窗再存");
    const replay = replaySavedQuery(loaded!);
    expect(replay.request).toEqual({ query: "样例日期窗", groupId: "main", limit: 10, centerNodeUuid: "" });
    expect(replay.toolArgs).toEqual(buildFactQuery({ query: "样例日期窗", groupId: "main", limit: 10 }));
    expect(JSON.stringify(replay.toolArgs)).not.toMatch(/asOf|valid_at|invalid_at/);

    const memory = new SampleMemory(NOW);
    const hits = memory.searchFacts(replay.request.query, replay.request.groupId, replay.request.limit);
    const lab = createSampleSeed(NOW).facts.find((fact) => fact.uuid === SAMPLE_LAB_FACT);
    const mixed = [...hits, lab!];
    const viewed = applySavedView(loaded!, { facts: mixed }).facts.map((fact) => fact.uuid);
    const again = applySavedView(replay.saved, { facts: mixed }).facts.map((fact) => fact.uuid);
    expect(viewed).toEqual(again);
    expect(viewed).toEqual([SAMPLE_DATE_WINDOW.uuid]);
    expect(viewed).not.toContain(SAMPLE_LAB_FACT);

    const statuses = [SAMPLE_DATE_WINDOW.before, SAMPLE_DATE_WINDOW.during, SAMPLE_DATE_WINDOW.after].map((date) =>
      phaseOfFact(hits[0]!, asOfCutoff(date)),
    );
    expect(statuses).toEqual(["pending", "current", "expired"]);
    const before = applySavedView(
      createSavedQuery({ ...draft, filters: { ...draft.filters, asOfDate: SAMPLE_DATE_WINDOW.before } }),
      { facts: hits },
    ).facts;
    const after = applySavedView(
      createSavedQuery({ ...draft, filters: { ...draft.filters, asOfDate: SAMPLE_DATE_WINDOW.after } }),
      { facts: hits },
    ).facts;
    expect(before).toEqual([]);
    expect(after).toEqual([]);

    forgetSavedQuery(store, loaded!.id);
    expect(loadSavedQueries(store)).toEqual([]);
  });

  it("图谱重跑不把截至日期放进 MCP 参数，筛选留在已加载子图上", () => {
    const saved = createSavedQuery({
      target: "graph",
      query: "样例日期窗",
      groupId: "main",
      limit: 30,
      filters: {
        asOfDate: SAMPLE_DATE_WINDOW.after,
        phases: ["expired"],
        showInactive: false,
        disabledLabels: [],
      },
      now: NOW,
    });
    const replay = replaySavedQuery(saved);
    expect(replay.toolArgs).toBeNull();
    expect(replay.request).toEqual({ query: "样例日期窗", groupId: "main", limit: 30, centerNodeUuid: "" });
    const seed = createSampleSeed(NOW);
    const graph = assembleSubgraph({ ...seed, now: NOW });
    const viewed = applySavedView(saved, { subgraph: graph }).subgraph;
    expect(viewed?.links.map((link) => link.id)).toContain(SAMPLE_DATE_WINDOW.uuid);
    const hidden = applySavedView(
      createSavedQuery({ ...saved, filters: { ...saved.filters, disabledLabels: ["Event"] } }),
      { subgraph: graph },
    ).subgraph;
    expect(hidden?.nodes.map((node) => node.id)).not.toContain(SAMPLE_DATE_WINDOW.nodeUuid);
    expect(hidden?.links.map((link) => link.id)).not.toContain(SAMPLE_DATE_WINDOW.uuid);
  });

  it("拒绝把密钥写进收藏，并丢掉记录里多出来的配置", () => {
    const store = memoryStore();
    expect(() =>
      rememberSavedQuery(store, {
        target: "facts",
        query: "OPENAI_API_KEY=sk-test-secret",
        groupId: "main",
        limit: 5,
      }),
    ).toThrow(SettingsError);
    expect(store.raw()).toBeNull();

    const saved = createSavedQuery({
      target: "facts",
      query: "样例日期窗",
      groupId: "main",
      limit: 5,
      now: NOW,
    });
    const body = JSON.parse(JSON.stringify({ version: 1, queries: [saved] })) as {
      queries: Array<Record<string, unknown>>;
    };
    body.queries[0].apiKey = "sk-test-secret";
    body.queries[0].mcpUrl = "http://10.0.0.8:8765/mcp/";
    body.queries[0].startCommand = ["OPENAI_API_KEY=sk-test-secret"];
    const parsed = parseSavedQueries(body);
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain("sk-test-secret");
    expect(serialized).not.toContain("10.0.0.8");
    expect(serialized).not.toContain("startCommand");
    expect(serialized).not.toContain("apiKey");
    expect(() =>
      parseSavedQueries({ version: 1, queries: [{ ...saved, query: "api_key=supersecret" }] }),
    ).toThrow(SettingsError);
  });
});

describe("复制证据", () => {
  it("包含事实、来源、分组和时间状态，并且没有密钥", () => {
    const seed = createSampleSeed(NOW);
    const fact = windowFact(seed);
    const episode = seed.episodes.find((item) => item.uuid === SAMPLE_DATE_WINDOW.episodeUuid);
    const polluted = {
      ...fact,
      fact: "token: abcdefghijk",
      attributes: { api_key: "supersecretvalue", fact_embedding: [0.2, 0.3] },
      mcpUrl: "http://127.0.0.1:8765/mcp/",
      startCommand: ["OPENAI_API_KEY=sk-test-secret"],
    };
    const texts = [SAMPLE_DATE_WINDOW.before, SAMPLE_DATE_WINDOW.during, SAMPLE_DATE_WINDOW.after].map((date) =>
      buildEvidenceText({
        facts: [evidenceFromFact(polluted)],
        episodes: episode ? [{ ...episode, content: `${episode.content}\nOPENAI_API_KEY=sk-test-secret` }] : [],
        asOfDate: date,
        query: "样例日期窗",
        groupId: "main",
      }),
    );
    expect(texts.map((text) => /时间状态：(.+)/.exec(text)?.[1])).toEqual(["尚未生效", "当时有效", "已失效"]);
    for (const text of texts) {
      expect(text).toContain(SAMPLE_DATE_WINDOW.uuid);
      expect(text).toContain(SAMPLE_DATE_WINDOW.episodeUuid);
      expect(text).toContain("分组：main");
      expect(text).toContain("样例日期窗从北京时间");
      expect(text).toContain("查询词：样例日期窗");
      expect(text).toContain("[已隐藏]");
      expect(text).toContain("北京时间");
      expect(text).not.toContain("abcdefghijk");
      expect(text).not.toContain("sk-test-secret");
      expect(text).not.toContain("supersecretvalue");
      expect(text).not.toContain("fact_embedding");
      expect(text).not.toContain(SAMPLE_DATE_WINDOW.expiredAt);
      expect(text).not.toContain("127.0.0.1");
      expect(text).not.toContain("startCommand");
    }
    expect(new Set(texts).size).toBe(3);
  });
});
