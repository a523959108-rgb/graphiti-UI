import {
  assembleSubgraph,
  buildEpisodeQuery,
  buildFactQuery,
  buildNodeQuery,
  redact,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryNode,
  type SampleMemory,
  type Subgraph,
} from "@graphiti-ui/domain";

export async function loadSubgraph(input: {
  mode: "live" | "sample";
  query: string;
  groupId: string;
  centerNodeUuid: string;
  limit: number;
  sample: SampleMemory;
  callTool: (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
  now: Date;
}): Promise<{ subgraph: Subgraph; notice: string }> {
  const query = input.query.trim();
  const center = input.centerNodeUuid.trim();
  const episodes =
    input.mode === "sample"
      ? input.sample.episodesFor(input.groupId, 8)
      : episodesFrom(await input.callTool("get_episodes", buildEpisodeQuery({ groupId: input.groupId, limit: 8 })));
  let provenance: { nodes: MemoryNode[]; edges: MemoryFact[] } = { nodes: [], edges: [] };
  let provenanceNote = "";
  if (input.mode === "sample") {
    provenance = input.sample.provenance(episodes.map((episode) => episode.uuid));
  } else if (episodes.length > 0) {
    try {
      provenance = provenanceFrom(
        await input.callTool(
          "get_episode_entities",
          { episode_uuids: episodes.map((episode) => episode.uuid).slice(0, 8), group_id: input.groupId },
          30_000,
        ),
      );
    } catch (error) {
      const detail = redact(error instanceof Error ? error.message : "失败");
      provenanceNote = `片段溯源没有取到（${detail}），端点名称可能是占位。`;
    }
  }
  const nodes = query
    ? input.mode === "sample"
      ? input.sample.searchNodes(query, input.groupId, input.limit)
      : nodesFrom(
          await input.callTool(
            "search_nodes",
            buildNodeQuery({
              query,
              groupId: input.groupId,
              limit: input.limit,
              ...(center ? { centerNodeUuid: center } : {}),
            }),
          ),
        )
    : [];
  const facts = query
    ? input.mode === "sample"
      ? input.sample.searchFacts(query, input.groupId, Math.min(input.limit + 10, 80))
      : factsFrom(
          await input.callTool(
            "search_memory_facts",
            buildFactQuery({
              query,
              groupId: input.groupId,
              limit: Math.min(input.limit + 10, 80),
              ...(center ? { centerNodeUuid: center } : {}),
            }),
          ),
        )
    : [];
  const subgraph = assembleSubgraph({
    nodes,
    facts,
    provenanceNodes: provenance.nodes,
    provenanceEdges: provenance.edges,
    episodes,
    now: input.now,
  });
  const scope = query ? "这是搜索结果和最近片段拼出来的子图" : "这是最近片段带出来的邻域";
  const notice = `${scope}，不是整张 Relate 图。没有只读 Cypher，也不能为了画全图再开一个数据库进程。${
    subgraph.truncated ? "结果已截断。" : ""
  }${provenanceNote}`;
  return { subgraph, notice };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function nodesFrom(value: unknown): MemoryNode[] {
  const nodes = asRecord(value).nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.map(asNode).filter((node): node is MemoryNode => node !== null);
}

function factsFrom(value: unknown): MemoryFact[] {
  const facts = asRecord(value).facts;
  if (!Array.isArray(facts)) return [];
  return facts.map(asFact).filter((fact): fact is MemoryFact => fact !== null);
}

function episodesFrom(value: unknown): MemoryEpisode[] {
  const episodes = asRecord(value).episodes;
  if (!Array.isArray(episodes)) return [];
  return episodes.map(asEpisode).filter((episode): episode is MemoryEpisode => episode !== null);
}

function provenanceFrom(value: unknown): { nodes: MemoryNode[]; edges: MemoryFact[] } {
  const record = asRecord(value);
  const nodes = Array.isArray(record.nodes) ? record.nodes.map(asNode).filter((node): node is MemoryNode => node !== null) : [];
  const edges = Array.isArray(record.edges) ? record.edges.map(asFact).filter((fact): fact is MemoryFact => fact !== null) : [];
  return { nodes, edges };
}

function asNode(value: unknown): MemoryNode | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string") return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : record.uuid.slice(0, 8),
    labels: Array.isArray(record.labels) ? record.labels.filter((label): label is string => typeof label === "string") : [],
    created_at: stringOrNull(record.created_at),
    summary: typeof record.summary === "string" ? record.summary : null,
    group_id: typeof record.group_id === "string" ? record.group_id : "",
    attributes: asRecord(record.attributes),
  };
}

function asFact(value: unknown): MemoryFact | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string") return null;
  if (typeof record.source_node_uuid !== "string" || typeof record.target_node_uuid !== "string") return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : "",
    fact: typeof record.fact === "string" ? record.fact : "",
    source_node_uuid: record.source_node_uuid,
    target_node_uuid: record.target_node_uuid,
    group_id: typeof record.group_id === "string" ? record.group_id : "",
    created_at: stringOrNull(record.created_at),
    valid_at: stringOrNull(record.valid_at),
    invalid_at: stringOrNull(record.invalid_at),
    expired_at: stringOrNull(record.expired_at),
    episodes: Array.isArray(record.episodes) ? record.episodes.filter((item): item is string => typeof item === "string") : [],
    attributes: asRecord(record.attributes),
  };
}

function asEpisode(value: unknown): MemoryEpisode | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string") return null;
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
