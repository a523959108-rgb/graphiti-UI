import { validityWindow, validityWindowsOverlap, type ReviewFact } from "./memoryReview.js";
import { temporalPhase, type TemporalPhase } from "./temporal.js";

/**
 * 实体时间线只整理已经加载的事实。
 * 有效期是半开区间 [valid_at, invalid_at)，和 temporalPhase 一致。
 * expired_at 不参与，不会因为单独出现就把边排除或标成失效。
 */
export const ENTITY_TIMELINE_RULE =
  "按关系名把连到这个实体的事实分成一组，组内按 valid_at、再按 invalid_at 从早到晚排列。有效期是半开区间 [valid_at, invalid_at)。invalid_at 为空、空白或无法解析时没有终点，标为仍有效；正好等于某一刻就不再算当时有效，所以前一段的 invalid_at 等于后一段的 valid_at 是清晰交接，不是重叠。expired_at 不参与。已失效的关系仍留在时间线上。不自动更正，也不把不同 UUID 的事实并成一条。";

export const ENTITY_TIMELINE_SCOPE =
  "优先使用查询结果或当前子图里已经加载的事实，包含图谱默认不画出来的已失效边。若这批事实还缺这个实体的关系，再用现有的图谱接口按该实体补一次邻域。不新开数据库，也不做全量扫描。没有被这批结果带出来的历史边不会出现。";

export const TIMELINE_OPEN_LABEL = "仍有效";

export interface TimelineEntry {
  fact: ReviewFact;
  counterpartUuid: string;
  counterpartName: string | null;
  direction: "outgoing" | "incoming";
  phase: TemporalPhase;
  /** 没有可用的 invalid_at。未来的 invalid_at 不算仍开放，只是尚未到失效时刻。 */
  remainsOpen: boolean;
  handoverTo: string[];
  handoverFrom: string[];
  overlapUuids: string[];
}

export interface TimelineGroup {
  name: string;
  entries: TimelineEntry[];
}

export interface EntityTimeline {
  entityUuid: string;
  groups: TimelineGroup[];
}

/** 没有可用的 invalid_at 时仍视为开放。空白、无法解析与空值同样处理。expired_at 不看。 */
export function relationRemainsOpen(invalidAt: string | null | undefined): boolean {
  return !Number.isFinite(validityWindow(null, invalidAt).end);
}

/**
 * 留下连到该实体的事实，包括已经失效的。
 * 不读 expired_at，也不因为 invalid_at 已到就丢掉。
 * 同一 UUID 只留第一次出现的那条，避免把后来的副本当成更正。
 */
export function selectEntityTimelineFacts<
  T extends { uuid: string; source_node_uuid: string; target_node_uuid: string; group_id: string },
>(facts: readonly T[], entityUuid: string, groupId?: string): T[] {
  const id = entityUuid.trim();
  if (!id) return [];
  const group = groupId?.trim() ?? "";
  const seen = new Set<string>();
  const selected: T[] = [];
  for (const fact of facts) {
    if (!fact.uuid || seen.has(fact.uuid)) continue;
    if (group && fact.group_id !== group) continue;
    if (fact.source_node_uuid !== id && fact.target_node_uuid !== id) continue;
    seen.add(fact.uuid);
    selected.push(fact);
  }
  return selected;
}

/** 同一 UUID 以先出现的为准，只追加还没有的事实。不改写已有事实的正文或时间。 */
export function mergeTimelineFacts(primary: readonly ReviewFact[], extra: readonly ReviewFact[]): ReviewFact[] {
  return dedupeFacts([...primary, ...extra]);
}

function dedupeFacts(facts: readonly ReviewFact[]): ReviewFact[] {
  const seen = new Set<string>();
  const out: ReviewFact[] = [];
  for (const fact of facts) {
    if (!fact.uuid || seen.has(fact.uuid)) continue;
    seen.add(fact.uuid);
    out.push(fact);
  }
  return out;
}

export function timelineTraceRequest(fact: Pick<ReviewFact, "group_id" | "episodes">): {
  groupId: string;
  uuids: string[];
} {
  return { groupId: fact.group_id, uuids: [...fact.episodes] };
}

export function buildEntityTimeline(input: {
  entityUuid: string;
  facts: readonly ReviewFact[];
  now: Date;
  groupId?: string;
}): EntityTimeline {
  const selected = selectEntityTimelineFacts(input.facts, input.entityUuid, input.groupId);
  const buckets = new Map<string, ReviewFact[]>();
  for (const fact of selected) {
    const name = fact.name ?? "";
    const bucket = buckets.get(name);
    if (bucket) bucket.push(fact);
    else buckets.set(name, [fact]);
  }
  const groups: TimelineGroup[] = [];
  for (const [name, facts] of buckets) {
    const sorted = facts.slice().sort(compareByValidity);
    groups.push({ name, entries: annotate(input.entityUuid.trim(), sorted, input.now) });
  }
  groups.sort((left, right) => {
    const byStart = compareByValidity(left.entries[0]?.fact ?? emptyFact, right.entries[0]?.fact ?? emptyFact);
    if (byStart !== 0) return byStart;
    if (left.name === right.name) return 0;
    return left.name < right.name ? -1 : 1;
  });
  return { entityUuid: input.entityUuid.trim(), groups };
}

/** 某一刻仍然有效的任期。invalid_at 等于该时刻的不算。 */
export function timelineHoldersAt(entries: readonly TimelineEntry[], instant: Date): TimelineEntry[] {
  return entries.filter((entry) => temporalPhase(entry.fact.valid_at, entry.fact.invalid_at, instant) === "current");
}

const emptyFact: ReviewFact = {
  uuid: "",
  name: "",
  fact: "",
  source_node_uuid: "",
  target_node_uuid: "",
  group_id: "",
  valid_at: null,
  invalid_at: null,
  episodes: [],
};

function compareByValidity(left: ReviewFact, right: ReviewFact): number {
  const a = validityWindow(left.valid_at, left.invalid_at);
  const b = validityWindow(right.valid_at, right.invalid_at);
  if (a.start !== b.start) return a.start < b.start ? -1 : 1;
  if (a.end !== b.end) return a.end < b.end ? -1 : 1;
  return 0;
}

function annotate(entityUuid: string, facts: readonly ReviewFact[], now: Date): TimelineEntry[] {
  const entries: TimelineEntry[] = facts.map((fact) => {
    const outgoing = fact.source_node_uuid === entityUuid;
    return {
      fact,
      counterpartUuid: outgoing ? fact.target_node_uuid : fact.source_node_uuid,
      counterpartName: outgoing ? fact.targetName ?? null : fact.sourceName ?? null,
      direction: outgoing ? "outgoing" : "incoming",
      phase: temporalPhase(fact.valid_at, fact.invalid_at, now),
      remainsOpen: relationRemainsOpen(fact.invalid_at),
      handoverTo: [],
      handoverFrom: [],
      overlapUuids: [],
    };
  });
  for (let leftIndex = 0; leftIndex < entries.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < entries.length; rightIndex += 1) {
      const left = entries[leftIndex];
      const right = entries[rightIndex];
      if (!left || !right) continue;
      if (validityWindowsOverlap(left.fact, right.fact)) {
        left.overlapUuids.push(right.fact.uuid);
        right.overlapUuids.push(left.fact.uuid);
      }
      markHandover(left, right);
      markHandover(right, left);
    }
  }
  return entries;
}

function markHandover(earlier: TimelineEntry, later: TimelineEntry): void {
  const end = validityWindow(earlier.fact.valid_at, earlier.fact.invalid_at).end;
  const start = validityWindow(later.fact.valid_at, later.fact.invalid_at).start;
  if (!Number.isFinite(end) || !Number.isFinite(start) || end !== start) return;
  earlier.handoverTo.push(later.fact.uuid);
  later.handoverFrom.push(earlier.fact.uuid);
}
