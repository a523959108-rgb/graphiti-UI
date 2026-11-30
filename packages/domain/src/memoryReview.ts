import { normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { redact, stripSensitive } from "./redact.js";
import type { MemoryFact } from "./types.js";

/**
 * 待核对只看已经加载的事实。
 * 有效期是半开区间 [valid_at, invalid_at)，和 temporalPhase 一致：
 * invalid_at 为空、空白或无法解析时没有终点；等于比较时刻不再算当时有效。
 * expired_at 不参与。
 */
export const MEMORY_REVIEW_CONFLICT_RULE =
  "冲突：同一分组、同一出发实体（source_node_uuid）、同一关系名，指向不同目标，并且有效期窗口重叠。窗口是半开区间 [valid_at, invalid_at)。invalid_at 为空、空白或无法解析时没有终点；正好等于比较时刻就不再算当时有效，所以一条的 invalid_at 等于另一条的 valid_at 时不算重叠。expired_at 单独出现不会把边当成已失效。";

export const MEMORY_REVIEW_DUPLICATE_RULE =
  "可能重复：同一分组里，关系名相同且两端实体相同，并且有效期同样重叠；或者事实原文高度相近。原文先做 NFKC，去掉空白和标点，再把 ASCII 字母改成小写。规范化后完全相同且不少于 8 个字，或者两边都不少于 12 个字、较短的不少于较长的 90%，并且字符二元组 Dice 系数达到 0.96，才算高度相近。已经构成冲突的一对，不再因为原文相近记成可能重复。这里只提示，不会自动合并，也不会自动更正。";

export const MEMORY_REVIEW_SCOPE =
  "只分析这次交给核对的事实。查询页交来的是当次事实查询结果，图谱页交来的是当前画出来的边。不会为核对再发一套不同的全量查询。";

export const REVIEW_TEXT_DICE_MIN = 0.96;
export const REVIEW_TEXT_MIN_CHARS = 12;
export const REVIEW_TEXT_EXACT_MIN_CHARS = 8;
export const REVIEW_TEXT_LENGTH_RATIO = 0.9;

const REVIEW_LIMIT = 500;
const UUID_SET_LIMIT = 40;

export interface ReviewFact {
  uuid: string;
  name: string;
  fact: string;
  source_node_uuid: string;
  target_node_uuid: string;
  group_id: string;
  valid_at: string | null;
  invalid_at: string | null;
  expired_at?: string | null;
  episodes: string[];
  created_at?: string | null;
  sourceName?: string | null;
  targetName?: string | null;
}

export interface ReviewGroup {
  id: string;
  kind: "conflict" | "duplicate";
  groupId: string;
  factUuids: string[];
  facts: ReviewFact[];
  reason: string;
}

export interface MemoryReview {
  groupId: string;
  factUuids: string[];
  reviewedAt: string;
}

interface PreparedFact {
  raw: ReviewFact;
  groupId: string;
  name: string;
  source: string;
  target: string;
}

type DuplicateReason = "structure" | "text";

export function validityWindow(
  validAt: string | null | undefined,
  invalidAt: string | null | undefined,
): { start: number; end: number } {
  return {
    start: parsedInstant(validAt) ?? Number.NEGATIVE_INFINITY,
    end: parsedInstant(invalidAt) ?? Number.POSITIVE_INFINITY,
  };
}

/** 半开区间重叠。空窗口或终点不晚于起点的区间不与任何窗口重叠。 */
export function validityWindowsOverlap(
  left: { valid_at?: string | null; invalid_at?: string | null },
  right: { valid_at?: string | null; invalid_at?: string | null },
): boolean {
  const a = validityWindow(left.valid_at, left.invalid_at);
  const b = validityWindow(right.valid_at, right.invalid_at);
  if (!(a.start < a.end) || !(b.start < b.end)) return false;
  return a.start < b.end && b.start < a.end;
}

export function normalizeReviewText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}

export function reviewTextDice(left: string, right: string): number {
  if (left === right) return left.length === 0 ? 0 : 1;
  if (left.length < 2 || right.length < 2) return 0;
  const bag = new Map<string, number>();
  for (let index = 0; index < left.length - 1; index += 1) {
    const gram = left.slice(index, index + 2);
    bag.set(gram, (bag.get(gram) ?? 0) + 1);
  }
  let overlap = 0;
  for (let index = 0; index < right.length - 1; index += 1) {
    const gram = right.slice(index, index + 2);
    const count = bag.get(gram) ?? 0;
    if (count > 0) {
      overlap += 1;
      bag.set(gram, count - 1);
    }
  }
  return (2 * overlap) / (left.length - 1 + (right.length - 1));
}

/** 高度相近。短句和只差「曾经 / 现在」这类对照句不应达到阈值。 */
export function reviewTextsAreNear(left: string, right: string): boolean {
  const a = normalizeReviewText(left);
  const b = normalizeReviewText(right);
  if (!a || !b) return false;
  if (a === b) return a.length >= REVIEW_TEXT_EXACT_MIN_CHARS;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter < REVIEW_TEXT_MIN_CHARS) return false;
  if (shorter / longer < REVIEW_TEXT_LENGTH_RATIO) return false;
  return reviewTextDice(a, b) >= REVIEW_TEXT_DICE_MIN;
}

export function memoryReviewKey(groupId: string, factUuids: readonly string[]): string {
  const group = normalizeGroupId(groupId);
  if (redact(group) !== group) throw new SettingsError("分组看起来像密钥，已拒绝保存");
  const ids = normalizeFactUuidSet(factUuids);
  if (ids.length < 2) throw new SettingsError("已核对记录至少要有两条事实");
  return `${group}::${ids.join("|")}`;
}

export function findMemoryReviewGroups(facts: readonly ReviewFact[]): ReviewGroup[] {
  const prepared = prepareFacts(facts);
  const conflictEdges = findConflictEdges(prepared);
  const conflictKeys = new Set(conflictEdges.map((edge) => pairKey(edge.left, edge.right)));
  const duplicateEdges = findDuplicateEdges(prepared, conflictKeys);
  const conflicts = components(
    prepared,
    conflictEdges.map((edge) => [edge.left, edge.right]),
    "conflict",
    () => MEMORY_REVIEW_CONFLICT_RULE,
  );
  const duplicates = components(
    prepared,
    duplicateEdges.map((edge) => [edge.left, edge.right]),
    "duplicate",
    (indexes) => describeDuplicate(indexes, duplicateEdges),
  );
  return [...conflicts, ...duplicates];
}

export function splitReviewedGroups(
  groups: readonly ReviewGroup[],
  reviews: readonly MemoryReview[],
): { pending: ReviewGroup[]; reviewed: ReviewGroup[] } {
  const keys = new Set<string>();
  for (const review of reviews) {
    try {
      keys.add(memoryReviewKey(review.groupId, review.factUuids));
    } catch {
      continue;
    }
  }
  const pending: ReviewGroup[] = [];
  const reviewed: ReviewGroup[] = [];
  for (const group of groups) {
    if (keys.has(group.id)) reviewed.push(group);
    else pending.push(group);
  }
  return { pending, reviewed };
}

export function presentMemoryReview(review: MemoryReview): MemoryReview {
  const safe = stripSensitive({
    groupId: review.groupId,
    factUuids: [...review.factUuids],
    reviewedAt: review.reviewedAt,
  });
  const record = asRecord(safe) ?? review;
  const factUuids = Array.isArray(record.factUuids)
    ? record.factUuids.filter((item): item is string => typeof item === "string")
    : review.factUuids;
  return {
    groupId: typeof record.groupId === "string" ? record.groupId : review.groupId,
    factUuids: [...factUuids],
    reviewedAt: typeof record.reviewedAt === "string" ? record.reviewedAt : review.reviewedAt,
  };
}

export function parseMemoryReviewInput(input: unknown, now: Date): MemoryReview {
  const record = asRecord(input);
  if (!record) throw new SettingsError("已核对记录必须是对象");
  return buildReview(record.groupId, record.factUuids, now.toISOString());
}

export function parseMemoryReviews(value: unknown): MemoryReview[] {
  const record = asRecord(value);
  if (record && "version" in record && record.version !== 1) {
    throw new SettingsError("已核对文件版本无法识别");
  }
  const list = Array.isArray(value) ? value : record?.reviews;
  if (!Array.isArray(list)) throw new SettingsError("已核对文件格式不对");
  if (list.length > REVIEW_LIMIT) throw new SettingsError("已核对记录过多");
  const byKey = new Map<string, MemoryReview>();
  for (const item of list) {
    const parsed = parseStoredReview(item);
    byKey.set(memoryReviewKey(parsed.groupId, parsed.factUuids), parsed);
  }
  return [...byKey.values()];
}

export class MemoryReviewBook {
  private reviews: MemoryReview[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  replaceAll(reviews: readonly MemoryReview[]): void {
    this.reviews = reviews.map((item) => presentMemoryReview(item));
  }

  list(): MemoryReview[] {
    return this.reviews.map((item) => presentMemoryReview(item));
  }

  mark(input: unknown): MemoryReview {
    const next = parseMemoryReviewInput(input, this.now());
    const key = memoryReviewKey(next.groupId, next.factUuids);
    const index = this.reviews.findIndex((item) => memoryReviewKey(item.groupId, item.factUuids) === key);
    if (index >= 0) this.reviews[index] = next;
    else {
      if (this.reviews.length >= REVIEW_LIMIT) throw new SettingsError("已核对记录过多");
      this.reviews.push(next);
    }
    return presentMemoryReview(next);
  }

  unmark(input: unknown): boolean {
    const record = asRecord(input);
    if (!record) throw new SettingsError("已核对记录必须是对象");
    const probe = buildReview(record.groupId, record.factUuids, this.now().toISOString());
    const key = memoryReviewKey(probe.groupId, probe.factUuids);
    const next = this.reviews.filter((item) => memoryReviewKey(item.groupId, item.factUuids) !== key);
    const removed = next.length !== this.reviews.length;
    this.reviews = next;
    return removed;
  }
}

export function reviewFactFromMemory(
  fact: MemoryFact,
  names?: ReadonlyMap<string, string>,
): ReviewFact {
  return {
    uuid: fact.uuid,
    name: fact.name,
    fact: fact.fact,
    source_node_uuid: fact.source_node_uuid,
    target_node_uuid: fact.target_node_uuid,
    group_id: fact.group_id,
    valid_at: fact.valid_at,
    invalid_at: fact.invalid_at,
    expired_at: fact.expired_at,
    episodes: [...fact.episodes],
    created_at: fact.created_at,
    sourceName: names?.get(fact.source_node_uuid) ?? null,
    targetName: names?.get(fact.target_node_uuid) ?? null,
  };
}

export function reviewFactFromLink(
  link: {
    id: string;
    source: unknown;
    target: unknown;
    name: string;
    fact: string;
    validAt: string | null;
    invalidAt: string | null;
    expiredAt: string | null;
    createdAt: string | null;
    episodes: string[];
    groupId: string;
  },
  names?: ReadonlyMap<string, string>,
): ReviewFact {
  const source = endpointId(link.source);
  const target = endpointId(link.target);
  return {
    uuid: link.id,
    name: link.name,
    fact: link.fact,
    source_node_uuid: source,
    target_node_uuid: target,
    group_id: link.groupId,
    valid_at: link.validAt,
    invalid_at: link.invalidAt,
    expired_at: link.expiredAt,
    episodes: [...link.episodes],
    created_at: link.createdAt,
    sourceName: names?.get(source) ?? null,
    targetName: names?.get(target) ?? null,
  };
}

function parsedInstant(value: string | null | undefined): number | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const time = Date.parse(trimmed);
  return Number.isNaN(time) ? null : time;
}

function endpointId(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id;
  }
  return "";
}

function prepareFacts(facts: readonly ReviewFact[]): PreparedFact[] {
  const seen = new Set<string>();
  const prepared: PreparedFact[] = [];
  for (const fact of facts) {
    const uuid = fact.uuid.trim();
    if (!uuid || seen.has(uuid)) continue;
    const groupId = safeGroup(fact.group_id);
    if (!groupId) continue;
    seen.add(uuid);
    prepared.push({
      raw: fact,
      groupId,
      name: fact.name.trim(),
      source: fact.source_node_uuid.trim(),
      target: fact.target_node_uuid.trim(),
    });
  }
  return prepared;
}

function findConflictEdges(facts: readonly PreparedFact[]): Array<{ left: number; right: number }> {
  const buckets = new Map<string, number[]>();
  facts.forEach((fact, index) => {
    if (!fact.name || !fact.source || !fact.target) return;
    const key = `${fact.groupId}\0${fact.source}\0${fact.name}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(index);
    else buckets.set(key, [index]);
  });
  const edges: Array<{ left: number; right: number }> = [];
  for (const indexes of buckets.values()) {
    for (let left = 0; left < indexes.length; left += 1) {
      for (let right = left + 1; right < indexes.length; right += 1) {
        const a = facts[indexes[left]!]!;
        const b = facts[indexes[right]!]!;
        if (a.target === b.target) continue;
        if (!validityWindowsOverlap(a.raw, b.raw)) continue;
        edges.push({ left: indexes[left]!, right: indexes[right]! });
      }
    }
  }
  return edges;
}

function findDuplicateEdges(
  facts: readonly PreparedFact[],
  conflictKeys: ReadonlySet<string>,
): Array<{ left: number; right: number; reasons: DuplicateReason[] }> {
  const byGroup = new Map<string, number[]>();
  facts.forEach((fact, index) => {
    const bucket = byGroup.get(fact.groupId);
    if (bucket) bucket.push(index);
    else byGroup.set(fact.groupId, [index]);
  });
  const edges: Array<{ left: number; right: number; reasons: DuplicateReason[] }> = [];
  for (const indexes of byGroup.values()) {
    for (let left = 0; left < indexes.length; left += 1) {
      for (let right = left + 1; right < indexes.length; right += 1) {
        const a = indexes[left]!;
        const b = indexes[right]!;
        if (conflictKeys.has(pairKey(a, b))) continue;
        const reasons = duplicateReasons(facts[a]!, facts[b]!);
        if (reasons.length > 0) edges.push({ left: a, right: b, reasons });
      }
    }
  }
  return edges;
}

function duplicateReasons(left: PreparedFact, right: PreparedFact): DuplicateReason[] {
  const reasons: DuplicateReason[] = [];
  if (
    left.name &&
    left.name === right.name &&
    left.source &&
    right.source &&
    left.target &&
    right.target &&
    left.source === right.source &&
    left.target === right.target &&
    validityWindowsOverlap(left.raw, right.raw)
  ) {
    reasons.push("structure");
  }
  if (reviewTextsAreNear(left.raw.fact, right.raw.fact)) reasons.push("text");
  return reasons;
}

function components(
  facts: readonly PreparedFact[],
  edges: Array<[number, number]>,
  kind: ReviewGroup["kind"],
  reasonFor: (indexes: number[]) => string,
): ReviewGroup[] {
  if (edges.length === 0) return [];
  const parent = facts.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) {
      parent[cursor] = parent[parent[cursor]!]!;
      cursor = parent[cursor]!;
    }
    return cursor;
  };
  const unite = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };
  for (const [left, right] of edges) unite(left, right);
  const members = new Map<number, number[]>();
  for (const [left, right] of edges) {
    const root = find(left);
    const bucket = members.get(root) ?? [];
    if (!bucket.includes(left)) bucket.push(left);
    if (!bucket.includes(right)) bucket.push(right);
    members.set(root, bucket);
  }
  const groups: ReviewGroup[] = [];
  for (const indexes of members.values()) {
    if (indexes.length < 2) continue;
    const ordered = indexes.slice().sort((left, right) => compareFacts(facts[left]!, facts[right]!));
    const groupId = facts[ordered[0]!]!.groupId;
    const shown = ordered.map((index) => copyFact(facts[index]!));
    const factUuids = shown.map((fact) => fact.uuid).sort();
    groups.push({
      id: memoryReviewKey(groupId, factUuids),
      kind,
      groupId,
      factUuids,
      facts: shown,
      reason: reasonFor(indexes),
    });
  }
  groups.sort((left, right) => left.id.localeCompare(right.id, "zh"));
  return groups;
}

function describeDuplicate(
  indexes: number[],
  edges: Array<{ left: number; right: number; reasons: DuplicateReason[] }>,
): string {
  const reasons = new Set<DuplicateReason>();
  const members = new Set(indexes);
  for (const edge of edges) {
    if (!members.has(edge.left) || !members.has(edge.right)) continue;
    for (const reason of edge.reasons) reasons.add(reason);
  }
  const parts: string[] = [];
  if (reasons.has("structure")) parts.push("同一分组、同一关系、同一对端点，且有效期重叠");
  if (reasons.has("text")) parts.push("事实原文在规范化后高度相近（完全相同，或字符二元组 Dice ≥ 0.96）");
  return `可能重复：${parts.join("；")}。这只是提示，不会自动合并。`;
}

function compareFacts(left: PreparedFact, right: PreparedFact): number {
  const a = parsedInstant(left.raw.valid_at) ?? Number.NEGATIVE_INFINITY;
  const b = parsedInstant(right.raw.valid_at) ?? Number.NEGATIVE_INFINITY;
  if (a !== b) return a - b;
  return left.raw.uuid.localeCompare(right.raw.uuid);
}

function copyFact(prepared: PreparedFact): ReviewFact {
  const fact = prepared.raw;
  return {
    uuid: fact.uuid.trim(),
    name: redact(prepared.name),
    fact: redact(fact.fact),
    source_node_uuid: prepared.source,
    target_node_uuid: prepared.target,
    group_id: prepared.groupId,
    valid_at: fact.valid_at,
    invalid_at: fact.invalid_at,
    expired_at: fact.expired_at ?? null,
    episodes: [...(fact.episodes ?? [])],
    created_at: fact.created_at ?? null,
    sourceName: fact.sourceName ? redact(fact.sourceName) : null,
    targetName: fact.targetName ? redact(fact.targetName) : null,
  };
}

function pairKey(left: number, right: number): string {
  return left < right ? `${left}|${right}` : `${right}|${left}`;
}

function safeGroup(groupId: string): string | null {
  try {
    const group = normalizeGroupId(groupId);
    if (redact(group) !== group) return null;
    return group;
  } catch {
    return null;
  }
}

function normalizeFactUuidSet(factUuids: unknown): string[] {
  if (!Array.isArray(factUuids)) throw new SettingsError("事实 UUID 必须是数组");
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of factUuids) {
    if (typeof item !== "string") continue;
    const uuid = item.trim();
    if (!uuid || seen.has(uuid)) continue;
    if (uuid.length > 200) throw new SettingsError("事实 UUID 过长");
    if (redact(uuid) !== uuid) throw new SettingsError("事实 UUID 看起来像密钥，已拒绝");
    seen.add(uuid);
    ids.push(uuid);
  }
  if (ids.length > UUID_SET_LIMIT) throw new SettingsError("一次核对的事实过多");
  ids.sort();
  return ids;
}

function buildReview(groupId: unknown, factUuids: unknown, reviewedAt: string): MemoryReview {
  if (typeof groupId !== "string") throw new SettingsError("分组必须是字符串");
  const group = normalizeGroupId(groupId);
  if (redact(group) !== group) throw new SettingsError("分组看起来像密钥，已拒绝保存");
  const ids = normalizeFactUuidSet(factUuids);
  if (ids.length < 2) throw new SettingsError("已核对记录至少要有两条事实");
  const time = Date.parse(reviewedAt);
  if (Number.isNaN(time)) throw new SettingsError("已核对时间无法解析");
  return presentMemoryReview({
    groupId: group,
    factUuids: ids,
    reviewedAt: new Date(time).toISOString(),
  });
}

function parseStoredReview(value: unknown): MemoryReview {
  const record = asRecord(value);
  if (!record) throw new SettingsError("已核对记录必须是对象");
  if (typeof record.reviewedAt !== "string") throw new SettingsError("已核对时间无法解析");
  return buildReview(record.groupId, record.factUuids, record.reviewedAt);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
