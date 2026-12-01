import { normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { normalizeEpisodeUuids } from "./focus.js";
import { redact } from "./redact.js";
import {
  SAMPLE_CITATION_BACKGROUND_INVALID_AT,
  SAMPLE_CITATION_BACKGROUND_VALID_AT,
  SAMPLE_CITATION_BURIED,
  SAMPLE_CITATION_BURIED_TEXT,
  SAMPLE_CITATION_CURRENT,
  SAMPLE_CITATION_CURRENT_TEXT,
  SAMPLE_CITATION_EPISODE_BACKGROUND,
  SAMPLE_CITATION_EPISODE_OPEN,
  SAMPLE_CITATION_EXPIRED,
  SAMPLE_CITATION_EXPIRED_THEN,
  SAMPLE_CITATION_HISTORICAL,
  SAMPLE_CITATION_HISTORICAL_TEXT,
  SAMPLE_CITATION_BURIED_NAME,
  SAMPLE_CITATION_CURRENT_NAME,
  SAMPLE_CITATION_EXPIRED_NAME,
  SAMPLE_CITATION_HISTORICAL_NAME,
  SAMPLE_CITATION_OPEN_VALID_AT,
  SAMPLE_CITATION_TIMEOUT,
  SAMPLE_CITATION_TIMEOUT_TEXT,
} from "./sample.js";
import { TEMPORAL_LABEL, temporalPhase, type TemporalPhase } from "./temporal.js";
import type { MemoryFact } from "./types.js";

/** 一次派单前复核的上限。每条都按 UUID 读边，不走搜索。 */
export const CITATION_CHECK_LIMIT = 24;

export const CITATION_CHECK_SCOPE =
  "派单前按保存草稿时的分组和事实 UUID 复核当前事实。读取用 get_entity_edge，不用 search_memory_facts 的 Top K。用户明确选择后才更新草稿；暂时无法核实的引用保留旧快照。";

export const CITATION_VERDICT_LABEL = {
  current: "仍有效",
  expired: "已失效",
  unverifiable: "当前无法核实",
} as const;

export const CITATION_BUCKET_LABEL = {
  current: "仍有效",
  expired: "已失效",
  historical: "主动选作历史背景",
  unverifiable: "当前无法核实",
} as const;

export const CITATION_HISTORICAL_LABEL = "当时主动选作历史背景";
export const CITATION_KEEP_SNAPSHOT_NOTE = "暂时无法核实，保留旧快照。";
export const CITATION_SOURCE_MISSING_NOTE = "这次没有读到该来源的正文，UUID 仍保留。";
export const CITATION_SOURCE_EMPTY_NOTE = "读到了这条来源，正文是空的。";
export const CITATION_EXPIRED_AT_NOTE = "记录里有 expired_at。它不参与是否失效的判断。";

export type CitationVerdict = keyof typeof CITATION_VERDICT_LABEL;
export type CitationBucket = keyof typeof CITATION_BUCKET_LABEL;
export type CitationLookupFailure = "timeout" | "unavailable" | "not_found" | "group_mismatch";

/** 保存草稿时选中的一条事实。这是当时的快照，不是现在的搜索结果。 */
export interface TaskCitationSnapshot {
  groupId: string;
  factUuid: string;
  fact: string;
  name: string;
  validAt: string | null;
  invalidAt: string | null;
  episodeUuids: string[];
  historicalBackground: boolean;
}

export interface CitationKey {
  groupId: string;
  factUuid: string;
}

export interface CitationFactView {
  uuid: string;
  groupId: string;
  name: string;
  fact: string;
  validAt: string | null;
  invalidAt: string | null;
  expiredAt: string | null;
  episodeUuids: string[];
}

export interface CitationObservation {
  failure: CitationLookupFailure | null;
  fact: CitationFactView | null;
}

export interface CitationKnownSource {
  groupId: string;
  uuid: string;
  content: string;
  name: string;
  sourceDescription: string;
  createdAt: string | null;
}

export interface CitationEvidence {
  fact: string;
  name: string;
  validAt: string | null;
  invalidAt: string | null;
  episodeUuids: string[];
  temporal: TemporalPhase;
  temporalLabel: string;
}

export interface CitationSourceRow {
  uuid: string;
  content: string | null;
  name: string | null;
  sourceDescription: string | null;
  createdAt: string | null;
  missingNote: string | null;
}

export interface CitationCheckItem {
  groupId: string;
  factUuid: string;
  historicalBackground: boolean;
  historicalLabel: string | null;
  verdict: CitationVerdict;
  verdictLabel: string;
  bucket: CitationBucket;
  bucketLabel: string;
  detail: string;
  expiredAt: string | null;
  expiredAtNote: string | null;
  /** 按 UUID 没读成时的原因。读到事实时为 null。超时和其余无法核实分开记。 */
  lookupFailure: CitationLookupFailure | null;
  previous: CitationEvidence;
  current: CitationEvidence | null;
  previousSources: CitationSourceRow[];
  currentSources: CitationSourceRow[];
  changed: boolean;
  textChanged: boolean;
  validityChanged: boolean;
  sourcesChanged: boolean;
  keepSnapshot: boolean;
}

export interface CitationCheckSummary {
  current: number;
  expired: number;
  historical: number;
  unverifiable: number;
}

export interface CitationCheckReport {
  checkedAt: string;
  scope: string;
  items: CitationCheckItem[];
  summary: CitationCheckSummary;
}

export interface CitationApplyResult {
  citations: TaskCitationSnapshot[];
  updated: CitationKey[];
  kept: Array<CitationKey & { reason: string }>;
}

export function isCitationLookupTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String((error as { name?: unknown }).name ?? "") : "";
  const message = error instanceof Error ? error.message : "";
  if (name === "TimeoutError") return true;
  if (name === "AbortError" && /timeout/i.test(message)) return true;
  return /timeout|timed out|超时/i.test(message);
}

export function citationKey(groupId: string, factUuid: string): string {
  return `${groupId}\n${factUuid}`;
}

export function observationFromFact(
  fact: MemoryFact | null,
  failure: CitationLookupFailure | null = null,
): CitationObservation {
  if (failure || !fact) return { failure: failure ?? "not_found", fact: null };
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
      episodeUuids: [...fact.episodes],
    },
  };
}

export function parseCitationSnapshots(value: unknown): TaskCitationSnapshot[] {
  if (!Array.isArray(value)) throw new SettingsError("citations 必须是数组");
  if (value.length === 0) throw new SettingsError("至少提供一条引用");
  if (value.length > CITATION_CHECK_LIMIT) {
    throw new SettingsError(`一次最多核实 ${CITATION_CHECK_LIMIT} 条引用`);
  }
  const seen = new Set<string>();
  return value.map((item) => parseSnapshot(item, seen));
}

export function parseCitationUpdate(value: unknown): CitationKey[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new SettingsError("update 必须是数组");
  if (value.length > CITATION_CHECK_LIMIT) {
    throw new SettingsError(`一次最多更新 ${CITATION_CHECK_LIMIT} 条引用`);
  }
  const seen = new Set<string>();
  const out: CitationKey[] = [];
  for (const item of value) {
    const key = parseKey(item);
    const id = citationKey(key.groupId, key.factUuid);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(key);
  }
  return out;
}

export function checkCitations(input: {
  snapshots: TaskCitationSnapshot[];
  observations: CitationObservation[];
  sources: CitationKnownSource[];
  now: Date;
}): CitationCheckReport {
  if (input.observations.length !== input.snapshots.length) {
    throw new SettingsError("核实结果和引用条数不一致");
  }
  const items = input.snapshots.map((snapshot, index) =>
    judgeCitation(snapshot, input.observations[index] ?? { failure: "unavailable", fact: null }, input.sources, input.now),
  );
  return {
    checkedAt: input.now.toISOString(),
    scope: CITATION_CHECK_SCOPE,
    items,
    summary: summarize(items),
  };
}

export function judgeCitation(
  snapshot: TaskCitationSnapshot,
  observation: CitationObservation,
  sources: CitationKnownSource[],
  now: Date,
): CitationCheckItem {
  const previous = evidenceFromSnapshot(snapshot, now);
  const resolved = resolveObservation(snapshot, observation);
  const previousSources = sourceRows(snapshot.groupId, snapshot.episodeUuids, sources);
  if (resolved.failure) {
    const verdict: CitationVerdict = "unverifiable";
    return {
      groupId: snapshot.groupId,
      factUuid: snapshot.factUuid,
      historicalBackground: snapshot.historicalBackground,
      historicalLabel: snapshot.historicalBackground ? CITATION_HISTORICAL_LABEL : null,
      verdict,
      verdictLabel: CITATION_VERDICT_LABEL[verdict],
      bucket: "unverifiable",
      bucketLabel: CITATION_BUCKET_LABEL.unverifiable,
      detail: failureDetail(resolved.failure),
      expiredAt: null,
      expiredAtNote: null,
      lookupFailure: resolved.failure,
      previous,
      current: null,
      previousSources,
      currentSources: [],
      changed: false,
      textChanged: false,
      validityChanged: false,
      sourcesChanged: false,
      keepSnapshot: true,
    };
  }
  const fact = resolved.fact as CitationFactView;
  const current = evidenceFromFact(fact, now);
  const textChanged = previous.fact !== current.fact || previous.name !== current.name;
  const validityChanged = !sameInstant(previous.validAt, current.validAt) || !sameInstant(previous.invalidAt, current.invalidAt);
  const sourcesChanged = !sameUuidSet(previous.episodeUuids, current.episodeUuids);
  const temporal = temporalPhase(fact.validAt, fact.invalidAt, now);
  const verdict: CitationVerdict = temporal === "expired" ? "expired" : "current";
  const bucket: CitationBucket = snapshot.historicalBackground ? "historical" : verdict;
  return {
    groupId: snapshot.groupId,
    factUuid: snapshot.factUuid,
    historicalBackground: snapshot.historicalBackground,
    historicalLabel: snapshot.historicalBackground ? CITATION_HISTORICAL_LABEL : null,
    verdict,
    verdictLabel: CITATION_VERDICT_LABEL[verdict],
    bucket,
    bucketLabel: CITATION_BUCKET_LABEL[bucket],
    detail: foundDetail(snapshot.historicalBackground, verdict, temporal, textChanged || validityChanged || sourcesChanged),
    expiredAt: fact.expiredAt,
    expiredAtNote: fact.expiredAt ? CITATION_EXPIRED_AT_NOTE : null,
    lookupFailure: null,
    previous,
    current,
    previousSources,
    currentSources: sourceRows(snapshot.groupId, fact.episodeUuids, sources),
    changed: textChanged || validityChanged || sourcesChanged,
    textChanged,
    validityChanged,
    sourcesChanged,
    keepSnapshot: false,
  };
}

export function applyCitationUpdates(
  snapshots: TaskCitationSnapshot[],
  report: CitationCheckReport,
  chosen: CitationKey[],
): CitationApplyResult {
  const chosenIds = new Set(chosen.map((key) => citationKey(key.groupId, key.factUuid)));
  const byId = new Map(report.items.map((item) => [citationKey(item.groupId, item.factUuid), item]));
  const updated: CitationKey[] = [];
  const kept: Array<CitationKey & { reason: string }> = [];
  const citations = snapshots.map((snapshot) => {
    const id = citationKey(snapshot.groupId, snapshot.factUuid);
    if (!chosenIds.has(id)) return snapshot;
    const item = byId.get(id);
    if (!item || item.keepSnapshot || !item.current) {
      kept.push({
        groupId: snapshot.groupId,
        factUuid: snapshot.factUuid,
        reason: item ? CITATION_KEEP_SNAPSHOT_NOTE : "这次核实结果里没有这条引用，保留旧快照。",
      });
      return snapshot;
    }
    const next: TaskCitationSnapshot = {
      groupId: snapshot.groupId,
      factUuid: snapshot.factUuid,
      fact: item.current.fact,
      name: item.current.name,
      validAt: item.current.validAt,
      invalidAt: item.current.invalidAt,
      episodeUuids: [...item.current.episodeUuids],
      historicalBackground: snapshot.historicalBackground,
    };
    if (!sameSnapshot(snapshot, next)) {
      updated.push({ groupId: snapshot.groupId, factUuid: snapshot.factUuid });
    }
    return next;
  });
  return { citations, updated, kept };
}

/** 样例页用的草稿。这是保存当时的快照，和样例图里的当前事实可以不同。 */
export function createCitationSampleDraft(): TaskCitationSnapshot[] {
  return [
    {
      groupId: "main",
      factUuid: SAMPLE_CITATION_CURRENT,
      fact: SAMPLE_CITATION_CURRENT_TEXT,
      name: SAMPLE_CITATION_CURRENT_NAME,
      validAt: SAMPLE_CITATION_OPEN_VALID_AT,
      invalidAt: null,
      episodeUuids: [SAMPLE_CITATION_EPISODE_OPEN],
      historicalBackground: false,
    },
    {
      groupId: "main",
      factUuid: SAMPLE_CITATION_EXPIRED,
      fact: SAMPLE_CITATION_EXPIRED_THEN,
      name: SAMPLE_CITATION_EXPIRED_NAME,
      validAt: SAMPLE_CITATION_OPEN_VALID_AT,
      invalidAt: null,
      episodeUuids: [SAMPLE_CITATION_EPISODE_OPEN],
      historicalBackground: false,
    },
    {
      groupId: "main",
      factUuid: SAMPLE_CITATION_HISTORICAL,
      fact: SAMPLE_CITATION_HISTORICAL_TEXT,
      name: SAMPLE_CITATION_HISTORICAL_NAME,
      validAt: SAMPLE_CITATION_BACKGROUND_VALID_AT,
      invalidAt: SAMPLE_CITATION_BACKGROUND_INVALID_AT,
      episodeUuids: [SAMPLE_CITATION_EPISODE_BACKGROUND],
      historicalBackground: true,
    },
    {
      groupId: "main",
      factUuid: SAMPLE_CITATION_TIMEOUT,
      fact: SAMPLE_CITATION_TIMEOUT_TEXT,
      name: SAMPLE_CITATION_CURRENT_NAME,
      validAt: SAMPLE_CITATION_OPEN_VALID_AT,
      invalidAt: null,
      episodeUuids: [SAMPLE_CITATION_EPISODE_OPEN],
      historicalBackground: false,
    },
    {
      groupId: "main",
      factUuid: SAMPLE_CITATION_BURIED,
      fact: SAMPLE_CITATION_BURIED_TEXT,
      name: SAMPLE_CITATION_BURIED_NAME,
      validAt: SAMPLE_CITATION_OPEN_VALID_AT,
      invalidAt: null,
      episodeUuids: [SAMPLE_CITATION_EPISODE_OPEN],
      historicalBackground: false,
    },
  ];
}

function parseSnapshot(value: unknown, seen: Set<string>): TaskCitationSnapshot {
  const record = asRecord(value);
  if (!record) throw new SettingsError("引用必须是对象");
  const groupId = normalizeGroupId(typeof record.groupId === "string" ? record.groupId : "");
  const factUuid = requireId(record.factUuid, "事实 UUID");
  const id = citationKey(groupId, factUuid);
  if (seen.has(id)) throw new SettingsError("同一分组里的事实 UUID 不能重复");
  seen.add(id);
  return {
    groupId,
    factUuid,
    fact: optionalText(record.fact, "原文", 4_000),
    name: optionalText(record.name, "关系名", 200),
    validAt: optionalStamp(record.validAt),
    invalidAt: optionalStamp(record.invalidAt),
    episodeUuids: normalizeEpisodeUuids(record.episodeUuids, 40),
    historicalBackground: record.historicalBackground === true,
  };
}

function parseKey(value: unknown): CitationKey {
  const record = asRecord(value);
  if (!record) throw new SettingsError("更新项必须是对象");
  return {
    groupId: normalizeGroupId(typeof record.groupId === "string" ? record.groupId : ""),
    factUuid: requireId(record.factUuid, "事实 UUID"),
  };
}

function resolveObservation(
  snapshot: TaskCitationSnapshot,
  observation: CitationObservation,
): { failure: CitationLookupFailure | null; fact: CitationFactView | null } {
  if (observation.failure) return { failure: observation.failure, fact: null };
  const fact = observation.fact;
  if (!fact || fact.uuid !== snapshot.factUuid) return { failure: "not_found", fact: null };
  if (fact.groupId !== snapshot.groupId) return { failure: "group_mismatch", fact: null };
  return { failure: null, fact };
}

function failureDetail(failure: CitationLookupFailure): string {
  if (failure === "timeout") return `按这条事实的 UUID 核实超时。${CITATION_KEEP_SNAPSHOT_NOTE}`;
  if (failure === "group_mismatch") return `读到的事实不属于原来的分组。${CITATION_KEEP_SNAPSHOT_NOTE}`;
  if (failure === "unavailable") return `服务没有返回这条事实。${CITATION_KEEP_SNAPSHOT_NOTE}`;
  return `按原分组和事实 UUID 没有读到这条事实。${CITATION_KEEP_SNAPSHOT_NOTE}`;
}

function foundDetail(
  historical: boolean,
  verdict: CitationVerdict,
  temporal: TemporalPhase,
  changed: boolean,
): string {
  if (historical && verdict === "expired") {
    return "保存草稿时主动选作历史背景。当前事实已失效，这条引用留在历史背景里。";
  }
  if (historical) {
    return temporal === "pending"
      ? "保存草稿时主动选作历史背景。按 UUID 再读，失效时间还没到，生效时间晚于现在。"
      : "保存草稿时主动选作历史背景。按 UUID 再读，这条事实目前仍有效。";
  }
  if (verdict === "expired") return "保存时没有把它选成历史背景。现在失效时间已到，这条引用已失效。";
  if (temporal === "pending") return "失效时间还没到，引用仍有效。生效时间晚于现在，尚未生效。";
  if (changed) return "按分组和 UUID 读到这条事实，目前仍有效。依据或来源和草稿快照不一样。";
  return "按分组和 UUID 读到这条事实，目前仍有效，依据与草稿快照一致。";
}

function evidenceFromSnapshot(snapshot: TaskCitationSnapshot, now: Date): CitationEvidence {
  const temporal = temporalPhase(snapshot.validAt, snapshot.invalidAt, now);
  return {
    fact: snapshot.fact,
    name: snapshot.name,
    validAt: snapshot.validAt,
    invalidAt: snapshot.invalidAt,
    episodeUuids: [...snapshot.episodeUuids],
    temporal,
    temporalLabel: TEMPORAL_LABEL[temporal],
  };
}

function evidenceFromFact(fact: CitationFactView, now: Date): CitationEvidence {
  const temporal = temporalPhase(fact.validAt, fact.invalidAt, now);
  return {
    fact: fact.fact,
    name: fact.name,
    validAt: fact.validAt,
    invalidAt: fact.invalidAt,
    episodeUuids: dedupeUuids(fact.episodeUuids),
    temporal,
    temporalLabel: TEMPORAL_LABEL[temporal],
  };
}

function sourceRows(groupId: string, uuids: string[], sources: CitationKnownSource[]): CitationSourceRow[] {
  const known = new Map(sources.filter((source) => source.groupId === groupId).map((source) => [source.uuid, source]));
  return dedupeUuids(uuids).map((uuid) => {
    const source = known.get(uuid);
    if (!source) {
      return {
        uuid,
        content: null,
        name: null,
        sourceDescription: null,
        createdAt: null,
        missingNote: CITATION_SOURCE_MISSING_NOTE,
      };
    }
    const empty = source.content.trim() === "";
    return {
      uuid,
      content: source.content,
      name: source.name,
      sourceDescription: source.sourceDescription,
      createdAt: source.createdAt,
      missingNote: empty ? CITATION_SOURCE_EMPTY_NOTE : null,
    };
  });
}

function summarize(items: CitationCheckItem[]): CitationCheckSummary {
  const summary: CitationCheckSummary = { current: 0, expired: 0, historical: 0, unverifiable: 0 };
  for (const item of items) summary[item.bucket] += 1;
  return summary;
}

function sameSnapshot(left: TaskCitationSnapshot, right: TaskCitationSnapshot): boolean {
  return (
    left.groupId === right.groupId &&
    left.factUuid === right.factUuid &&
    left.fact === right.fact &&
    left.name === right.name &&
    sameInstant(left.validAt, right.validAt) &&
    sameInstant(left.invalidAt, right.invalidAt) &&
    sameUuidSet(left.episodeUuids, right.episodeUuids) &&
    left.historicalBackground === right.historicalBackground
  );
}

function sameInstant(left: string | null, right: string | null): boolean {
  return stamp(left) === stamp(right);
}

function stamp(value: string | null): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const time = Date.parse(trimmed);
  if (Number.isNaN(time)) return trimmed;
  return new Date(time).toISOString();
}

function sameUuidSet(left: string[], right: string[]): boolean {
  const a = dedupeUuids(left).slice().sort();
  const b = dedupeUuids(right).slice().sort();
  return a.length === b.length && a.every((uuid, index) => uuid === b[index]);
}

function dedupeUuids(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const uuid = value.trim();
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    out.push(uuid);
  }
  return out;
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string") throw new SettingsError(`${field}不能是空的`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\r\n]/.test(trimmed)) throw new SettingsError(`${field}不合法`);
  if (redact(trimmed) !== trimmed) throw new SettingsError(`${field}看起来像密钥，已拒绝`);
  return trimmed;
}

function optionalText(value: unknown, field: string, max: number): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new SettingsError(`${field}必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new SettingsError(`${field}过长`);
  return trimmed;
}

function optionalStamp(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new SettingsError("有效期必须是字符串");
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 80 || redact(trimmed) !== trimmed) throw new SettingsError("有效期不合法");
  return trimmed;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
