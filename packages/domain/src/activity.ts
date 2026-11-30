import type { MemoryEpisode, MemoryFact, MemoryNode } from "./types.js";
import { temporalPhase, type TemporalPhase } from "./temporal.js";
import { resolveSourceWithAliases, type SourceAlias } from "./sourceAlias.js";
import {
  resolveSource,
  SOURCE_RULES,
  UNKNOWN_SOURCE_ID,
  type ResolvedSource,
  type SourceRule,
} from "./sourceMap.js";

export interface ActivityItem {
  uuid: string;
  name: string;
  groupId: string;
  /** 入库时间，对应片段的 created_at。无效或缺失为 null，排序时放在最后。 */
  createdAt: string | null;
  sourceType: string;
  content: string | null;
  contentAvailable: boolean;
  contentScope: string;
  source: ResolvedSource;
}

export interface ActivitySourceOption {
  id: string;
  label: string;
  kind: ResolvedSource["kind"];
  /**
   * 这一项只对应一条来源说明时，放那条原文。
   * 未识别来源，或同一个 Agent 归并了多条不同说明时为空。各条片段上仍保留原文。
   */
  sourceDescription: string;
  count: number;
}

export interface ActivityFeed {
  groupId: string;
  sortedBy: "ingested_at_desc";
  timezone: "Asia/Shanghai";
  items: ActivityItem[];
  sources: ActivitySourceOption[];
}

export interface ActivityEndpoint {
  uuid: string;
  name: string | null;
  scope: string | null;
}

export interface ActivityFactView {
  uuid: string;
  name: string;
  fact: string;
  temporal: TemporalPhase;
  source: ActivityEndpoint;
  target: ActivityEndpoint;
}

export interface ActivityEpisodeTrace {
  episodeUuid: string;
  found: boolean;
  name: string | null;
  content: string | null;
  contentAvailable: boolean;
  contentScope: string;
  rangeNote: string;
  source: ResolvedSource | null;
  facts: ActivityFactView[];
  provenanceNote: string;
}

const CONTENT_PRESENT = "正文来自这次读到的片段。";
const CONTENT_EMPTY =
  "没有读到正文。片段 UUID 已完整保留。这次的可读范围只有名称、入库时间、分组和来源说明。";
const ENDPOINT_NAME_MISSING = "这次结果里没有该端点的名称，UUID 保持完整。";
const ENDPOINT_UUID_MISSING = "没有读到该端点的 UUID。";

function clampLimit(limit: number | undefined): number {
  if (limit == null || !Number.isFinite(limit)) return 30;
  return Math.min(30, Math.max(1, Math.round(limit)));
}

function ingestMillis(episode: MemoryEpisode): number | null {
  if (!episode.created_at?.trim()) return null;
  const value = Date.parse(episode.created_at);
  return Number.isNaN(value) ? null : value;
}

function compareIngestedAt(left: MemoryEpisode, right: MemoryEpisode): number {
  const a = ingestMillis(left);
  const b = ingestMillis(right);
  if (a == null && b == null) return left.uuid.localeCompare(right.uuid);
  if (a == null) return 1;
  if (b == null) return -1;
  if (a !== b) return b - a;
  return left.uuid.localeCompare(right.uuid);
}

function describeContent(content: string): Pick<ActivityItem, "content" | "contentAvailable" | "contentScope"> {
  if (content.trim()) return { content, contentAvailable: true, contentScope: CONTENT_PRESENT };
  return { content: null, contentAvailable: false, contentScope: CONTENT_EMPTY };
}

function resolveActivitySource(
  sourceDescription: string | null | undefined,
  rules: readonly SourceRule[],
  aliases: readonly SourceAlias[] | undefined,
): ResolvedSource {
  const value = sourceDescription ?? "";
  return aliases ? resolveSourceWithAliases(value, aliases, rules) : resolveSource(value, rules);
}

function toItem(
  episode: MemoryEpisode,
  rules: readonly SourceRule[],
  aliases: readonly SourceAlias[] | undefined,
): ActivityItem {
  const content = describeContent(episode.content ?? "");
  return {
    uuid: episode.uuid,
    name: episode.name,
    groupId: episode.group_id,
    createdAt: ingestMillis(episode) == null ? null : episode.created_at,
    sourceType: episode.source,
    content: content.content,
    contentAvailable: content.contentAvailable,
    contentScope: content.contentScope,
    source: resolveActivitySource(episode.source_description, rules, aliases),
  };
}

function collectSources(items: readonly ActivityItem[], rules: readonly SourceRule[]): ActivitySourceOption[] {
  const counts = new Map<string, { item: ActivityItem; count: number; descriptions: Set<string> }>();
  for (const item of items) {
    const current = counts.get(item.source.id);
    if (current) {
      current.count += 1;
      if (item.source.sourceDescription) current.descriptions.add(item.source.sourceDescription);
    } else {
      const descriptions = new Set<string>();
      if (item.source.sourceDescription) descriptions.add(item.source.sourceDescription);
      counts.set(item.source.id, { item, count: 1, descriptions });
    }
  }
  const order = new Map(rules.map((rule, index) => [rule.id, index]));
  return [...counts.entries()]
    .sort((left, right) => {
      const a = order.get(left[0]) ?? Number.MAX_SAFE_INTEGER;
      const b = order.get(right[0]) ?? Number.MAX_SAFE_INTEGER;
      if (a !== b) return a - b;
      return left[0].localeCompare(right[0]);
    })
    .map(([, entry]) => ({
      id: entry.item.source.id,
      label: entry.item.source.label,
      kind: entry.item.source.kind,
      sourceDescription:
        entry.item.source.id === UNKNOWN_SOURCE_ID || entry.descriptions.size !== 1
          ? ""
          : ([...entry.descriptions][0] ?? ""),
      count: entry.count,
    }));
}

export function buildActivityFeed(input: {
  episodes: readonly MemoryEpisode[];
  groupId: string;
  sourceId?: string;
  limit?: number;
  rules?: readonly SourceRule[];
  aliases?: readonly SourceAlias[];
}): ActivityFeed {
  const rules = input.rules ?? SOURCE_RULES;
  const items = input.episodes
    .filter((episode) => episode.group_id === input.groupId)
    .slice()
    .sort(compareIngestedAt)
    .map((episode) => toItem(episode, rules, input.aliases));
  const sourceId = input.sourceId?.trim() ?? "";
  const filtered = sourceId && sourceId !== "all" ? items.filter((item) => item.source.id === sourceId) : items;
  return {
    groupId: input.groupId,
    sortedBy: "ingested_at_desc",
    timezone: "Asia/Shanghai",
    items: filtered.slice(0, clampLimit(input.limit)),
    sources: collectSources(items, rules),
  };
}

function describeEndpoint(uuid: string, nodes: readonly MemoryNode[]): ActivityEndpoint {
  if (!uuid) return { uuid: "", name: null, scope: ENDPOINT_UUID_MISSING };
  const node = nodes.find((item) => item.uuid === uuid);
  const raw = node?.name.trim() ?? "";
  // 子图解析会在缺少名称时把 UUID 收成前 8 位当作名字。这里不当成名称，UUID 原样返回。
  const placeholder = raw.length > 0 && raw === uuid.slice(0, 8);
  if (!node || !raw || placeholder) return { uuid, name: null, scope: ENDPOINT_NAME_MISSING };
  return { uuid, name: raw, scope: null };
}

export function presentEpisodeTrace(input: {
  episodeUuid: string;
  episodes: readonly MemoryEpisode[];
  facts: readonly MemoryFact[];
  nodes: readonly MemoryNode[];
  rangeNote: string;
  provenanceNote?: string;
  now: Date;
  rules?: readonly SourceRule[];
  aliases?: readonly SourceAlias[];
}): ActivityEpisodeTrace {
  const episodeUuid = input.episodeUuid;
  const rules = input.rules ?? SOURCE_RULES;
  const episode = input.episodes.find((item) => item.uuid === episodeUuid) ?? null;
  const facts = input.facts
    .filter((fact) => fact.episodes.length === 0 || fact.episodes.includes(episodeUuid))
    .map((fact) => ({
      uuid: fact.uuid,
      name: fact.name,
      fact: fact.fact,
      temporal: temporalPhase(fact.valid_at, fact.invalid_at, input.now),
      source: describeEndpoint(fact.source_node_uuid, input.nodes),
      target: describeEndpoint(fact.target_node_uuid, input.nodes),
    }));
  if (!episode) {
    return {
      episodeUuid,
      found: false,
      name: null,
      content: null,
      contentAvailable: false,
      contentScope: `没有读到正文。片段 UUID 已完整保留。${input.rangeNote}`,
      rangeNote: input.rangeNote,
      source: null,
      facts,
      provenanceNote: input.provenanceNote ?? "",
    };
  }
  const content = describeContent(episode.content ?? "");
  return {
    episodeUuid: episode.uuid,
    found: true,
    name: episode.name,
    content: content.content,
    contentAvailable: content.contentAvailable,
    contentScope: content.contentScope,
    rangeNote: input.rangeNote,
    source: resolveActivitySource(episode.source_description, rules, input.aliases),
    facts,
    provenanceNote: input.provenanceNote ?? "",
  };
}
