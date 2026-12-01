import {
  assembleSubgraph,
  buildEpisodeQuery,
  buildFactQuery,
  buildNodeQuery,
  chunkUuids,
  EPISODE_RANGE_NOTE,
  EPISODE_READ_LIMIT,
  redact,
  SUBGRAPH_EPISODE_LIMIT,
  temporalPhase,
  type GraphFocus,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryNode,
  type SampleMemory,
  type Subgraph,
  type TemporalPhase,
} from "@graphiti-ui/domain";

export interface GraphFocusResult {
  kind: GraphFocus["kind"];
  uuid: string;
  groupId: string;
  found: boolean;
  hiddenByDefault: boolean;
  episode: MemoryEpisode | null;
  rangeNote: string | null;
}

export interface EpisodeTrace {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
  facts: Array<MemoryFact & { temporal: TemporalPhase }>;
  nodes: MemoryNode[];
  provenanceNote: string;
}

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export async function loadSubgraph(input: {
  mode: "live" | "sample";
  query: string;
  groupId: string;
  centerNodeUuid: string;
  limit: number;
  focus?: GraphFocus | null;
  sample: SampleMemory;
  callTool: ToolCaller;
  now: Date;
}): Promise<{ subgraph: Subgraph; notice: string; focus: GraphFocusResult | null }> {
  const query = input.query.trim();
  const center = input.centerNodeUuid.trim();
  const focus = input.focus ?? null;
  let episodes =
    input.mode === "sample"
      ? input.sample.episodesFor(input.groupId, SUBGRAPH_EPISODE_LIMIT)
      : episodesFrom(
          await input.callTool("get_episodes", buildEpisodeQuery({ groupId: input.groupId, limit: SUBGRAPH_EPISODE_LIMIT })),
        );
  let provenance: { nodes: MemoryNode[]; edges: MemoryFact[] } = { nodes: [], edges: [] };
  let provenanceNote = "";
  const recentIds = episodes.map((episode) => episode.uuid).slice(0, SUBGRAPH_EPISODE_LIMIT);
  const recentProvenance = await loadProvenance(input, recentIds);
  provenance = recentProvenance.provenance;
  provenanceNote = recentProvenance.note;

  let episodeEntitiesFound = false;
  if (focus?.kind === "episode" && !recentIds.includes(focus.uuid)) {
    const extra = await loadProvenance(input, [focus.uuid]);
    provenance = {
      nodes: [...provenance.nodes, ...extra.provenance.nodes],
      edges: [...provenance.edges, ...extra.provenance.edges],
    };
    episodeEntitiesFound = extra.provenance.nodes.length + extra.provenance.edges.length > 0;
    if (extra.note) provenanceNote = `${provenanceNote}${extra.note}`;
    const known = await readEpisode(input, focus.uuid, episodes);
    if (known && !episodes.some((episode) => episode.uuid === known.uuid)) episodes = [...episodes, known];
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

  if (focus?.kind === "fact" && !facts.some((fact) => fact.uuid === focus.uuid)) {
    const edge = await readFact(input, focus.uuid);
    if (edge) {
      facts.push(edge);
      for (const endpoint of [edge.source_node_uuid, edge.target_node_uuid]) {
        if (nodes.some((node) => node.uuid === endpoint)) continue;
        const known = input.mode === "sample" ? input.sample.nodeByUuid(endpoint, edge.group_id || input.groupId) : null;
        if (known) nodes.push(known);
      }
    }
  }
  if (focus?.kind === "node" && !nodes.some((node) => node.uuid === focus.uuid) && !provenance.nodes.some((node) => node.uuid === focus.uuid)) {
    const known = await readNode(input, focus.uuid, query);
    if (known) nodes.push(known);
  }

  const subgraph = assembleSubgraph({
    nodes,
    facts,
    provenanceNodes: provenance.nodes,
    provenanceEdges: provenance.edges,
    episodes,
    now: input.now,
  });
  const scope = query ? "这是搜索结果和最近片段拼出来的子图" : "这是最近片段带出来的邻域";
  const focused = focus ? describeFocus(focus, input.groupId, subgraph, episodeEntitiesFound) : null;
  const focusNote =
    focus?.kind === "episode"
      ? focused?.episode
        ? "已按片段 UUID 补上关联的节点和边。"
        : focused?.found
          ? "已按片段 UUID 补上关联的节点和边。正文不在当前 MCP 可读范围内，UUID 已保留。"
          : ""
      : focus?.kind === "fact" && focused?.hiddenByDefault
        ? "目标边已包含在结果里。它目前失效，默认筛选会把它藏起来，调用方仍可按 UUID 定位。"
        : "";
  const notice = `${scope}，不是整张 Relate 图。没有只读 Cypher，也不能为了画全图再开一个数据库进程。${
    subgraph.truncated ? "结果已截断。" : ""
  }${provenanceNote}${focusNote}`;
  return { subgraph, notice, focus: focused };
}

export async function traceEpisodes(input: {
  mode: "live" | "sample";
  groupId: string;
  uuids: string[];
  sample: SampleMemory;
  callTool: ToolCaller;
  now: Date;
}): Promise<EpisodeTrace> {
  const readable =
    input.mode === "sample"
      ? input.sample.episodesFor(input.groupId, EPISODE_READ_LIMIT)
      : episodesFrom(
          await input.callTool("get_episodes", buildEpisodeQuery({ groupId: input.groupId, limit: EPISODE_READ_LIMIT })),
        );
  const byId = new Map(readable.map((episode) => [episode.uuid, episode]));
  const episodes: MemoryEpisode[] = [];
  const missing: string[] = [];
  for (const uuid of input.uuids) {
    const found = byId.get(uuid);
    if (found) episodes.push(found);
    else missing.push(uuid);
  }
  const loaded = await loadProvenance(
    { mode: input.mode, groupId: input.groupId, sample: input.sample, callTool: input.callTool },
    input.uuids,
  );
  return {
    episodes,
    missing,
    rangeNote: EPISODE_RANGE_NOTE,
    facts: loaded.provenance.edges.map((fact) => ({
      ...fact,
      temporal: temporalPhase(fact.valid_at, fact.invalid_at, input.now),
    })),
    nodes: loaded.provenance.nodes,
    provenanceNote: loaded.note.trim(),
  };
}

async function loadProvenance(
  input: { mode: "live" | "sample"; groupId: string; sample: SampleMemory; callTool: ToolCaller },
  episodeUuids: string[],
): Promise<{ provenance: { nodes: MemoryNode[]; edges: MemoryFact[] }; note: string }> {
  const ids = episodeUuids.filter((uuid) => uuid.trim()).slice(0, 40);
  if (ids.length === 0) return { provenance: { nodes: [], edges: [] }, note: "" };
  if (input.mode === "sample") return { provenance: input.sample.provenance(ids), note: "" };
  const nodes: MemoryNode[] = [];
  const edges: MemoryFact[] = [];
  const notes: string[] = [];
  for (const chunk of chunkUuids(ids, SUBGRAPH_EPISODE_LIMIT)) {
    try {
      const part = provenanceFrom(
        await input.callTool("get_episode_entities", { episode_uuids: chunk, group_id: input.groupId }, 30_000),
      );
      nodes.push(...part.nodes);
      edges.push(...part.edges);
    } catch (error) {
      const detail = redact(error instanceof Error ? error.message : "失败");
      notes.push(`片段溯源没有取到（${detail}），端点名称可能是占位。`);
    }
  }
  return { provenance: { nodes, edges }, note: notes[0] ?? "" };
}

async function readEpisode(
  input: { mode: "live" | "sample"; groupId: string; sample: SampleMemory; callTool: ToolCaller },
  uuid: string,
  already: MemoryEpisode[],
): Promise<MemoryEpisode | null> {
  const known = already.find((episode) => episode.uuid === uuid);
  if (known) return known;
  if (input.mode === "sample") return input.sample.episodeByUuid(uuid, input.groupId);
  try {
    const wider = episodesFrom(
      await input.callTool("get_episodes", buildEpisodeQuery({ groupId: input.groupId, limit: EPISODE_READ_LIMIT })),
    );
    return wider.find((episode) => episode.uuid === uuid) ?? null;
  } catch {
    return null;
  }
}

async function readFact(
  input: { mode: "live" | "sample"; groupId: string; sample: SampleMemory; callTool: ToolCaller },
  uuid: string,
): Promise<MemoryFact | null> {
  if (input.mode === "sample") return input.sample.factByUuid(uuid, input.groupId);
  try {
    const edge = edgeFrom(await input.callTool("get_entity_edge", { uuid, group_id: input.groupId }));
    if (!edge) return null;
    if (edge.group_id && edge.group_id !== input.groupId) return null;
    if (!edge.group_id) edge.group_id = input.groupId;
    return edge;
  } catch {
    return null;
  }
}

/**
 * 按 UUID 取事实，供只读连接器使用。
 * 图谱侧栏在 group_id 为空时会补上请求分组；这里不补。对不上或没有 group_id 都当成不属于这一组。
 * 超时继续抛出，避免和「这个分组里没有这条事实」混在一起。
 */
export async function loadFactByUuid(
  input: { mode: "live" | "sample"; groupId: string; sample: SampleMemory; callTool: ToolCaller },
  uuid: string,
): Promise<MemoryFact | null> {
  if (input.mode === "sample") return input.sample.factByUuid(uuid, input.groupId);
  try {
    const edge = edgeFrom(await input.callTool("get_entity_edge", { uuid, group_id: input.groupId }));
    if (!edge || edge.group_id !== input.groupId) return null;
    return edge;
  } catch (error) {
    if (isUpstreamTimeout(error)) throw error;
    return null;
  }
}

function isUpstreamTimeout(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  return name === "TimeoutError" || /timeout|超时/i.test(message);
}

async function readNode(
  input: { mode: "live" | "sample"; groupId: string; sample: SampleMemory; callTool: ToolCaller },
  uuid: string,
  query: string,
): Promise<MemoryNode | null> {
  if (input.mode === "sample") return input.sample.nodeByUuid(uuid, input.groupId);
  if (!query.trim()) return null;
  try {
    const found = nodesFrom(
      await input.callTool(
        "search_nodes",
        buildNodeQuery({ query, groupId: input.groupId, limit: 50, centerNodeUuid: uuid }),
      ),
    );
    return found.find((node) => node.uuid === uuid) ?? null;
  } catch {
    return null;
  }
}

function describeFocus(
  focus: GraphFocus,
  groupId: string,
  subgraph: Subgraph,
  episodeEntitiesFound: boolean,
): GraphFocusResult {
  if (focus.kind === "episode") {
    const episode = subgraph.episodes.find((item) => item.uuid === focus.uuid) ?? null;
    const linked = subgraph.links.some((link) => link.episodes.includes(focus.uuid));
    return {
      kind: focus.kind,
      uuid: focus.uuid,
      groupId,
      found: Boolean(episode) || linked || episodeEntitiesFound,
      hiddenByDefault: false,
      episode,
      rangeNote: episode ? null : EPISODE_RANGE_NOTE,
    };
  }
  if (focus.kind === "node") {
    return {
      kind: focus.kind,
      uuid: focus.uuid,
      groupId,
      found: subgraph.nodes.some((node) => node.id === focus.uuid),
      hiddenByDefault: false,
      episode: null,
      rangeNote: null,
    };
  }
  const link = subgraph.links.find((item) => item.id === focus.uuid);
  return {
    kind: focus.kind,
    uuid: focus.uuid,
    groupId,
    found: Boolean(link),
    hiddenByDefault: Boolean(link && link.state !== "active"),
    episode: null,
    rangeNote: null,
  };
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

function edgeFrom(value: unknown): MemoryFact | null {
  const record = asRecord(value);
  return asFact(record) ?? asFact(record.edge) ?? asFact(record.fact);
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
