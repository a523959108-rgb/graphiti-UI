export const SUBGRAPH_EPISODE_LIMIT = 8;
export const EPISODE_READ_LIMIT = 30;
export const EPISODE_TRACE_LIMIT = 40;

export const EPISODE_RANGE_NOTE =
  "当前 MCP 的 get_episodes 只能读取该分组最近的片段，单次最多 30 条。子图装配默认取其中最近 8 条。更早的片段没有按 UUID 取正文的工具，这里只保留 UUID。关联的节点和边仍可按该 UUID 调用 get_episode_entities。";

export type GraphFocusKind = "fact" | "node" | "episode";

export interface GraphFocus {
  kind: GraphFocusKind;
  uuid: string;
}

export function parseGraphFocus(value: unknown): GraphFocus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  const uuid = typeof record.uuid === "string" ? record.uuid.trim() : "";
  if ((kind !== "fact" && kind !== "node" && kind !== "episode") || !uuid) return null;
  return { kind, uuid };
}

export function normalizeEpisodeUuids(value: unknown, limit = EPISODE_TRACE_LIMIT): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const uuid = item.trim();
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    out.push(uuid);
    if (out.length >= limit) break;
  }
  return out;
}

export function chunkUuids(uuids: string[], size = SUBGRAPH_EPISODE_LIMIT): string[][] {
  const out: string[][] = [];
  for (let index = 0; index < uuids.length; index += size) out.push(uuids.slice(index, index + size));
  return out;
}
