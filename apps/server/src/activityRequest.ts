import {
  buildActivityFeed,
  buildEpisodeQuery,
  createActivitySample,
  EPISODE_RANGE_NOTE,
  EPISODE_READ_LIMIT,
  normalizeEpisodeUuids,
  presentEpisodeTrace,
  SettingsError,
  type ActivityEpisodeTrace,
  type ActivityFeed,
  type ConsoleMode,
  type MemoryEpisode,
  type SampleMemory,
  type SourceAlias,
} from "@graphiti-ui/domain";
import { traceEpisodes } from "./graphRequest.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface ActivityResponse extends ActivityFeed {
  windowNote: string;
}

function assertEpisodeUuid(value: string): string {
  const uuid = normalizeEpisodeUuids([value], 1)[0] ?? "";
  if (!uuid) throw new SettingsError("片段 UUID 不能是空的");
  if (uuid.length > 128) throw new SettingsError("片段 UUID 过长");
  return uuid;
}

function windowNote(mode: ConsoleMode): string {
  if (mode === "sample") {
    return "样例活动流按入库时间从新到旧排列，时间显示为北京时间。这 4 条只在本进程内存里，入库时间只用于排序，不是真实图谱里的时间。样例没有放入正文。";
  }
  return "按入库时间从新到旧排列，时间显示为北京时间。实时模式只含该分组最近最多 30 条片段，不是全库时间线。";
}

export async function loadWindowEpisodes(input: {
  mode: ConsoleMode;
  groupId: string;
  callTool: ToolCaller;
}): Promise<MemoryEpisode[]> {
  if (input.mode === "sample") return createActivitySample().episodes;
  return episodesFrom(
    await input.callTool("get_episodes", buildEpisodeQuery({ groupId: input.groupId, limit: EPISODE_READ_LIMIT })),
  );
}

export async function loadActivity(input: {
  mode: ConsoleMode;
  groupId: string;
  sourceId: string;
  limit: number;
  callTool: ToolCaller;
  aliases?: readonly SourceAlias[];
}): Promise<ActivityResponse> {
  const episodes = await loadWindowEpisodes(input);
  const feed = buildActivityFeed({
    episodes,
    groupId: input.groupId,
    sourceId: input.sourceId,
    limit: input.limit,
    aliases: input.aliases,
  });
  return { ...feed, windowNote: windowNote(input.mode) };
}

export async function loadActivityTrace(input: {
  mode: ConsoleMode;
  groupId: string;
  episodeUuid: string;
  sample: SampleMemory;
  callTool: ToolCaller;
  now: Date;
  aliases?: readonly SourceAlias[];
}): Promise<ActivityEpisodeTrace> {
  const episodeUuid = assertEpisodeUuid(input.episodeUuid);
  if (input.mode === "sample") {
    const sample = createActivitySample();
    return presentEpisodeTrace({
      episodeUuid,
      episodes: sample.episodes,
      facts: sample.facts,
      nodes: sample.nodes,
      rangeNote: EPISODE_RANGE_NOTE,
      now: input.now,
      aliases: input.aliases,
    });
  }
  const traced = await traceEpisodes({
    mode: "live",
    groupId: input.groupId,
    uuids: [episodeUuid],
    sample: input.sample,
    callTool: input.callTool,
    now: input.now,
  });
  return presentEpisodeTrace({
    episodeUuid,
    episodes: traced.episodes,
    facts: traced.facts,
    nodes: traced.nodes,
    rangeNote: traced.rangeNote,
    provenanceNote: traced.provenanceNote,
    now: input.now,
    aliases: input.aliases,
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function episodesFrom(value: unknown): MemoryEpisode[] {
  const episodes = asRecord(value).episodes;
  if (!Array.isArray(episodes)) return [];
  return episodes.map(asEpisode).filter((episode): episode is MemoryEpisode => episode !== null);
}

function asEpisode(value: unknown): MemoryEpisode | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string" || !record.uuid) return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : "",
    content: typeof record.content === "string" ? record.content : "",
    created_at: typeof record.created_at === "string" && record.created_at ? record.created_at : null,
    source: typeof record.source === "string" ? record.source : "",
    source_description: typeof record.source_description === "string" ? record.source_description : "",
    group_id: typeof record.group_id === "string" ? record.group_id : "",
  };
}
