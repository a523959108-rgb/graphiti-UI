import { describe, expect, it } from "vitest";
import { shanghaiDate } from "./asOf.js";
import {
  buildEntityTimeline,
  mergeTimelineFacts,
  relationRemainsOpen,
  selectEntityTimelineFacts,
  timelineHoldersAt,
  timelineTraceRequest,
} from "./entityTimeline.js";
import { SUBGRAPH_EPISODE_LIMIT } from "./focus.js";
import { reviewFactFromLink, reviewFactFromMemory, validityWindowsOverlap, type ReviewFact } from "./memoryReview.js";
import {
  SAMPLE_REVIEW_CHEN,
  SAMPLE_REVIEW_CODE,
  SAMPLE_REVIEW_CONFLICT,
  SAMPLE_REVIEW_DUPLICATE,
  SAMPLE_REVIEW_DUPLICATE_RELATION,
  SAMPLE_REVIEW_EPISODE_LEAD,
  SAMPLE_REVIEW_EPISODE_PEER,
  SAMPLE_REVIEW_LEAD_EXPIRED_AT,
  SAMPLE_REVIEW_LIN,
  SAMPLE_REVIEW_PEER_VALID_AT,
  SAMPLE_REVIEW_PROJECT,
  SAMPLE_REVIEW_QING,
  SAMPLE_REVIEW_RELATION,
  SAMPLE_REVIEW_SEPARATE,
  SAMPLE_REVIEW_ZHOU,
  SampleMemory,
  createSampleSeed,
} from "./sample.js";
import { assembleSubgraph } from "./subgraph.js";
import { temporalPhase } from "./temporal.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const HANDOVER = new Date("2025-05-31T16:00:00.000Z");

function reviewFacts(): ReviewFact[] {
  const seed = createSampleSeed(NOW);
  const names = new Map(seed.nodes.map((node) => [node.uuid, node.name]));
  return seed.facts.map((fact) => reviewFactFromMemory(fact, names));
}

function projectTimeline(facts = reviewFacts()) {
  return buildEntityTimeline({
    entityUuid: SAMPLE_REVIEW_PROJECT,
    facts,
    now: NOW,
    groupId: "main",
  });
}

function entry(timeline: ReturnType<typeof projectTimeline>, uuid: string) {
  const found = timeline.groups.flatMap((group) => group.entries).find((item) => item.fact.uuid === uuid);
  if (!found) throw new Error(`时间线上没有 ${uuid}`);
  return found;
}

describe("实体时间线", () => {
  it("清晰交接按时间排序，invalid_at 等于下一段 valid_at 时不算重叠", () => {
    const facts = reviewFacts().reverse();
    const timeline = projectTimeline(facts);
    const leaders = timeline.groups.find((group) => group.name === SAMPLE_REVIEW_RELATION);
    expect(leaders?.entries.map((item) => item.fact.uuid)).toEqual([
      SAMPLE_REVIEW_SEPARATE[0],
      SAMPLE_REVIEW_SEPARATE[1],
      SAMPLE_REVIEW_CONFLICT[0],
      SAMPLE_REVIEW_CONFLICT[1],
    ]);
    const chen = entry(timeline, SAMPLE_REVIEW_SEPARATE[0]);
    const qing = entry(timeline, SAMPLE_REVIEW_SEPARATE[1]);
    expect(chen.fact.invalid_at).toBe(qing.fact.valid_at);
    expect(shanghaiDate(new Date(chen.fact.invalid_at!))).toBe("2025-06-01");
    expect(chen.handoverTo).toEqual([qing.fact.uuid]);
    expect(qing.handoverFrom).toEqual([chen.fact.uuid]);
    expect(chen.overlapUuids).not.toContain(qing.fact.uuid);
    expect(validityWindowsOverlap(chen.fact, qing.fact)).toBe(false);
    expect(chen.counterpartName).toBe("陈宁");
    expect(qing.counterpartName).toBe("赵青");
    expect(chen.phase).toBe("expired");
    expect(qing.phase).toBe("expired");

    const before = timelineHoldersAt(leaders!.entries, new Date(HANDOVER.getTime() - 1));
    const atHandover = timelineHoldersAt(leaders!.entries, HANDOVER);
    expect(before.map((item) => item.counterpartUuid)).toEqual([SAMPLE_REVIEW_CHEN]);
    expect(atHandover.map((item) => item.counterpartUuid)).toEqual([SAMPLE_REVIEW_QING]);
  });

  it("重叠任期都留在同一关系组里", () => {
    const timeline = projectTimeline();
    const leaders = timeline.groups.find((group) => group.name === SAMPLE_REVIEW_RELATION)!;
    const lin = entry(timeline, SAMPLE_REVIEW_CONFLICT[0]);
    const zhou = entry(timeline, SAMPLE_REVIEW_CONFLICT[1]);
    expect(lin.overlapUuids).toContain(zhou.fact.uuid);
    expect(zhou.overlapUuids).toContain(lin.fact.uuid);
    expect(lin.handoverTo).not.toContain(zhou.fact.uuid);
    expect(zhou.fact.valid_at).toBe(SAMPLE_REVIEW_PEER_VALID_AT);
    const during = new Date("2026-06-14T16:00:00.000Z");
    expect(shanghaiDate(during)).toBe("2026-06-15");
    expect(timelineHoldersAt(leaders.entries, during).map((item) => item.counterpartUuid)).toEqual([
      SAMPLE_REVIEW_LIN,
      SAMPLE_REVIEW_ZHOU,
    ]);
    expect(lin.phase).toBe("current");
    expect(relationRemainsOpen(lin.fact.invalid_at)).toBe(true);
    expect(lin.fact.expired_at).toBe(SAMPLE_REVIEW_LEAD_EXPIRED_AT);
    expect(temporalPhase(lin.fact.valid_at, lin.fact.invalid_at, NOW)).toBe("current");
  });

  it("已失效的关系也会出现，单独的 expired_at 不把它标成失效", () => {
    const timeline = projectTimeline();
    const leaders = timeline.groups.find((group) => group.name === SAMPLE_REVIEW_RELATION)!;
    expect(leaders.entries.map((item) => item.fact.uuid)).toEqual(
      expect.arrayContaining([...SAMPLE_REVIEW_SEPARATE, ...SAMPLE_REVIEW_CONFLICT]),
    );
    const chen = entry(timeline, SAMPLE_REVIEW_SEPARATE[0]);
    expect(chen.remainsOpen).toBe(false);
    expect(chen.phase).toBe("expired");

    const expiredOnly: ReviewFact = {
      uuid: "expired-at-only",
      name: SAMPLE_REVIEW_RELATION,
      fact: "只有 expired_at 的对照",
      source_node_uuid: SAMPLE_REVIEW_PROJECT,
      target_node_uuid: SAMPLE_REVIEW_LIN,
      group_id: "main",
      valid_at: "2026-04-01T00:00:00.000Z",
      invalid_at: null,
      expired_at: "2020-01-01T00:00:00.000Z",
      episodes: [SAMPLE_REVIEW_EPISODE_LEAD],
    };
    const withExpiredOnly = buildEntityTimeline({
      entityUuid: SAMPLE_REVIEW_PROJECT,
      facts: [...reviewFacts(), expiredOnly],
      now: NOW,
      groupId: "main",
    });
    const kept = entry(withExpiredOnly, expiredOnly.uuid);
    expect(kept.remainsOpen).toBe(true);
    expect(kept.phase).toBe("current");
    expect(kept.fact.expired_at).toBe("2020-01-01T00:00:00.000Z");
    expect(relationRemainsOpen(kept.fact.invalid_at)).toBe(true);
  });

  it("同一次 valid_at 再按 invalid_at 排序，差一毫秒才算重叠", () => {
    const start = "2025-01-01T00:00:00.000Z";
    const earlierEnd = "2025-06-01T00:00:00.000Z";
    const laterEnd = "2025-07-01T00:00:00.000Z";
    const facts: ReviewFact[] = [
      fact("later", start, laterEnd, "person-b"),
      fact("earlier", start, earlierEnd, "person-a"),
      fact("overlap", new Date(Date.parse(earlierEnd) - 1).toISOString(), null, "person-c"),
      fact("touch", earlierEnd, null, "person-d"),
    ];
    const timeline = buildEntityTimeline({
      entityUuid: SAMPLE_REVIEW_PROJECT,
      facts,
      now: NOW,
      groupId: "main",
    });
    const group = timeline.groups[0]!;
    expect(group.entries.map((item) => item.fact.uuid)).toEqual(["earlier", "later", "overlap", "touch"]);
    const earlier = group.entries[0]!;
    const touch = group.entries[3]!;
    const overlap = group.entries[2]!;
    expect(earlier.handoverTo).toEqual(["touch"]);
    expect(touch.handoverFrom).toEqual(["earlier"]);
    expect(earlier.overlapUuids).not.toContain("touch");
    expect(earlier.overlapUuids).toContain("overlap");
    expect(overlap.overlapUuids).toContain("earlier");
    expect(overlap.handoverFrom).not.toContain("earlier");
  });

  it("保留引入片段的完整 UUID，供现有片段溯源使用", () => {
    const timeline = projectTimeline();
    const chen = entry(timeline, SAMPLE_REVIEW_SEPARATE[0]);
    const qing = entry(timeline, SAMPLE_REVIEW_SEPARATE[1]);
    const lin = entry(timeline, SAMPLE_REVIEW_CONFLICT[0]);
    expect(timelineTraceRequest(chen.fact)).toEqual({
      groupId: "main",
      uuids: [SAMPLE_REVIEW_EPISODE_LEAD],
    });
    expect(timelineTraceRequest(qing.fact).uuids).toEqual([SAMPLE_REVIEW_EPISODE_PEER]);
    expect(lin.fact.episodes).toEqual([SAMPLE_REVIEW_EPISODE_LEAD]);
    expect(chen.fact.uuid).toBe(SAMPLE_REVIEW_SEPARATE[0]);
    expect(chen.fact.episodes[0]).toHaveLength(SAMPLE_REVIEW_EPISODE_LEAD.length);
  });

  it("同一个人的时间线能看到自己的任期和来源，可能重复的代号各自保留", () => {
    const facts = reviewFacts();
    const lin = buildEntityTimeline({
      entityUuid: SAMPLE_REVIEW_LIN,
      facts,
      now: NOW,
      groupId: "main",
    });
    expect(lin.groups.map((group) => group.name)).toEqual([SAMPLE_REVIEW_RELATION]);
    const term = lin.groups[0]!.entries[0]!;
    expect(term.direction).toBe("incoming");
    expect(term.counterpartUuid).toBe(SAMPLE_REVIEW_PROJECT);
    expect(term.counterpartName).toBe("样例项目");
    expect(term.fact.episodes).toEqual([SAMPLE_REVIEW_EPISODE_LEAD]);
    expect(term.remainsOpen).toBe(true);

    const chen = buildEntityTimeline({
      entityUuid: SAMPLE_REVIEW_CHEN,
      facts,
      now: NOW,
      groupId: "main",
    });
    expect(chen.groups[0]!.entries.map((item) => item.fact.uuid)).toEqual([SAMPLE_REVIEW_SEPARATE[0]]);
    expect(chen.groups[0]!.entries[0]!.phase).toBe("expired");

    const project = projectTimeline(facts);
    const codes = project.groups.find((group) => group.name === SAMPLE_REVIEW_DUPLICATE_RELATION)!;
    expect(codes.entries.map((item) => item.fact.uuid)).toEqual([...SAMPLE_REVIEW_DUPLICATE]);
    expect(codes.entries[0]!.counterpartUuid).toBe(SAMPLE_REVIEW_CODE);
    expect(codes.entries[0]!.overlapUuids).toContain(SAMPLE_REVIEW_DUPLICATE[1]);
    expect(codes.entries[1]!.fact.fact).toBe(codes.entries[0]!.fact.fact);
    expect(project.groups.map((group) => group.name)).toEqual([
      SAMPLE_REVIEW_RELATION,
      SAMPLE_REVIEW_DUPLICATE_RELATION,
    ]);
  });

  it("默认子图不画已失效边时，时间线仍保留陈宁和赵青", () => {
    const memory = new SampleMemory(NOW);
    const episodes = memory.episodesFor("main", SUBGRAPH_EPISODE_LIMIT);
    const provenance = memory.provenance(episodes.map((episode) => episode.uuid));
    const graph = assembleSubgraph({
      provenanceNodes: provenance.nodes,
      provenanceEdges: provenance.edges,
      episodes,
      now: NOW,
    });
    const names = new Map(graph.nodes.map((node) => [node.id, node.name]));
    const loaded = graph.links.map((link) => reviewFactFromLink(link, names));
    const drawn = loaded.filter((fact) => temporalPhase(fact.valid_at, fact.invalid_at, NOW) !== "expired");
    expect(drawn.some((fact) => fact.target_node_uuid === SAMPLE_REVIEW_CHEN)).toBe(false);
    expect(drawn.some((fact) => fact.target_node_uuid === SAMPLE_REVIEW_QING)).toBe(false);

    const timeline = buildEntityTimeline({
      entityUuid: SAMPLE_REVIEW_PROJECT,
      facts: selectEntityTimelineFacts(loaded, SAMPLE_REVIEW_PROJECT, "main"),
      now: NOW,
      groupId: "main",
    });
    const leaders = timeline.groups.find((group) => group.name === SAMPLE_REVIEW_RELATION);
    expect(leaders?.entries.map((item) => item.counterpartName)).toEqual(["陈宁", "赵青", "林夏", "周衡"]);
    expect(entry(timeline, SAMPLE_REVIEW_SEPARATE[0]).fact.episodes).toEqual([SAMPLE_REVIEW_EPISODE_LEAD]);
  });

  it("补齐时不改写已加载事实，也不丢掉另一条 UUID", () => {
    const [original] = reviewFacts().filter((fact) => fact.uuid === SAMPLE_REVIEW_SEPARATE[0]);
    const rewritten: ReviewFact = { ...original!, fact: "被改写过的正文", invalid_at: null };
    const added: ReviewFact = fact("added-term", "2024-01-01T00:00:00.000Z", "2024-06-01T00:00:00.000Z", "other");
    const merged = mergeTimelineFacts([original!], [rewritten, added]);
    expect(merged.map((fact) => fact.uuid)).toEqual([original!.uuid, added.uuid]);
    expect(merged[0]!.fact).toBe(original!.fact);
    expect(merged[0]!.invalid_at).toBe(original!.invalid_at);

    const selected = selectEntityTimelineFacts(
      [
        original!,
        { ...original!, fact: "重复 UUID" },
        fact("other-entity", "2025-01-01T00:00:00.000Z", null, "nobody", "other-source"),
        { ...fact("other-group", "2025-01-01T00:00:00.000Z", null, SAMPLE_REVIEW_CHEN), group_id: "lab" },
      ],
      SAMPLE_REVIEW_PROJECT,
      "main",
    );
    expect(selected.map((fact) => fact.uuid)).toEqual([original!.uuid]);
  });
});

function fact(
  uuid: string,
  validAt: string,
  invalidAt: string | null,
  target: string,
  source = SAMPLE_REVIEW_PROJECT,
): ReviewFact {
  return {
    uuid,
    name: SAMPLE_REVIEW_RELATION,
    fact: uuid,
    source_node_uuid: source,
    target_node_uuid: target,
    group_id: "main",
    valid_at: validAt,
    invalid_at: invalidAt,
    expired_at: null,
    episodes: [SAMPLE_REVIEW_EPISODE_LEAD],
  };
}
