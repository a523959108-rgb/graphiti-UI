import { normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { normalizeMcpUrl } from "./loopback.js";
import { TEMPORAL_LABEL, temporalPhase, type TemporalPhase } from "./temporal.js";
import { DEFAULT_SETTINGS, type MemoryEpisode, type MemoryFact } from "./types.js";
import { SampleMemory } from "./sample.js";

/** 启动时必须显式给出。连接器不会在缺省时改用控制台的默认分组。 */
export const PROJECT_MEMORY_GROUP_ENV = "GRAPHITI_MEMORY_GROUP";
export const PROJECT_MEMORY_MODE_ENV = "GRAPHITI_MEMORY_MODE";
export const PROJECT_MEMORY_URL_ENV = "GRAPHITI_MCP_URL";

export const PROJECT_MEMORY_BOUND_GROUP = "alpha-memory";
export const PROJECT_MEMORY_OTHER_GROUP = "beta-memory";
export const PROJECT_MEMORY_NAME = "同名项目";
export const PROJECT_MEMORY_BOUND_FACT = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
export const PROJECT_MEMORY_OTHER_FACT = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
export const PROJECT_MEMORY_EXPIRED_FACT = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";
export const PROJECT_MEMORY_BOUND_EPISODE = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
export const PROJECT_MEMORY_OTHER_EPISODE = "dddddddd-dddd-4ddd-8ddd-ddddddddddd2";
export const PROJECT_MEMORY_ARCHIVED_EPISODE = "dddddddd-dddd-4ddd-8ddd-dddddddddd99";
export const PROJECT_MEMORY_EMPTY_QUERY = "不会命中的项目代号-空结果";
export const PROJECT_MEMORY_BOUND_TEXT = "只应被绑定分组读到的同名项目记忆。";
export const PROJECT_MEMORY_OTHER_TEXT = "另一个分组里的同名项目记忆，不能泄漏。";
export const PROJECT_MEMORY_EXPIRED_TEXT = "同名项目里一条已经失效的决定。";
export const PROJECT_MEMORY_BOUND_BODY = "alpha 分组里同名项目的来源正文。";
export const PROJECT_MEMORY_OTHER_BODY = "beta 分组的来源正文，不能被 alpha 读到。";

const GROUP_ARGUMENT_KEYS = new Set(["group", "group_id", "group_ids", "groupId", "groupIds"]);

export const PROJECT_MEMORY_TOOLS = ["query_project_memory", "get_project_fact", "trace_project_sources"] as const;
export type ProjectMemoryToolName = (typeof PROJECT_MEMORY_TOOLS)[number];

export interface ProjectMemoryStartup {
  groupId: string;
  mode: "sample" | "live";
  mcpUrl: string;
}

export interface ProjectFactView {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  validAt: string | null;
  invalidAt: string | null;
  expiredAt: string | null;
  temporal: TemporalPhase;
  temporalLabel: string;
  sourceUuids: string[];
}

export interface ProjectEpisodeView {
  uuid: string;
  name: string;
  content: string;
  createdAt: string | null;
  sourceDescription: string;
  groupId: string;
}

export interface ProjectSourceGap {
  uuid: string;
  rangeNote: string;
}

export interface ProjectMemoryToolDefinition {
  name: ProjectMemoryToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: true; destructiveHint: false; openWorldHint: true };
}

export function parseProjectMemoryStartup(env: {
  GRAPHITI_MEMORY_GROUP?: string;
  GRAPHITI_MEMORY_MODE?: string;
  GRAPHITI_MCP_URL?: string;
}): ProjectMemoryStartup {
  const rawGroup = env.GRAPHITI_MEMORY_GROUP;
  if (rawGroup === undefined || rawGroup.trim() === "") {
    throw new SettingsError(
      "GRAPHITI_MEMORY_GROUP 必须在启动配置里给出。不能省略，也不会回退到默认分组。",
    );
  }
  const groupId = normalizeGroupId(rawGroup);
  const mode = env.GRAPHITI_MEMORY_MODE?.trim();
  if (mode !== "sample" && mode !== "live") {
    throw new SettingsError("GRAPHITI_MEMORY_MODE 必须是 sample 或 live，没有默认模式。");
  }
  // 缺省的只是既有回环 MCP 地址。分组在上面已经要求显式给出。
  const mcpUrl = normalizeMcpUrl(env.GRAPHITI_MCP_URL?.trim() || DEFAULT_SETTINGS.mcpUrl);
  return { groupId, mode, mcpUrl };
}

export function projectGroupOverrideMessage(groupId: string): string {
  return `分组已由启动配置固定为 ${groupId}，请求参数不能覆盖，也不会改去其他分组。`;
}

export function hasGroupOverride(value: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (current: unknown): boolean => {
    if (!current || typeof current !== "object") return false;
    if (seen.has(current)) return false;
    seen.add(current);
    if (Array.isArray(current)) return current.some((item) => visit(item));
    for (const [key, inner] of Object.entries(current as Record<string, unknown>)) {
      if (GROUP_ARGUMENT_KEYS.has(key)) return true;
      if (visit(inner)) return true;
    }
    return false;
  };
  return visit(value);
}

export function keepBoundFacts(facts: MemoryFact[], groupId: string): MemoryFact[] {
  const group = normalizeGroupId(groupId);
  return facts.filter((fact) => fact.group_id === group);
}

export function keepBoundEpisodes(episodes: MemoryEpisode[], groupId: string): MemoryEpisode[] {
  const group = normalizeGroupId(groupId);
  return episodes.filter((episode) => episode.group_id === group);
}

export function presentProjectFact(fact: MemoryFact, now: Date): ProjectFactView {
  const temporal = temporalPhase(fact.valid_at, fact.invalid_at, now);
  return {
    uuid: fact.uuid,
    name: fact.name,
    fact: fact.fact,
    groupId: fact.group_id,
    validAt: fact.valid_at,
    invalidAt: fact.invalid_at,
    expiredAt: fact.expired_at,
    temporal,
    temporalLabel: TEMPORAL_LABEL[temporal],
    sourceUuids: [...fact.episodes],
  };
}

export function presentProjectEpisode(episode: MemoryEpisode): ProjectEpisodeView {
  return {
    uuid: episode.uuid,
    name: episode.name,
    content: episode.content,
    createdAt: episode.created_at,
    sourceDescription: episode.source_description,
    groupId: episode.group_id,
  };
}

export function projectMemoryToolDefinitions(): ProjectMemoryToolDefinition[] {
  const readonly = { readOnlyHint: true as const, destructiveHint: false as const, openWorldHint: true as const };
  return [
    {
      name: "query_project_memory",
      description:
        "在启动时绑定的那一个 Graphiti 分组里，按项目名检索事实。返回事实正文、有效期、事实 UUID 和全部来源 UUID。不接受分组参数。没有命中时仍是成功，facts 为空。超时是失败，不会当成空结果。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          project: { type: "string", description: "项目名或要检索的原话。不能为空。" },
          limit: { type: "integer", minimum: 1, maximum: 80, description: "最多返回多少条，默认 10。" },
        },
        required: ["project"],
      },
      annotations: readonly,
    },
    {
      name: "get_project_fact",
      description:
        "按事实 UUID 读取这一条，并核对它属于启动时绑定的分组。别的分组里的 UUID 不会返回正文。返回有效期、事实 UUID 和全部来源 UUID。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          uuid: { type: "string", description: "事实 UUID。" },
        },
        required: ["uuid"],
      },
      annotations: readonly,
    },
    {
      name: "trace_project_sources",
      description:
        "按来源片段 UUID 读取正文，并只保留绑定分组里的关联事实。能读到的返回原文；超出当前可读范围的保留来源 UUID 和范围说明，不编造正文。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          uuids: {
            type: "array",
            minItems: 1,
            maxItems: 40,
            items: { type: "string" },
            description: "来源片段 UUID，1 到 40 个。",
          },
        },
        required: ["uuids"],
      },
      annotations: readonly,
    },
  ];
}

function projectFact(input: {
  uuid: string;
  fact: string;
  groupId: string;
  validAt: string;
  invalidAt: string | null;
  source: string;
  target: string;
  episodes: string[];
}): MemoryFact {
  return {
    uuid: input.uuid,
    name: "项目说明",
    fact: input.fact,
    source_node_uuid: input.source,
    target_node_uuid: input.target,
    group_id: input.groupId,
    created_at: input.validAt,
    valid_at: input.validAt,
    invalid_at: input.invalidAt,
    expired_at: null,
    episodes: input.episodes,
    attributes: {},
  };
}

/**
 * 在通用样例之外加上两个同名项目，只给这个连接器的样例模式用。
 * 不改 createSampleSeed，因此控制台原有样例的相对顺序不变。
 */
export function createProjectMemorySample(now?: Date): SampleMemory {
  const memory = new SampleMemory(now);
  const alpha = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
  const beta = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
  const peer = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";
  memory.nodes.push(
    {
      uuid: alpha,
      name: PROJECT_MEMORY_NAME,
      labels: ["Entity"],
      created_at: "2020-01-02T00:00:00.000Z",
      summary: "绑定分组里的同名项目。",
      group_id: PROJECT_MEMORY_BOUND_GROUP,
      attributes: {},
    },
    {
      uuid: beta,
      name: PROJECT_MEMORY_NAME,
      labels: ["Entity"],
      created_at: "2020-01-02T00:00:00.000Z",
      summary: "另一个分组里的同名项目。",
      group_id: PROJECT_MEMORY_OTHER_GROUP,
      attributes: {},
    },
    {
      uuid: peer,
      name: "同名项目对端",
      labels: ["Object"],
      created_at: "2020-01-02T00:00:00.000Z",
      summary: "用来挂事实的虚构对端。",
      group_id: PROJECT_MEMORY_BOUND_GROUP,
      attributes: {},
    },
  );
  memory.facts.push(
    projectFact({
      uuid: PROJECT_MEMORY_BOUND_FACT,
      fact: PROJECT_MEMORY_BOUND_TEXT,
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      validAt: "2020-01-02T00:00:00.000Z",
      invalidAt: null,
      source: alpha,
      target: peer,
      episodes: [PROJECT_MEMORY_BOUND_EPISODE, PROJECT_MEMORY_ARCHIVED_EPISODE],
    }),
    projectFact({
      uuid: PROJECT_MEMORY_OTHER_FACT,
      fact: PROJECT_MEMORY_OTHER_TEXT,
      groupId: PROJECT_MEMORY_OTHER_GROUP,
      validAt: "2020-01-02T00:00:00.000Z",
      invalidAt: null,
      source: beta,
      target: peer,
      episodes: [PROJECT_MEMORY_OTHER_EPISODE, PROJECT_MEMORY_ARCHIVED_EPISODE],
    }),
    projectFact({
      uuid: PROJECT_MEMORY_EXPIRED_FACT,
      fact: PROJECT_MEMORY_EXPIRED_TEXT,
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      validAt: "2020-01-01T00:00:00.000Z",
      invalidAt: "2020-06-01T00:00:00.000Z",
      source: alpha,
      target: peer,
      episodes: [PROJECT_MEMORY_BOUND_EPISODE],
    }),
  );
  memory.episodes.push(
    {
      uuid: PROJECT_MEMORY_BOUND_EPISODE,
      name: "同名项目来源",
      content: PROJECT_MEMORY_BOUND_BODY,
      created_at: "2026-11-30T02:00:00.000Z",
      source: "text",
      source_description: "连接器样例",
      group_id: PROJECT_MEMORY_BOUND_GROUP,
    },
    {
      uuid: PROJECT_MEMORY_OTHER_EPISODE,
      name: "另一分组来源",
      content: PROJECT_MEMORY_OTHER_BODY,
      created_at: "2026-11-30T02:00:00.000Z",
      source: "text",
      source_description: "连接器样例",
      group_id: PROJECT_MEMORY_OTHER_GROUP,
    },
  );
  return memory;
}
