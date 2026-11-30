import { describe, expect, it } from "vitest";
import { EPISODE_RANGE_NOTE } from "./focus.js";
import { ACTIVITY_SAMPLE_IDS, createActivitySample } from "./activitySample.js";
import { buildActivityFeed, presentEpisodeTrace } from "./activity.js";
import {
  IMPORT_DRAFT_SOURCE_ID,
  IMPORT_MIGRATION_SOURCE_ID,
  SELFTEST_SOURCE_ID,
  UNKNOWN_SOURCE_LABEL,
  resolveSource,
  type SourceRule,
} from "./sourceMap.js";
import type { MemoryEpisode, MemoryFact, MemoryNode } from "./types.js";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const MIGRATION = "local-agent-migration import-ready";
const DRAFT = "共享记忆-可导入事实草稿.md (2026-11-30)";
const SELFTEST = "graphiti-memory self-test";

function episode(partial: Partial<MemoryEpisode> & Pick<MemoryEpisode, "uuid" | "name">): MemoryEpisode {
  return {
    content: partial.content ?? "正文",
    created_at: partial.created_at === undefined ? "2026-11-30T00:00:00.000Z" : partial.created_at,
    source: partial.source ?? "text",
    source_description: partial.source_description ?? "",
    group_id: partial.group_id ?? "main",
    uuid: partial.uuid,
    name: partial.name,
  };
}

describe("来源映射", () => {
  it("把抽查到的三种来源说明映射成类别，原文不改写", () => {
    expect(resolveSource(MIGRATION)).toMatchObject({ label: "手动导入", kind: "category", sourceDescription: MIGRATION });
    expect(resolveSource(DRAFT)).toMatchObject({
      id: IMPORT_DRAFT_SOURCE_ID,
      label: "手动导入",
      sourceDescription: DRAFT,
    });
    expect(resolveSource(`  ${SELFTEST}  `)).toMatchObject({
      id: SELFTEST_SOURCE_ID,
      label: "自检",
      sourceDescription: SELFTEST,
    });
    expect(resolveSource(MIGRATION).id).not.toBe(resolveSource(DRAFT).id);
  });

  it("片段标题和接近的字符串都不是已确认来源", () => {
    for (const value of [
      "共享记忆导入 1. 人与偏好",
      "共享记忆导入 2. 机器与网络",
      "共享记忆导入 4. 助手对照",
      "graphiti-selftest-41d39089",
      "graphiti-selftest-activity",
      "local-agent-migration import-ready extra",
      "graphiti-memory self-test extra",
      "ori",
      "Claude Code",
    ]) {
      expect(resolveSource(value).label).toBe(UNKNOWN_SOURCE_LABEL);
    }
  });

  it("Agent 名称只在全文相等时认得，映射表可以换掉", () => {
    expect(resolveSource("Ori")).toMatchObject({ label: "Ori", kind: "agent" });
    expect(resolveSource("给对象做程序用的·任务队列工具").kind).toBe("agent");
    expect(resolveSource("来自 Ori 的笔记").label).toBe(UNKNOWN_SOURCE_LABEL);
    const rules: SourceRule[] = [{ id: "custom", sourceDescription: "desk-note", label: "自定义", kind: "category" }];
    expect(resolveSource("desk-note", rules)).toMatchObject({ id: "custom", label: "自定义" });
    expect(resolveSource("Ori", rules).label).toBe(UNKNOWN_SOURCE_LABEL);
    expect(resolveSource("").label).toBe(UNKNOWN_SOURCE_LABEL);
  });
});

describe("活动流", () => {
  it("样例按入库时间从新到旧，并能按三种来源筛选", () => {
    const sample = createActivitySample();
    const shuffled = [...sample.episodes].reverse();
    const feed = buildActivityFeed({ episodes: shuffled, groupId: "main" });
    expect(feed.sortedBy).toBe("ingested_at_desc");
    expect(feed.timezone).toBe("Asia/Shanghai");
    expect(feed.items.map((item) => item.name)).toEqual([
      "graphiti-selftest-41d39089",
      "共享记忆导入 4. 助手对照",
      "共享记忆导入 2. 机器与网络",
      "共享记忆导入 1. 人与偏好",
    ]);
    expect(feed.sources.map((source) => source.sourceDescription)).toEqual([MIGRATION, DRAFT, SELFTEST]);
    expect(feed.sources.find((source) => source.id === IMPORT_MIGRATION_SOURCE_ID)?.count).toBe(2);
    expect(feed.items.every((item) => item.contentAvailable === false)).toBe(true);
    expect(feed.items[0]?.contentScope).toContain("UUID");

    const migration = buildActivityFeed({ episodes: sample.episodes, groupId: "main", sourceId: IMPORT_MIGRATION_SOURCE_ID });
    expect(migration.items).toHaveLength(2);
    expect(migration.items.every((item) => item.source.label === "手动导入")).toBe(true);
    expect(migration.sources).toHaveLength(3);

    const selfTest = buildActivityFeed({ episodes: sample.episodes, groupId: "main", sourceId: SELFTEST_SOURCE_ID });
    expect(selfTest.items.map((item) => item.source.sourceDescription)).toEqual([SELFTEST]);
  });

  it("按分组筛选，无效入库时间排在最后，未识别来源合并为来源未知", () => {
    const episodes = [
      episode({ uuid: "late", name: "晚", created_at: "2026-11-30T08:00:00.000Z", source_description: "Ori", group_id: "main" }),
      episode({ uuid: "early", name: "早", created_at: "2026-11-30T01:00:00.000Z", source_description: "Codex", group_id: "main" }),
      episode({ uuid: "missing-time", name: "无时间", created_at: null, source_description: "没见过的甲", group_id: "main" }),
      episode({ uuid: "bad-time", name: "坏时间", created_at: "not-a-time", source_description: "没见过的乙", group_id: "main" }),
      episode({ uuid: "lab", name: "另一组", created_at: "2026-11-30T09:00:00.000Z", source_description: "Claude", group_id: "lab" }),
    ];
    const feed = buildActivityFeed({ episodes, groupId: "main", limit: 1 });
    expect(feed.items.map((item) => item.uuid)).toEqual(["late"]);
    expect(feed.sources.map((source) => source.id)).toEqual(["agent:ori", "agent:codex", "unknown"]);
    expect(feed.sources.find((source) => source.id === "unknown")).toMatchObject({ label: UNKNOWN_SOURCE_LABEL, count: 2 });
    const full = buildActivityFeed({ episodes, groupId: "main" });
    expect(full.items.map((item) => item.uuid)).toEqual(["late", "early", "bad-time", "missing-time"]);
    const lab = buildActivityFeed({ episodes, groupId: "lab" });
    expect(lab.items.map((item) => item.name)).toEqual(["另一组"]);
    expect(lab.items[0]?.source.label).toBe("Claude");
  });
});

describe("片段关联事实", () => {
  it("从样例片段取到事实，来源 UUID 不截断，没有正文时说明范围", () => {
    const sample = createActivitySample();
    const ids = ACTIVITY_SAMPLE_IDS;
    const trace = presentEpisodeTrace({
      episodeUuid: ids.machines,
      episodes: sample.episodes,
      facts: sample.facts,
      nodes: sample.nodes,
      rangeNote: EPISODE_RANGE_NOTE,
      now: NOW,
    });
    expect(trace.found).toBe(true);
    expect(trace.episodeUuid).toBe(ids.machines);
    expect(trace.contentAvailable).toBe(false);
    expect(trace.contentScope).toContain("没有读到正文");
    expect(trace.contentScope).toContain("UUID");
    expect(trace.facts).toHaveLength(1);
    expect(trace.facts[0]?.source.uuid).toBe(ids.missingNode);
    expect(trace.facts[0]?.source.uuid).not.toBe(ids.missingNode.slice(0, 8));
    expect(trace.facts[0]?.source.name).toBeNull();
    expect(trace.facts[0]?.source.scope).toContain("UUID 保持完整");
    expect(trace.facts[0]?.target.uuid).toBe(ids.nodeB);
    expect(trace.facts[0]?.target.name).toBe("样例端点乙");
  });

  it("读不到片段时保留请求的 UUID，并忽略名称被收成前 8 位的占位", () => {
    const full = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const nodes: MemoryNode[] = [
      {
        uuid: full,
        name: full.slice(0, 8),
        labels: [],
        created_at: null,
        summary: null,
        group_id: "main",
        attributes: {},
      },
    ];
    const facts: MemoryFact[] = [
      {
        uuid: "fact-kept",
        name: "LINKS",
        fact: "关联还在。",
        source_node_uuid: full,
        target_node_uuid: "",
        group_id: "main",
        created_at: null,
        valid_at: null,
        invalid_at: null,
        expired_at: null,
        episodes: ["absent-episode-uuid-0123456789"],
        attributes: {},
      },
    ];
    const trace = presentEpisodeTrace({
      episodeUuid: "absent-episode-uuid-0123456789",
      episodes: [],
      facts,
      nodes,
      rangeNote: EPISODE_RANGE_NOTE,
      now: NOW,
    });
    expect(trace.found).toBe(false);
    expect(trace.episodeUuid).toBe("absent-episode-uuid-0123456789");
    expect(trace.contentScope).toContain(EPISODE_RANGE_NOTE);
    expect(trace.facts[0]?.source.uuid).toBe(full);
    expect(trace.facts[0]?.source.name).toBeNull();
    expect(trace.facts[0]?.target.uuid).toBe("");
    expect(trace.facts[0]?.target.scope).toContain("没有读到该端点的 UUID");
  });
});
