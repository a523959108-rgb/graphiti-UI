import { asOfCutoff, filterFactsAsOf, filterSubgraphAsOf, normalizePhases } from "./asOf.js";
import { buildEpisodeQuery, buildFactQuery, buildNodeQuery, normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { redact } from "./redact.js";
import type { Subgraph } from "./subgraph.js";
import type { TemporalPhase } from "./temporal.js";
import type { MemoryFact } from "./types.js";

export const SAVED_QUERY_STORAGE_KEY = "graphiti-ui.saved-queries.v1";
export const SAVED_QUERY_LIMIT = 40;

export type SavedQueryTarget = "facts" | "nodes" | "episodes" | "graph";

export interface SavedQueryFilters {
  asOfDate: string | null;
  phases: TemporalPhase[];
  showInactive: boolean;
  disabledLabels: string[];
}

export const DEFAULT_SAVED_FILTERS: SavedQueryFilters = {
  asOfDate: null,
  phases: ["pending", "current", "expired"],
  showInactive: false,
  disabledLabels: [],
};

export interface SavedQuery {
  id: string;
  name: string;
  savedAt: string;
  target: SavedQueryTarget;
  query: string;
  groupId: string;
  limit: number;
  centerNodeUuid: string | null;
  filters: SavedQueryFilters;
}

export interface SavedQueryDraft {
  id?: string;
  name?: string;
  savedAt?: string;
  target: SavedQueryTarget;
  query: string;
  groupId: string;
  limit: number;
  centerNodeUuid?: string | null;
  filters?: Partial<SavedQueryFilters>;
  now?: Date;
}

export interface SavedQueryRequest {
  query: string;
  groupId: string;
  limit: number;
  centerNodeUuid: string;
}

export interface SavedQueryReplay {
  saved: SavedQuery;
  request: SavedQueryRequest;
  /** 重新调用 MCP 时的参数。不含截至日期。图谱目标由页面自己打 /api/graph。 */
  toolArgs: Record<string, unknown> | null;
  filters: SavedQueryFilters;
}

export interface SavedQueryStore {
  read(): string | null;
  write(serialized: string): void;
}

const TARGETS: SavedQueryTarget[] = ["facts", "nodes", "episodes", "graph"];

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function clampLimit(target: SavedQueryTarget, limit: number): number {
  const max = target === "nodes" ? 50 : target === "episodes" ? 30 : 80;
  if (!Number.isFinite(limit)) return 1;
  return Math.min(max, Math.max(1, Math.round(limit)));
}

function cleanLabelList(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new SettingsError("关掉的类型必须是数组");
  if (value.length > 24) throw new SettingsError("关掉的类型过多");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new SettingsError("类型名称必须是字符串");
    const label = item.trim();
    if (!label || label.length > 40) throw new SettingsError("类型名称不合法");
    assertClean(label, "类型名称");
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}

function cleanFilters(value: Partial<SavedQueryFilters> | undefined): SavedQueryFilters {
  const asOfDate = value?.asOfDate ?? null;
  if (asOfDate != null) {
    if (typeof asOfDate !== "string") throw new SettingsError("截至日期要用 YYYY-MM-DD");
    asOfCutoff(asOfDate);
  }
  const phases = normalizePhases(value?.phases ?? DEFAULT_SAVED_FILTERS.phases);
  if (typeof value?.showInactive !== "boolean" && value?.showInactive != null) {
    throw new SettingsError("显示已失效边必须是布尔值");
  }
  return {
    asOfDate: asOfDate?.trim() || null,
    phases,
    showInactive: value?.showInactive ?? false,
    disabledLabels: cleanLabelList(value?.disabledLabels),
  };
}

function defaultName(target: SavedQueryTarget, query: string): string {
  const trimmed = query.trim();
  if (trimmed) return trimmed.slice(0, 40);
  if (target === "episodes") return "近期片段";
  if (target === "graph") return "当前子图";
  return "未命名查询";
}

export function createSavedQuery(draft: SavedQueryDraft): SavedQuery {
  const target = draft.target;
  if (!TARGETS.includes(target)) throw new SettingsError("收藏目标无法识别");
  const query = draft.query.trim();
  if ((target === "facts" || target === "nodes") && !query) throw new SettingsError("查询词不能是空的");
  if (query.length > 500) throw new SettingsError("查询词过长");
  assertClean(query, "查询词");
  const groupId = normalizeGroupId(draft.groupId);
  assertClean(groupId, "分组");
  const center = draft.centerNodeUuid?.trim() ?? "";
  if (center.length > 80) throw new SettingsError("中心节点 UUID 过长");
  assertClean(center, "中心节点");
  const name = (draft.name?.trim() || defaultName(target, query)).slice(0, 80);
  if (!name) throw new SettingsError("收藏名称不能是空的");
  assertClean(name, "收藏名称");
  const now = draft.now ?? new Date();
  const savedAt = draft.savedAt ?? now.toISOString();
  if (Number.isNaN(Date.parse(savedAt))) throw new SettingsError("收藏时间无法解析");
  const id = draft.id?.trim() || crypto.randomUUID();
  if (id.length > 80) throw new SettingsError("收藏编号过长");
  assertClean(id, "收藏编号");
  return {
    id,
    name,
    savedAt,
    target,
    query,
    groupId,
    limit: clampLimit(target, draft.limit),
    centerNodeUuid: center || null,
    filters: cleanFilters(draft.filters),
  };
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SettingsError(`${field} 必须是对象`);
  return value as Record<string, unknown>;
}

export function parseSavedQueries(input: unknown): SavedQuery[] {
  const body = asRecord(input, "收藏");
  if (body.version !== 1) throw new SettingsError("收藏记录版本无法识别");
  if (!Array.isArray(body.queries)) throw new SettingsError("收藏记录必须是数组");
  if (body.queries.length > SAVED_QUERY_LIMIT) throw new SettingsError("收藏过多");
  return body.queries.map((item) => {
    const record = asRecord(item, "收藏");
    const filters = asRecord(record.filters ?? {}, "筛选条件");
    return createSavedQuery({
      id: typeof record.id === "string" ? record.id : undefined,
      name: typeof record.name === "string" ? record.name : undefined,
      savedAt: typeof record.savedAt === "string" ? record.savedAt : undefined,
      target: record.target as SavedQueryTarget,
      query: typeof record.query === "string" ? record.query : "",
      groupId: typeof record.groupId === "string" ? record.groupId : "",
      limit: typeof record.limit === "number" ? record.limit : 10,
      centerNodeUuid: typeof record.centerNodeUuid === "string" ? record.centerNodeUuid : null,
      filters: {
        asOfDate: typeof filters.asOfDate === "string" || filters.asOfDate === null ? (filters.asOfDate as string | null) : null,
        phases: Array.isArray(filters.phases) ? (filters.phases as TemporalPhase[]) : undefined,
        showInactive: typeof filters.showInactive === "boolean" ? filters.showInactive : undefined,
        disabledLabels: Array.isArray(filters.disabledLabels) ? (filters.disabledLabels as string[]) : undefined,
      },
    });
  });
}

export function serializeSavedQueries(queries: SavedQuery[]): string {
  if (queries.length > SAVED_QUERY_LIMIT) throw new SettingsError("收藏过多");
  const body = {
    version: 1,
    queries: queries.map((query) => createSavedQuery(query)),
  };
  return JSON.stringify(body);
}

export function loadSavedQueries(store: SavedQueryStore): SavedQuery[] {
  const raw = store.read();
  if (!raw) return [];
  return parseSavedQueries(JSON.parse(raw) as unknown);
}

export function saveSavedQueries(store: SavedQueryStore, queries: SavedQuery[]): void {
  store.write(serializeSavedQueries(queries));
}

function sameFilters(left: SavedQueryFilters, right: SavedQueryFilters): boolean {
  return (
    left.asOfDate === right.asOfDate &&
    left.showInactive === right.showInactive &&
    left.phases.join() === right.phases.join() &&
    left.disabledLabels.join("\u0000") === right.disabledLabels.join("\u0000")
  );
}

function sameQuery(left: SavedQuery, right: SavedQuery): boolean {
  return (
    left.target === right.target &&
    left.query === right.query &&
    left.groupId === right.groupId &&
    left.limit === right.limit &&
    left.centerNodeUuid === right.centerNodeUuid &&
    sameFilters(left.filters, right.filters)
  );
}

export function rememberSavedQuery(store: SavedQueryStore, draft: SavedQueryDraft): SavedQuery {
  const next = createSavedQuery(draft);
  const current = loadSavedQueries(store);
  const without = current.filter((item) => item.id !== next.id && !sameQuery(item, next));
  const queries = [next, ...without].slice(0, SAVED_QUERY_LIMIT);
  saveSavedQueries(store, queries);
  return next;
}

export function forgetSavedQuery(store: SavedQueryStore, id: string): void {
  const current = loadSavedQueries(store);
  saveSavedQueries(
    store,
    current.filter((item) => item.id !== id),
  );
}

export function replaySavedQuery(saved: SavedQuery): SavedQueryReplay {
  const query = createSavedQuery(saved);
  const request: SavedQueryRequest = {
    query: query.query,
    groupId: query.groupId,
    limit: query.limit,
    centerNodeUuid: query.centerNodeUuid ?? "",
  };
  let toolArgs: Record<string, unknown> | null = null;
  if (query.target === "facts") {
    toolArgs = buildFactQuery({
      query: query.query,
      groupId: query.groupId,
      limit: query.limit,
      ...(query.centerNodeUuid ? { centerNodeUuid: query.centerNodeUuid } : {}),
    });
  } else if (query.target === "nodes") {
    toolArgs = buildNodeQuery({
      query: query.query,
      groupId: query.groupId,
      limit: query.limit,
      ...(query.centerNodeUuid ? { centerNodeUuid: query.centerNodeUuid } : {}),
    });
  } else if (query.target === "episodes") {
    toolArgs = buildEpisodeQuery({ groupId: query.groupId, limit: query.limit });
  }
  return { saved: query, request, toolArgs, filters: query.filters };
}

function primaryNodeLabel(labels: string[]): string {
  return labels.find((label) => label !== "Entity") ?? labels[0] ?? "Entity";
}

function hideDisabledNodes(graph: Subgraph, disabledLabels: string[]): Subgraph {
  if (disabledLabels.length === 0) return graph;
  const disabled = new Set(disabledLabels);
  const nodes = graph.nodes.filter((node) => !disabled.has(primaryNodeLabel(node.labels)));
  const ids = new Set(nodes.map((node) => node.id));
  return {
    ...graph,
    nodes,
    links: graph.links.filter((link) => ids.has(link.source) && ids.has(link.target)),
  };
}

/**
 * 把收藏里的筛选作用到已经加载的结果上。
 * 选了截至日期时，时间状态以那一天为准，不再用加载时的「显示已失效边」把当时有效的边藏掉。
 */
export function applySavedView(
  saved: SavedQuery,
  loaded: { facts?: MemoryFact[]; subgraph?: Subgraph | null },
): { facts: MemoryFact[]; subgraph: Subgraph | null } {
  const query = createSavedQuery(saved);
  const facts = filterFactsAsOf(
    (loaded.facts ?? []).filter((fact) => fact.group_id === query.groupId),
    query.filters.asOfDate,
    query.filters.phases,
  );
  let subgraph = loaded.subgraph ?? null;
  if (subgraph) {
    const sameGroup: Subgraph = {
      ...subgraph,
      nodes: subgraph.nodes.filter((node) => node.groupId === query.groupId),
      links: subgraph.links.filter((link) => link.groupId === query.groupId),
    };
    const dated = filterSubgraphAsOf(sameGroup, query.filters.asOfDate, query.filters.phases);
    const inactive = !query.filters.asOfDate && !query.filters.showInactive
      ? {
          ...dated,
          links: dated.links.filter((link) => link.state === "active"),
        }
      : dated;
    subgraph = hideDisabledNodes(inactive, query.filters.disabledLabels);
  }
  return { facts, subgraph };
}
