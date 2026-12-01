import { describe, expect, it } from "vitest";
import {
  SAMPLE_ARCHIVED_EPISODE,
  SAMPLE_DATE_WINDOW,
  SAMPLE_LAB_FACT,
  SAMPLE_LAB_GROUP,
  SAMPLE_MULTI_FACT,
  SampleMemory,
  assembleSubgraph,
  buildEvidenceText,
  buildFactQuery,
  createSampleSeed,
  createSavedQuery,
  evidenceFromFact,
} from "@graphiti-ui/domain";
import { describeHiddenTarget, planSavedReplay, projectFacts, projectSubgraph, syncSelection } from "./viewState";

const NOW = new Date("2026-11-30T04:00:00.000Z");

const ALL_PHASES = ["pending", "current", "expired"] as const;

describe("查询页和图谱页的已加载视图", () => {
  it("样例日期窗在三个截至日期上分别是尚未生效、当时有效、已失效", () => {
    const facts = new SampleMemory(NOW).searchFacts("样例日期窗", "main", 10);
    expect(facts.map((fact) => fact.uuid)).toContain(SAMPLE_DATE_WINDOW.uuid);
    const expected = [
      [SAMPLE_DATE_WINDOW.before, "pending"],
      [SAMPLE_DATE_WINDOW.during, "current"],
      [SAMPLE_DATE_WINDOW.after, "expired"],
    ] as const;
    for (const [date, phase] of expected) {
      const kept = projectFacts(facts, {
        query: "样例日期窗",
        groupId: "main",
        limit: 10,
        view: { asOf: { asOfDate: date, phases: [phase] }, showInactive: false, disabledLabels: [] },
      });
      expect(kept.map((fact) => fact.uuid)).toEqual([SAMPLE_DATE_WINDOW.uuid]);
      const hidden = projectFacts(facts, {
        query: "样例日期窗",
        groupId: "main",
        limit: 10,
        view: {
          asOf: { asOfDate: date, phases: ALL_PHASES.filter((item) => item !== phase) },
          showInactive: false,
          disabledLabels: [],
        },
      });
      expect(hidden.map((fact) => fact.uuid)).not.toContain(SAMPLE_DATE_WINDOW.uuid);
    }
  });

  it("收藏重跑保留非默认分组、条数和视图筛选，截至日期不进请求", () => {
    const saved = createSavedQuery({
      target: "facts",
      query: "实验室",
      groupId: SAMPLE_LAB_GROUP,
      limit: 7,
      filters: {
        asOfDate: SAMPLE_DATE_WINDOW.during,
        phases: ["current"],
        showInactive: true,
        disabledLabels: ["Event"],
      },
      now: NOW,
    });
    const plan = planSavedReplay(saved);
    expect(plan.request).toEqual({ query: "实验室", groupId: "lab", limit: 7, centerNodeUuid: "" });
    expect(plan.toolArgs).toEqual(buildFactQuery({ query: "实验室", groupId: "lab", limit: 7 }));
    expect(JSON.stringify(plan.toolArgs)).not.toMatch(/asOf|valid_at|invalid_at|2026-04-15/);
    expect(plan.view).toEqual({
      asOf: { asOfDate: SAMPLE_DATE_WINDOW.during, phases: ["current"] },
      showInactive: true,
      disabledLabels: ["Event"],
    });

    const memory = new SampleMemory(NOW);
    const hits = memory.searchFacts(plan.request.query, plan.request.groupId, plan.request.limit);
    expect(hits.map((fact) => fact.uuid)).toEqual([SAMPLE_LAB_FACT]);
    const mixed = [...hits, ...memory.searchFacts("样例日期窗", "main", 10)];
    const viewed = projectFacts(mixed, {
      query: plan.request.query,
      groupId: plan.request.groupId,
      limit: plan.request.limit,
      view: { ...plan.view, asOf: { asOfDate: null, phases: [...ALL_PHASES] } },
    });
    expect(viewed.map((fact) => fact.uuid)).toEqual([SAMPLE_LAB_FACT]);
    expect(viewed.every((fact) => fact.group_id === "lab")).toBe(true);
  });

  it("图谱日期、已失效边和节点类型都只改已加载子图", () => {
    const seed = createSampleSeed(NOW);
    const graph = assembleSubgraph({ ...seed, now: NOW });
    const before = graph.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid);
    expect(before?.temporal).toBe("expired");

    const during = projectSubgraph(graph, {
      query: "样例日期窗",
      groupId: "main",
      limit: 30,
      view: {
        asOf: { asOfDate: SAMPLE_DATE_WINDOW.during, phases: ["current"] },
        showInactive: false,
        disabledLabels: [],
      },
    });
    expect(during.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid)?.temporal).toBe("current");
    expect(graph.links.find((link) => link.id === SAMPLE_DATE_WINDOW.uuid)?.temporal).toBe("expired");

    const hiddenByPhase = projectSubgraph(graph, {
      query: "样例日期窗",
      groupId: "main",
      limit: 30,
      view: {
        asOf: { asOfDate: SAMPLE_DATE_WINDOW.before, phases: ["current"] },
        showInactive: true,
        disabledLabels: [],
      },
    });
    expect(hiddenByPhase.links.map((link) => link.id)).not.toContain(SAMPLE_DATE_WINDOW.uuid);
    const notice = describeHiddenTarget({
      kind: "fact",
      highlight: SAMPLE_DATE_WINDOW.uuid,
      raw: graph,
      visible: hiddenByPhase,
      asOfDate: SAMPLE_DATE_WINDOW.before,
    });
    expect(notice?.phase).toBe("pending");
    expect(notice?.message).toContain("尚未生效");
    expect(notice?.message).toContain("隐藏");
    expect(notice?.message).toContain("不会再请求 MCP");

    const hiddenLabel = projectSubgraph(graph, {
      query: "样例日期窗",
      groupId: "main",
      limit: 30,
      view: {
        asOf: { asOfDate: null, phases: [...ALL_PHASES] },
        showInactive: true,
        disabledLabels: ["Event"],
      },
    });
    expect(hiddenLabel.nodes.map((node) => node.id)).not.toContain(SAMPLE_DATE_WINDOW.nodeUuid);
    expect(hiddenLabel.links.map((link) => link.id)).not.toContain(SAMPLE_DATE_WINDOW.uuid);

    const memory = new SampleMemory(NOW);
    const lab = assembleSubgraph({
      nodes: memory.searchNodes("实验室", SAMPLE_LAB_GROUP, 10),
      facts: memory.searchFacts("实验室", SAMPLE_LAB_GROUP, 10),
      now: NOW,
    });
    const concealed = projectSubgraph(lab, {
      query: "实验室",
      groupId: SAMPLE_LAB_GROUP,
      limit: 10,
      view: { asOf: { asOfDate: null, phases: [...ALL_PHASES] }, showInactive: false, disabledLabels: [] },
    });
    const revealed = projectSubgraph(lab, {
      query: "实验室",
      groupId: SAMPLE_LAB_GROUP,
      limit: 10,
      view: { asOf: { asOfDate: null, phases: [...ALL_PHASES] }, showInactive: true, disabledLabels: [] },
    });
    expect(concealed.links.map((link) => link.id)).not.toContain(SAMPLE_LAB_FACT);
    expect(revealed.links.map((link) => link.id)).toContain(SAMPLE_LAB_FACT);

    const graphPlan = planSavedReplay(
      createSavedQuery({
        target: "graph",
        query: "样例日期窗",
        groupId: "main",
        limit: 30,
        filters: { asOfDate: SAMPLE_DATE_WINDOW.after, phases: ["expired"], showInactive: false, disabledLabels: [] },
        now: NOW,
      }),
    );
    expect(graphPlan.toolArgs).toBeNull();
    expect(graphPlan.request).toEqual({ query: "样例日期窗", groupId: "main", limit: 30, centerNodeUuid: "" });
  });

  it("重跑只用收藏里的分组，不用另一个当前分组", () => {
    const saved = createSavedQuery({
      target: "facts",
      query: "实验室",
      groupId: SAMPLE_LAB_GROUP,
      limit: 7,
      now: NOW,
    });
    const plan = planSavedReplay(saved);
    const currentGroup = "main";
    expect(plan.request.groupId).toBe("lab");
    expect(plan.request.groupId).not.toBe(currentGroup);
    expect(plan.view.asOf.asOfDate).toBeNull();
    expect(plan.view.asOf.phases).toEqual([...ALL_PHASES]);
    expect(JSON.stringify(plan.toolArgs)).not.toMatch(/asOf|valid_at|invalid_at/);

    const memory = new SampleMemory(NOW);
    const mixed = [
      ...memory.searchFacts(plan.request.query, plan.request.groupId, plan.request.limit),
      ...memory.searchFacts("样例日期窗", currentGroup, 10),
    ];
    const viewed = projectFacts(mixed, {
      query: plan.request.query,
      groupId: plan.request.groupId,
      limit: plan.request.limit,
      view: plan.view,
    });
    expect(viewed.map((fact) => fact.uuid)).toEqual([SAMPLE_LAB_FACT]);
    expect(viewed.every((fact) => fact.group_id === plan.request.groupId)).toBe(true);
  });

  it("切换截至日期时，事实数量和选中项使用同一份可见列表", () => {
    const facts = new SampleMemory(NOW).searchFacts("样例日期窗", "main", 10);
    const input = {
      query: "样例日期窗",
      groupId: "main",
      limit: 10,
      view: {
        asOf: { asOfDate: SAMPLE_DATE_WINDOW.during, phases: ["current"] as Array<"current"> },
        showInactive: false,
        disabledLabels: [] as string[],
      },
    };
    const shown = projectFacts(facts, input);
    const shownIds = shown.map((fact) => fact.uuid);
    expect(shownIds).toEqual([SAMPLE_DATE_WINDOW.uuid]);
    expect(syncSelection(SAMPLE_DATE_WINDOW.uuid, shownIds)).toBe(SAMPLE_DATE_WINDOW.uuid);
    expect(shown).toHaveLength(shownIds.length);

    const hidden = projectFacts(facts, {
      ...input,
      view: { ...input.view, asOf: { asOfDate: SAMPLE_DATE_WINDOW.during, phases: ["pending"] } },
    });
    const hiddenIds = hidden.map((fact) => fact.uuid);
    expect(hiddenIds).not.toContain(SAMPLE_DATE_WINDOW.uuid);
    expect(syncSelection(SAMPLE_DATE_WINDOW.uuid, hiddenIds)).toBe(hiddenIds[0] ?? null);
    expect(hidden).toHaveLength(hiddenIds.length);

    const restored = projectFacts(facts, {
      ...input,
      view: { ...input.view, asOf: { asOfDate: SAMPLE_DATE_WINDOW.after, phases: ["expired"] } },
    });
    const restoredIds = restored.map((fact) => fact.uuid);
    expect(restoredIds).toContain(SAMPLE_DATE_WINDOW.uuid);
    expect(syncSelection(null, restoredIds)).toBe(SAMPLE_DATE_WINDOW.uuid);
    expect(restored).toHaveLength(restoredIds.length);
  });

  it("来源缺失时仍复制已有证据，并脱敏", () => {
    const seed = createSampleSeed(NOW);
    const fact = seed.facts.find((item) => item.uuid === SAMPLE_MULTI_FACT);
    expect(fact).toBeTruthy();
    const known = seed.episodes.filter((episode) => fact!.episodes.includes(episode.uuid));
    expect(known.map((episode) => episode.uuid)).not.toContain(SAMPLE_ARCHIVED_EPISODE);
    const text = buildEvidenceText({
      facts: [evidenceFromFact({ ...fact!, fact: `${fact!.fact} token: abcdefghijk` })],
      episodes: known.map((episode) => ({ uuid: episode.uuid, name: episode.name, content: episode.content })),
      asOfDate: null,
      now: NOW,
      query: "多个来源",
      groupId: "main",
    });
    expect(text).toContain(SAMPLE_ARCHIVED_EPISODE);
    expect(text).toContain("来源 UUID：");
    expect(text).toContain("这次结果里没有原文");
    expect(text).toContain("原文摘要：");
    expect(text).toContain("分组：main");
    expect(text).toContain("[已隐藏]");
    expect(text).not.toContain("abcdefghijk");
    expect(text).not.toContain("fact_embedding");
  });
});
