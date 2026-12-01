import {
  buildEpisodeQuery,
  checkCitations,
  isCitationLookupTimeout,
  type CitationCheckReport,
  type CitationKnownSource,
  type CitationObservation,
  type MemoryEpisode,
  type MemoryFact,
  type SampleMemory,
  type TaskCitationSnapshot,
} from "@graphiti-ui/domain";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/**
 * 按草稿里的分组和事实 UUID 读当前边。
 * 不调用 search_memory_facts。来源正文读不到时，事实结论仍然保留。
 */
export async function loadCitationReport(input: {
  mode: "live" | "sample";
  sample: SampleMemory;
  callTool: ToolCaller;
  snapshots: TaskCitationSnapshot[];
  now: Date;
}): Promise<CitationCheckReport> {
  const groups = [...new Set(input.snapshots.map((snapshot) => snapshot.groupId))];
  const sources: CitationKnownSource[] = [];
  for (const groupId of groups) sources.push(...(await loadSources(input, groupId)));
  const observations: CitationObservation[] = [];
  for (const snapshot of input.snapshots) observations.push(await observe(input, snapshot));
  return checkCitations({
    snapshots: input.snapshots,
    observations,
    sources,
    now: input.now,
  });
}

async function observe(
  input: {
    mode: "live" | "sample";
    sample: SampleMemory;
    callTool: ToolCaller;
  },
  snapshot: TaskCitationSnapshot,
): Promise<CitationObservation> {
  try {
    const fact =
      input.mode === "sample"
        ? input.sample.readCitationFact(snapshot.factUuid, snapshot.groupId)
        : factFrom(await input.callTool("get_entity_edge", { uuid: snapshot.factUuid, group_id: snapshot.groupId }));
    if (!fact) return { failure: "not_found", fact: null };
    if (!fact.group_id) fact.group_id = snapshot.groupId;
    if (fact.uuid !== snapshot.factUuid) return { failure: "not_found", fact: null };
    if (fact.group_id !== snapshot.groupId) return { failure: "group_mismatch", fact: null };
    return {
      failure: null,
      fact: {
        uuid: fact.uuid,
        groupId: fact.group_id,
        name: fact.name,
        fact: fact.fact,
        validAt: fact.valid_at,
        invalidAt: fact.invalid_at,
        expiredAt: fact.expired_at,
        episodeUuids: fact.episodes,
      },
    };
  } catch (error) {
    if (isCitationLookupTimeout(error)) return { failure: "timeout", fact: null };
    return { failure: "unavailable", fact: null };
  }
}

async function loadSources(
  input: {
    mode: "live" | "sample";
    sample: SampleMemory;
    callTool: ToolCaller;
  },
  groupId: string,
): Promise<CitationKnownSource[]> {
  try {
    const episodes =
      input.mode === "sample"
        ? input.sample.episodes.filter((episode) => episode.group_id === groupId)
        : episodesFrom(await input.callTool("get_episodes", buildEpisodeQuery({ groupId, limit: 30 })));
    return episodes.map((episode) => ({
      groupId,
      uuid: episode.uuid,
      content: episode.content,
      name: episode.name,
      sourceDescription: episode.source_description,
      createdAt: episode.created_at,
    }));
  } catch {
    return [];
  }
}

function factFrom(value: unknown): MemoryFact | null {
  const record = asRecord(value);
  return asFact(record) ?? asFact(record.edge) ?? asFact(record.fact);
}

function episodesFrom(value: unknown): MemoryEpisode[] {
  const episodes = asRecord(value).episodes;
  if (!Array.isArray(episodes)) return [];
  return episodes.map(asEpisode).filter((episode): episode is MemoryEpisode => episode !== null);
}

function asFact(value: unknown): MemoryFact | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string" || !record.uuid) return null;
  if (typeof record.fact !== "string") return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : "",
    fact: record.fact,
    source_node_uuid: typeof record.source_node_uuid === "string" ? record.source_node_uuid : "",
    target_node_uuid: typeof record.target_node_uuid === "string" ? record.target_node_uuid : "",
    group_id: typeof record.group_id === "string" ? record.group_id : "",
    created_at: stringOrNull(record.created_at),
    valid_at: stringOrNull(record.valid_at),
    invalid_at: stringOrNull(record.invalid_at),
    expired_at: stringOrNull(record.expired_at),
    episodes: Array.isArray(record.episodes)
      ? record.episodes.filter((item): item is string => typeof item === "string")
      : [],
    attributes: asRecord(record.attributes),
  };
}

function asEpisode(value: unknown): MemoryEpisode | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string" || !record.uuid) return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : "",
    content: typeof record.content === "string" ? record.content : "",
    created_at: stringOrNull(record.created_at),
    source: typeof record.source === "string" ? record.source : "",
    source_description: typeof record.source_description === "string" ? record.source_description : "",
    group_id: typeof record.group_id === "string" ? record.group_id : "",
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
