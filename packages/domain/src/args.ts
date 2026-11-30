import { SettingsError } from "./errors.js";

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeGroupId(groupId: string): string {
  const trimmed = groupId.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(trimmed)) {
    throw new SettingsError("group_id 只允许字母、数字、点、下划线和短横线");
  }
  return trimmed;
}

export function buildFactQuery(input: { query: string; groupId: string; limit: number; centerNodeUuid?: string }) {
  const query = input.query.trim();
  if (!query) throw new SettingsError("查询词不能是空的");
  const args: Record<string, unknown> = {
    query,
    group_ids: normalizeGroupId(input.groupId),
    max_facts: clamp(input.limit, 1, 80),
  };
  if (input.centerNodeUuid) args.center_node_uuid = input.centerNodeUuid;
  return args;
}

export function buildNodeQuery(input: {
  query: string;
  groupId: string;
  limit: number;
  centerNodeUuid?: string;
  entityTypes?: string[];
}) {
  const query = input.query.trim();
  if (!query) throw new SettingsError("查询词不能是空的");
  const args: Record<string, unknown> = {
    query,
    group_ids: normalizeGroupId(input.groupId),
    max_nodes: clamp(input.limit, 1, 50),
  };
  if (input.centerNodeUuid) args.center_node_uuid = input.centerNodeUuid;
  if (input.entityTypes && input.entityTypes.length > 0) args.entity_types = input.entityTypes;
  return args;
}

export function buildEpisodeQuery(input: { groupId: string; limit: number }) {
  return {
    group_ids: normalizeGroupId(input.groupId),
    max_episodes: clamp(input.limit, 1, 30),
  };
}

export function buildAddMemoryArgs(input: {
  name: string;
  body: string;
  groupId: string;
  source: string;
  sourceDescription: string;
  referenceTime?: string;
}) {
  const name = input.name.trim();
  if (!name) throw new SettingsError("名称不能是空的");
  if (name.length > 200) throw new SettingsError("名称过长");
  const body = input.body;
  if (!body.trim()) throw new SettingsError("内容不能是空的");
  if (body.length > 100_000) throw new SettingsError("内容超过 100KB");
  if (input.source !== "text" && input.source !== "json" && input.source !== "message") {
    throw new SettingsError("来源类型只能是 text、json 或 message");
  }
  if (input.source === "json") {
    try {
      JSON.parse(body);
    } catch {
      throw new SettingsError("来源是 json 时，内容必须是合法的 JSON 文本");
    }
  }
  const args: Record<string, unknown> = {
    name,
    episode_body: body,
    group_id: normalizeGroupId(input.groupId),
    source: input.source,
    source_description: input.sourceDescription.trim().slice(0, 300),
  };
  if (input.referenceTime && input.referenceTime.trim()) {
    if (Number.isNaN(Date.parse(input.referenceTime))) throw new SettingsError("reference_time 不是 ISO 时间");
    args.reference_time = input.referenceTime;
  }
  return args;
}
