import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import { MemoryReviewBook, findMemoryReviewGroups, memoryReviewKey, parseMemoryReviews, reviewTextsAreNear, splitReviewedGroups, validityWindowsOverlap } from "./memoryReview.js";
import type { ReviewFact } from "./memoryReview.js";
import type { MemoryFact } from "./types.js";
import {
  SAMPLE_REVIEW_CHEN,
  SAMPLE_REVIEW_CODE,
  SAMPLE_REVIEW_CONFLICT,
  SAMPLE_REVIEW_DUPLICATE,
  SAMPLE_REVIEW_EPISODE_LEAD,
  SAMPLE_REVIEW_EPISODE_PEER,
  SAMPLE_REVIEW_LEAD_EXPIRED_AT,
  SAMPLE_REVIEW_LIN,
  SAMPLE_REVIEW_PEER_VALID_AT,
  SAMPLE_REVIEW_PROJECT,
  SAMPLE_REVIEW_QUERY,
  SAMPLE_REVIEW_QING,
  SAMPLE_REVIEW_RELATION,
  SAMPLE_REVIEW_SEPARATE,
  SAMPLE_REVIEW_ZHOU,
  SampleMemory,
  createSampleSeed,
} from "./sample.js";
import { temporalPhase } from "./temporal.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const SECRET = "sk-abcdefghij";

function byUuid(uuid: string): MemoryFact {
  const fact = createSampleSeed(NOW).facts.find((item) => item.uuid === uuid);
  if (!fact) throw new Error(`缺少样例事实 ${uuid}`);
  return fact;
}

function groupsFrom(facts: readonly ReviewFact[]) {
  return findMemoryReviewGroups(facts);
}

describe("待核对样例", () => {
  it("重叠的当前负责人是冲突，相接但不重叠的对照不是", () => {
    const seed = createSampleSeed(NOW);
    const groups = groupsFrom(seed.facts);
    const conflicts = groups.filter((group) => group.kind === "conflict");
    const conflict = conflicts.find((group) => group.factUuids.includes(SAMPLE_REVIEW_CONFLICT[0]));
    if (!conflict) throw new Error("待核对样例的冲突组不在");
    expect(conflict.groupId).toBe("main");
    expect(conflict.factUuids).toEqual([...SAMPLE_REVIEW_CONFLICT].sort());
    expect(conflict.factUuids).not.toEqual(expect.arrayContaining([...SAMPLE_REVIEW_SEPARATE]));
    expect(conflict.facts.map((fact) => fact.uuid).sort()).toEqual([...SAMPLE_REVIEW_CONFLICT].sort());
    const lin = conflict.facts.find((fact) => fact.uuid === SAMPLE_REVIEW_CONFLICT[0]);
    const zhou = conflict.facts.find((fact) => fact.uuid === SAMPLE_REVIEW_CONFLICT[1]);
    expect(lin).toMatchObject({
      name: SAMPLE_REVIEW_RELATION,
      source_node_uuid: SAMPLE_REVIEW_PROJECT,
      target_node_uuid: SAMPLE_REVIEW_LIN,
      episodes: [SAMPLE_REVIEW_EPISODE_LEAD],
      expired_at: SAMPLE_REVIEW_LEAD_EXPIRED_AT,
      invalid_at: null,
    });
    expect(zhou).toMatchObject({
      target_node_uuid: SAMPLE_REVIEW_ZHOU,
      episodes: [SAMPLE_REVIEW_EPISODE_PEER],
    });
    expect(lin?.uuid).toBe(SAMPLE_REVIEW_CONFLICT[0]);
    expect(lin?.source_node_uuid).toHaveLength(36);
    expect(zhou?.episodes?.[0]).toBe(SAMPLE_REVIEW_EPISODE_PEER);
    expect(temporalPhase(lin?.valid_at, lin?.invalid_at, NOW)).toBe("current");
    expect(validityWindowsOverlap(byUuid(SAMPLE_REVIEW_SEPARATE[0]), byUuid(SAMPLE_REVIEW_SEPARATE[1]))).toBe(false);
    expect(validityWindowsOverlap(byUuid(SAMPLE_REVIEW_CONFLICT[0]), byUuid(SAMPLE_REVIEW_CONFLICT[1]))).toBe(true);

    const holds = seed.facts.filter((fact) => fact.name === "HOLDS").map((fact) => fact.uuid);
    for (const group of groups) {
      for (const uuid of holds) expect(group.factUuids).not.toContain(uuid);
    }
    expect(reviewTextsAreNear(holds.length ? seed.facts.find((fact) => fact.uuid === holds[0])!.fact : "", seed.facts.find((fact) => fact.uuid === holds[1])!.fact)).toBe(false);
  });

  it("把其中一条的 invalid_at 调到对方 valid_at 后不再冲突", () => {
    const lead = byUuid(SAMPLE_REVIEW_CONFLICT[0]);
    const peer = byUuid(SAMPLE_REVIEW_CONFLICT[1]);
    const closed = { ...lead, invalid_at: SAMPLE_REVIEW_PEER_VALID_AT };
    expect(validityWindowsOverlap(closed, peer)).toBe(false);
    expect(groupsFrom([closed, peer, byUuid(SAMPLE_REVIEW_SEPARATE[0]), byUuid(SAMPLE_REVIEW_SEPARATE[1])]).filter((group) => group.kind === "conflict")).toEqual([]);

    const stillOpen = { ...lead, invalid_at: new Date(Date.parse(SAMPLE_REVIEW_PEER_VALID_AT) + 1).toISOString() };
    expect(validityWindowsOverlap(stillOpen, peer)).toBe(true);
    expect(groupsFrom([stillOpen, peer]).filter((group) => group.kind === "conflict")).toHaveLength(1);

    const blankInvalid = { ...lead, invalid_at: "   " };
    expect(validityWindowsOverlap(blankInvalid, peer)).toBe(true);
    expect(groupsFrom([blankInvalid, peer]).some((group) => group.kind === "conflict")).toBe(true);
  });

  it("同一对端点且原文相同的事实进入可能重复，不自动合并", () => {
    const groups = groupsFrom(createSampleSeed(NOW).facts);
    const duplicates = groups.filter((group) => group.kind === "duplicate");
    expect(duplicates).toHaveLength(1);
    const duplicate = duplicates[0]!;
    expect(duplicate.factUuids).toEqual([...SAMPLE_REVIEW_DUPLICATE].sort());
    expect(duplicate.facts.every((fact) => fact.target_node_uuid === SAMPLE_REVIEW_CODE)).toBe(true);
    expect(duplicate.facts.map((fact) => fact.episodes?.[0]).sort()).toEqual(
      [SAMPLE_REVIEW_EPISODE_LEAD, SAMPLE_REVIEW_EPISODE_PEER].sort(),
    );
    expect(duplicate.reason).toContain("可能重复");
    expect(duplicate.reason).toContain("不会自动合并");
    expect(duplicate.reason).toContain("同一对端点");
    expect(new Set(duplicate.facts.map((fact) => fact.fact)).size).toBe(1);

    const [first, second] = duplicate.facts;
    const succeeded = { ...byUuid(first!.uuid), invalid_at: second!.valid_at };
    const textOnly = groupsFrom([succeeded, byUuid(second!.uuid)]).filter((group) => group.kind === "duplicate");
    expect(textOnly).toHaveLength(1);
    expect(textOnly[0]?.reason).toContain("高度相近");
    expect(textOnly[0]?.reason).not.toContain("同一对端点");

    const structural = [
      fact({ uuid: "struct-a", fact: "待核对样例：代号北窗第一次记下。", name: "项目代号", target_node_uuid: SAMPLE_REVIEW_CODE }),
      fact({
        uuid: "struct-b",
        fact: "这段话和上一条几乎没有相同的句子，只是关系和两端相同。",
        name: "项目代号",
        target_node_uuid: SAMPLE_REVIEW_CODE,
      }),
    ];
    expect(groupsFrom(structural).filter((group) => group.kind === "duplicate")).toHaveLength(1);
    const parted = { ...structural[0]!, invalid_at: structural[1]!.valid_at };
    expect(groupsFrom([parted, structural[1]!]).filter((group) => group.kind === "duplicate")).toEqual([]);
  });

  it("原文高度相近才算可能重复，曾经和现在这种对照句不算", () => {
    const base = "待核对样例：样例项目的内部代号是北窗，请人工看一眼。";
    const near = "待核对样例：样例项目的内部代号是北窗，请人工看一眼哦。";
    expect(reviewTextsAreNear(base, near)).toBe(true);
    expect(reviewTextsAreNear("本机控制台曾经把说明记在分组 main 上。", "本机控制台现在把说明记在分组 main 上。")).toBe(false);
    expect(reviewTextsAreNear("待核对样例：样例项目的当前负责人是林夏。", "待核对样例：样例项目的当前负责人是周衡。")).toBe(false);

    const left = fact({ uuid: "text-a", fact: base, name: "其他关系", target_node_uuid: SAMPLE_REVIEW_LIN });
    const right = fact({ uuid: "text-b", fact: near, name: "另一种关系", target_node_uuid: SAMPLE_REVIEW_ZHOU });
    const groups = groupsFrom([left, right]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: "duplicate", factUuids: ["text-a", "text-b"] });
    expect(groups[0]?.reason).toContain("高度相近");
  });

  it("不同分组、反向边和相同目标都不算冲突", () => {
    const lead = byUuid(SAMPLE_REVIEW_CONFLICT[0]);
    const peer = byUuid(SAMPLE_REVIEW_CONFLICT[1]);
    expect(groupsFrom([lead, { ...peer, group_id: "lab", uuid: "lab-peer" }]).filter((group) => group.kind === "conflict")).toEqual([]);
    expect(
      groupsFrom([
        lead,
        {
          ...peer,
          uuid: "reversed",
          source_node_uuid: peer.target_node_uuid,
          target_node_uuid: peer.source_node_uuid,
        },
      ]).filter((group) => group.kind === "conflict"),
    ).toEqual([]);
    const sameTarget = groupsFrom([lead, { ...peer, uuid: "same-target", target_node_uuid: lead.target_node_uuid }]);
    expect(sameTarget.filter((group) => group.kind === "conflict")).toEqual([]);
    expect(sameTarget.filter((group) => group.kind === "duplicate")).toHaveLength(1);
  });

  it("查询词只命中这一簇，顺序稳定", () => {
    const memory = new SampleMemory(NOW);
    const hits = memory.searchFacts(SAMPLE_REVIEW_QUERY, "main", 10);
    expect(hits.map((fact) => fact.uuid)).toEqual([
      ...SAMPLE_REVIEW_CONFLICT,
      ...SAMPLE_REVIEW_SEPARATE,
      ...SAMPLE_REVIEW_DUPLICATE,
    ]);
    expect(memory.searchFacts("检索探针", "main", 10).some((fact) => fact.fact.includes(SAMPLE_REVIEW_QUERY))).toBe(false);
    expect(hits.find((fact) => fact.uuid === SAMPLE_REVIEW_SEPARATE[0])?.target_node_uuid).toBe(SAMPLE_REVIEW_CHEN);
    expect(hits.find((fact) => fact.uuid === SAMPLE_REVIEW_SEPARATE[1])?.target_node_uuid).toBe(SAMPLE_REVIEW_QING);
  });
});

describe("已核对标记", () => {
  it("只认同一分组下完全相同的事实 UUID 集合", () => {
    const groups = groupsFrom(createSampleSeed(NOW).facts);
    const conflict = groups.find(
      (group) => group.kind === "conflict" && group.factUuids.includes(SAMPLE_REVIEW_CONFLICT[0]),
    )!;
    const duplicate = groups.find((group) => group.kind === "duplicate")!;
    const book = new MemoryReviewBook(() => NOW);
    const marked = book.mark({ groupId: " main ", factUuids: [...conflict.factUuids].reverse(), apiKey: SECRET, token: SECRET });
    expect(marked.factUuids).toEqual(conflict.factUuids);
    expect(JSON.stringify(marked)).not.toContain(SECRET);
    const split = splitReviewedGroups(groups, book.list());
    expect(split.reviewed.map((group) => group.id)).toEqual([conflict.id]);
    expect(split.pending.map((group) => group.id)).toEqual(groups.filter((group) => group.id !== conflict.id).map((group) => group.id));
    expect(split.pending.map((group) => group.id)).toContain(duplicate.id);

    book.unmark({ groupId: "main", factUuids: conflict.factUuids });
    expect(splitReviewedGroups(groups, book.list()).reviewed).toEqual([]);
    expect(splitReviewedGroups(groups, book.list()).pending).toHaveLength(groups.length);

    book.mark({ groupId: "main", factUuids: conflict.factUuids });
    const widened = groupsFrom([
      byUuid(SAMPLE_REVIEW_CONFLICT[0]),
      byUuid(SAMPLE_REVIEW_CONFLICT[1]),
      { ...byUuid(SAMPLE_REVIEW_CONFLICT[1]), uuid: "third-person", target_node_uuid: SAMPLE_REVIEW_CHEN, valid_at: SAMPLE_REVIEW_PEER_VALID_AT, invalid_at: null },
    ]);
    expect(widened.filter((group) => group.kind === "conflict")[0]?.factUuids).toHaveLength(3);
    expect(splitReviewedGroups(widened, book.list()).reviewed).toEqual([]);

    expect(memoryReviewKey("main", [SAMPLE_REVIEW_CONFLICT[1], SAMPLE_REVIEW_CONFLICT[0]])).toBe(conflict.id);
    expect(() => book.mark({ groupId: "sk-abcdefgh", factUuids: conflict.factUuids })).toThrow(SettingsError);
    expect(() => book.mark({ groupId: "main", factUuids: [SECRET, SAMPLE_REVIEW_CONFLICT[0]] })).toThrow(/密钥/);
  });

  it("解析时丢掉未声明字段", () => {
    const parsed = parseMemoryReviews({
      version: 1,
      apiKey: SECRET,
      startCommand: ["drop-me"],
      reviews: [
        {
          groupId: "main",
          factUuids: [SAMPLE_REVIEW_DUPLICATE[1], SAMPLE_REVIEW_DUPLICATE[0]],
          reviewedAt: "2026-11-30T04:00:00.000Z",
          token: SECRET,
          password: "hidden",
          fact: `token: ${SECRET}`,
        },
      ],
    });
    expect(parsed).toEqual([
      {
        groupId: "main",
        factUuids: [...SAMPLE_REVIEW_DUPLICATE].sort(),
        reviewedAt: "2026-11-30T04:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(parsed)).not.toContain(SECRET);
    expect(JSON.stringify(parsed)).not.toContain("password");
    expect(JSON.stringify(parsed)).not.toContain("startCommand");
    expect(() => parseMemoryReviews({ version: 2, reviews: [] })).toThrow(SettingsError);
  });
});

function fact(partial: Partial<MemoryFact> & Pick<MemoryFact, "uuid" | "fact">): MemoryFact {
  return {
    name: SAMPLE_REVIEW_RELATION,
    source_node_uuid: SAMPLE_REVIEW_PROJECT,
    target_node_uuid: SAMPLE_REVIEW_LIN,
    group_id: "main",
    created_at: SAMPLE_REVIEW_PEER_VALID_AT,
    valid_at: SAMPLE_REVIEW_PEER_VALID_AT,
    invalid_at: null,
    expired_at: null,
    episodes: [SAMPLE_REVIEW_EPISODE_LEAD],
    attributes: {},
    ...partial,
  };
}
