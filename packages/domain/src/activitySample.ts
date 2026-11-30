import type { MemoryEpisode, MemoryFact, MemoryNode } from "./types.js";

/** 活动流样例用的稳定 UUID。只服务活动流演示，不写入查询页的样例记忆。 */
export const ACTIVITY_SAMPLE_IDS = {
  preferences: "c0ffee00-1111-4111-8111-000000000001",
  machines: "c0ffee00-1111-4111-8111-000000000002",
  assistants: "c0ffee00-1111-4111-8111-000000000003",
  selfTest: "c0ffee00-1111-4111-8111-000000000004",
  nodeA: "c0ffee00-2222-4222-8222-0000000000a1",
  nodeB: "c0ffee00-2222-4222-8222-0000000000b2",
  missingNode: "c0ffee00-2222-4222-8222-000000000099",
  factPreferences: "c0ffee00-3333-4333-8333-000000000001",
  factMachines: "c0ffee00-3333-4333-8333-000000000002",
  factAssistants: "c0ffee00-3333-4333-8333-000000000003",
  factSelfTest: "c0ffee00-3333-4333-8333-000000000004",
} as const;

const IMPORT_MIGRATION = "local-agent-migration import-ready";
const IMPORT_DRAFT = "共享记忆-可导入事实草稿.md (2026-11-30)";
const SELFTEST = "graphiti-memory self-test";

function episode(
  uuid: string,
  name: string,
  createdAt: string,
  sourceDescription: string,
): MemoryEpisode {
  return {
    uuid,
    name,
    content: "",
    created_at: createdAt,
    source: "text",
    source_description: sourceDescription,
    group_id: "main",
  };
}

function fact(
  uuid: string,
  text: string,
  episodeUuid: string,
  sourceNodeUuid: string,
  targetNodeUuid: string,
  createdAt: string,
): MemoryFact {
  return {
    uuid,
    name: "SAMPLE_LINK",
    fact: text,
    source_node_uuid: sourceNodeUuid,
    target_node_uuid: targetNodeUuid,
    group_id: "main",
    created_at: createdAt,
    valid_at: createdAt,
    invalid_at: null,
    expired_at: null,
    episodes: [episodeUuid],
    attributes: {},
  };
}

/**
 * 抽查到的 4 条片段。名称和 source_description 保持原文。
 * 入库时间只用于把样例排成活动流，不是这些片段在真实图谱里的时间。
 * 正文留空：样例没有真实正文，活动流走「读不到正文」分支。
 * 事实是演示用的虚构句子，用来从片段看到关联事实。
 */
export function createActivitySample(): {
  episodes: MemoryEpisode[];
  facts: MemoryFact[];
  nodes: MemoryNode[];
} {
  const ids = ACTIVITY_SAMPLE_IDS;
  const nodes: MemoryNode[] = [
    {
      uuid: ids.nodeA,
      name: "样例端点甲",
      labels: ["Entity"],
      created_at: "2026-11-30T03:20:00.000Z",
      summary: "活动流演示用的虚构端点。",
      group_id: "main",
      attributes: {},
    },
    {
      uuid: ids.nodeB,
      name: "样例端点乙",
      labels: ["Topic"],
      created_at: "2026-11-30T03:20:00.000Z",
      summary: "活动流演示用的虚构端点。",
      group_id: "main",
      attributes: {},
    },
  ];
  const episodes = [
    episode(ids.preferences, "共享记忆导入 1. 人与偏好", "2026-11-30T03:20:00.000Z", IMPORT_MIGRATION),
    episode(ids.machines, "共享记忆导入 2. 机器与网络", "2026-11-30T06:05:00.000Z", IMPORT_MIGRATION),
    episode(ids.assistants, "共享记忆导入 4. 助手对照", "2026-11-30T08:40:00.000Z", IMPORT_DRAFT),
    episode(ids.selfTest, "graphiti-selftest-41d39089", "2026-11-30T10:15:00.000Z", SELFTEST),
  ];
  const facts = [
    fact(ids.factPreferences, "样例事实：这条手动导入保留了片段 UUID。", ids.preferences, ids.nodeA, ids.nodeB, "2026-11-30T03:20:00.000Z"),
    fact(
      ids.factMachines,
      "样例事实：这条没有正文，起点名称也不在这次结果里。",
      ids.machines,
      ids.missingNode,
      ids.nodeB,
      "2026-11-30T06:05:00.000Z",
    ),
    fact(ids.factAssistants, "样例事实：另一条手动导入使用了不同的来源说明。", ids.assistants, ids.nodeA, ids.nodeB, "2026-11-30T08:40:00.000Z"),
    fact(ids.factSelfTest, "样例事实：自检片段产生了一条演示事实。", ids.selfTest, ids.nodeB, ids.nodeA, "2026-11-30T10:15:00.000Z"),
  ];
  return { episodes, facts, nodes };
}
