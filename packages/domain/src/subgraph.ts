import { isFactActive, temporalPhase, type TemporalPhase } from "./temporal.js";
import { redact, stripSensitive } from "./redact.js";
import type { MemoryEpisode, MemoryFact, MemoryNode } from "./types.js";

export type EdgeVisualState = "active" | "superseded" | "retracted";

/** 线型不变。superseded 只是「可能被取代」的提示，不是数据库里的取代标记。 */
export const EDGE_STATE_LABEL: Record<EdgeVisualState, string> = {
  active: "仍有效",
  superseded: "可能被取代",
  retracted: "已撤回",
};

export interface GraphNode {
  id: string;
  name: string;
  labels: string[];
  summary: string | null;
  createdAt: string | null;
  groupId: string;
  placeholder: boolean;
  attributes: Record<string, unknown>;
}

export interface GraphLink {
  id: string;
  source: string;
  target: string;
  name: string;
  fact: string;
  state: EdgeVisualState;
  validAt: string | null;
  invalidAt: string | null;
  expiredAt: string | null;
  createdAt: string | null;
  episodes: string[];
  groupId: string;
  temporal: TemporalPhase;
}

export interface Subgraph {
  nodes: GraphNode[];
  links: GraphLink[];
  episodes: MemoryEpisode[];
  truncated: boolean;
}

const DEFAULT_LIMITS = { maxNodes: 80, maxEdges: 120 };

export function classifyEdge(edge: MemoryFact, siblings: MemoryFact[], now: Date): EdgeVisualState {
  if (isFactActive(edge.invalid_at, now)) return "active";
  const invalidAt = Date.parse(edge.invalid_at ?? "");
  const replaced = siblings.some((other) => {
    if (other.uuid === edge.uuid) return false;
    if (!edge.name || other.name !== edge.name) return false;
    if (other.group_id !== edge.group_id) return false;
    if (other.source_node_uuid !== edge.source_node_uuid || other.target_node_uuid !== edge.target_node_uuid) {
      return false;
    }
    const stamp = Date.parse(other.valid_at ?? other.created_at ?? "");
    if (Number.isNaN(stamp) || Number.isNaN(invalidAt)) return false;
    return stamp >= invalidAt;
  });
  return replaced ? "superseded" : "retracted";
}

function asAttributes(value: unknown): Record<string, unknown> {
  const stripped = stripSensitive(value);
  if (!stripped || typeof stripped !== "object" || Array.isArray(stripped)) return {};
  return stripped as Record<string, unknown>;
}

function toNode(node: MemoryNode, placeholder: boolean): GraphNode {
  return {
    id: node.uuid,
    name: redact(node.name),
    labels: placeholder ? ["Unresolved"] : node.labels.length > 0 ? node.labels : ["Entity"],
    summary: node.summary ? redact(node.summary) : null,
    createdAt: node.created_at,
    groupId: node.group_id,
    placeholder,
    attributes: asAttributes(node.attributes),
  };
}

function dedupeNodes(groups: MemoryNode[][]): MemoryNode[] {
  const seen = new Set<string>();
  const out: MemoryNode[] = [];
  for (const group of groups) {
    for (const node of group) {
      if (!node.uuid || seen.has(node.uuid)) continue;
      seen.add(node.uuid);
      out.push(node);
    }
  }
  return out;
}

function dedupeFacts(groups: MemoryFact[][]): MemoryFact[] {
  const seen = new Set<string>();
  const out: MemoryFact[] = [];
  for (const group of groups) {
    for (const fact of group) {
      if (!fact.uuid || seen.has(fact.uuid)) continue;
      seen.add(fact.uuid);
      out.push(fact);
    }
  }
  return out;
}

export function assembleSubgraph(input: {
  nodes?: MemoryNode[];
  facts?: MemoryFact[];
  provenanceNodes?: MemoryNode[];
  provenanceEdges?: MemoryFact[];
  episodes?: MemoryEpisode[];
  now?: Date;
  limits?: { maxNodes?: number; maxEdges?: number };
}): Subgraph {
  const now = input.now ?? new Date();
  const maxNodes = input.limits?.maxNodes ?? DEFAULT_LIMITS.maxNodes;
  const maxEdges = input.limits?.maxEdges ?? DEFAULT_LIMITS.maxEdges;
  const searchNodes = input.nodes ?? [];
  const searchFacts = input.facts ?? [];
  const nodes = dedupeNodes([searchNodes, input.provenanceNodes ?? []]);
  const facts = dedupeFacts([searchFacts, input.provenanceEdges ?? []]);
  let truncated = facts.length > maxEdges || nodes.length > maxNodes;
  const keptFacts = facts.slice(0, maxEdges);
  const searchNodeIds = new Set(searchNodes.map((node) => node.uuid));
  const ranked = [...nodes].sort((left, right) => {
    const leftRank = searchNodeIds.has(left.uuid) ? 0 : 1;
    const rightRank = searchNodeIds.has(right.uuid) ? 0 : 1;
    return leftRank - rightRank;
  });

  const needed = new Set<string>();
  for (const fact of keptFacts) {
    needed.add(fact.source_node_uuid);
    needed.add(fact.target_node_uuid);
  }
  const keptNamed: MemoryNode[] = [];
  const namedIds = new Set<string>();
  for (const node of ranked) {
    if (keptNamed.length >= maxNodes) {
      truncated = true;
      break;
    }
    if (searchNodeIds.has(node.uuid) || needed.has(node.uuid)) {
      keptNamed.push(node);
      namedIds.add(node.uuid);
    }
  }

  const byId = new Map(nodes.map((node) => [node.uuid, node]));
  const graphNodes: GraphNode[] = keptNamed.map((node) => toNode(node, false));
  const links: GraphLink[] = [];
  const placedFacts: MemoryFact[] = [];

  for (const fact of keptFacts) {
    const endpoints = [fact.source_node_uuid, fact.target_node_uuid];
    let dropped = false;
    for (const endpoint of endpoints) {
      if (namedIds.has(endpoint)) continue;
      if (graphNodes.length >= maxNodes) {
        dropped = true;
        truncated = true;
        break;
      }
      const known = byId.get(endpoint);
      graphNodes.push(
        known
          ? toNode(known, false)
          : {
              id: endpoint,
              name: endpoint.slice(0, 8),
              labels: ["Unresolved"],
              summary: "这次结果里没有该节点的名称。",
              createdAt: null,
              groupId: fact.group_id,
              placeholder: true,
              attributes: {},
            },
      );
      namedIds.add(endpoint);
    }
    if (dropped) continue;
    placedFacts.push(fact);
    links.push({
      id: fact.uuid,
      source: fact.source_node_uuid,
      target: fact.target_node_uuid,
      name: redact(fact.name),
      fact: redact(fact.fact),
      state: "active",
      validAt: fact.valid_at,
      invalidAt: fact.invalid_at,
      expiredAt: fact.expired_at,
      createdAt: fact.created_at,
      episodes: fact.episodes,
      groupId: fact.group_id,
      temporal: temporalPhase(fact.valid_at, fact.invalid_at, now),
    });
  }

  // 替代提示只看这次真正画出来的边。被截掉的边不能把留下的边标成「可能被取代」。
  for (let index = 0; index < links.length; index += 1) {
    const fact = placedFacts[index];
    const link = links[index];
    if (!fact || !link) continue;
    link.state = classifyEdge(fact, placedFacts, now);
  }

  return {
    nodes: graphNodes,
    links,
    episodes: (input.episodes ?? []).map((episode) => ({
      ...episode,
      name: redact(episode.name),
      content: redact(episode.content),
      source_description: redact(episode.source_description),
    })),
    truncated,
  };
}

export function mergeSubgraphs(current: Subgraph, incoming: Subgraph, now = new Date()): Subgraph {
  const nodes: MemoryNode[] = [...current.nodes, ...incoming.nodes]
    .filter((node) => !node.placeholder)
    .map(graphNodeToMemory);
  const facts: MemoryFact[] = [...current.links, ...incoming.links].map(graphLinkToMemory);
  const episodes = dedupeEpisodes([current.episodes, incoming.episodes]);
  return assembleSubgraph({ nodes, facts, episodes, now });
}

function graphNodeToMemory(node: GraphNode): MemoryNode {
  return {
    uuid: node.id,
    name: node.name,
    labels: node.labels,
    created_at: node.createdAt,
    summary: node.summary,
    group_id: node.groupId,
    attributes: node.attributes,
  };
}

function graphLinkToMemory(link: GraphLink): MemoryFact {
  return {
    uuid: link.id,
    name: link.name,
    fact: link.fact,
    source_node_uuid: link.source,
    target_node_uuid: link.target,
    group_id: link.groupId,
    created_at: link.createdAt,
    valid_at: link.validAt,
    invalid_at: link.invalidAt,
    expired_at: link.expiredAt,
    episodes: link.episodes,
    attributes: {},
  };
}

function dedupeEpisodes(groups: MemoryEpisode[][]): MemoryEpisode[] {
  const seen = new Set<string>();
  const out: MemoryEpisode[] = [];
  for (const group of groups) {
    for (const episode of group) {
      if (seen.has(episode.uuid)) continue;
      seen.add(episode.uuid);
      out.push(episode);
    }
  }
  return out;
}
