import { SettingsError } from "./errors.js";
import { normalizeGroupId } from "./args.js";
import { redact } from "./redact.js";
import { temporalPhase, TEMPORAL_LABEL } from "./temporal.js";
import type { TemporalPhase } from "./temporal.js";
import {
  normalizeSource,
  presentReceipt,
  type OriginalFactSnapshot,
  type WriteReceipt,
} from "./receipt.js";
import type { MemoryEpisode, MemoryFact } from "./types.js";

export interface CorrectionDraftInput {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  source?: string;
  sourceDescription?: string;
  validAt?: string | null;
  invalidAt?: string | null;
}

export interface CorrectionDraft {
  name: string;
  body: string;
  groupId: string;
  source: "text" | "json" | "message";
  sourceDescription: string;
  original: OriginalFactSnapshot;
}

export interface ComparisonFact {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  source: string | null;
  sourceDescription: string | null;
  validAt: string | null;
  invalidAt: string | null;
  temporal: TemporalPhase;
  temporalLabel: string;
  fresh: boolean;
}

export interface ComparisonMatch {
  episodeUuid: string;
  episodeName: string | null;
  contentExcerpt: string | null;
  source: string | null;
  sourceDescription: string | null;
  createdAt: string | null;
  inReadWindow: boolean;
  facts: ComparisonFact[];
}

export interface ComparisonView {
  submissionId: string;
  groupId: string;
  submittedAt: string;
  status: WriteReceipt["status"];
  statusLabel: string;
  kind: WriteReceipt["kind"];
  mode: WriteReceipt["mode"];
  original: ComparisonFact | null;
  matched: ComparisonMatch | null;
  note: string;
}

export const COMPARISON_NOTE =
  "左边是更正前记下的事实，右边是这条回执按提交标识关联到的片段，以及由该片段抽出的结果。请核对旧事实是否已失效。更正只通过 add_memory 再提交一条记忆，不会删除或覆盖。";

const WRITE_NOTE = "这条回执按提交标识关联片段。名称相同不会被当成同一条。";

/** 发起更正时带入原事实、分组和来源。正文可再编辑，提交仍走 add_memory。 */
export function buildCorrectionDraft(input: CorrectionDraftInput): CorrectionDraft {
  const uuid = input.uuid.trim();
  if (!uuid) throw new SettingsError("原事实缺少 UUID");
  const fact = input.fact.trim();
  if (!fact) throw new SettingsError("原事实不能是空的");
  const source = normalizeSource(input.source?.trim() ? input.source : "text");
  const groupId = normalizeGroupId(input.groupId);
  const name = input.name.trim().slice(0, 200) || "更正";
  const sourceDescription = (input.sourceDescription ?? "").trim().slice(0, 300);
  const original: OriginalFactSnapshot = {
    uuid,
    name: redact(name).slice(0, 200),
    fact: redact(fact).slice(0, 2000),
    groupId,
    source,
    sourceDescription: redact(sourceDescription).slice(0, 300),
    validAt: timeOrNull(input.validAt),
    invalidAt: timeOrNull(input.invalidAt),
  };
  return {
    name: original.name || "更正",
    body: original.fact,
    groupId,
    source,
    sourceDescription: original.sourceDescription,
    original,
  };
}

export function buildComparison(input: {
  receipt: WriteReceipt;
  refreshedOriginal?: MemoryFact | null;
  episode?: MemoryEpisode | null;
  relatedFacts?: MemoryFact[];
  now: Date;
  provenanceNote?: string;
}): ComparisonView {
  const receipt = input.receipt;
  const presented = presentReceipt(receipt);
  const original = receipt.original
    ? factFromOriginal(receipt.original, input.refreshedOriginal ?? null, input.now)
    : null;
  const matched = receipt.episodeUuid
    ? {
        episodeUuid: receipt.episodeUuid,
        episodeName: input.episode ? clip(input.episode.name, 200) : receipt.episodeName,
        contentExcerpt: input.episode ? clip(input.episode.content, 240) : null,
        source: input.episode ? input.episode.source : null,
        sourceDescription: input.episode ? clip(input.episode.source_description, 300) : null,
        createdAt: input.episode?.created_at ?? null,
        inReadWindow: Boolean(input.episode),
        facts: (input.relatedFacts ?? []).map((fact) => factView(fact, input.now, true)),
      }
    : null;
  const extra = input.provenanceNote?.trim() ? input.provenanceNote.trim() : "";
  const base = receipt.kind === "correction" ? COMPARISON_NOTE : WRITE_NOTE;
  return {
    submissionId: presented.submissionId,
    groupId: presented.groupId,
    submittedAt: presented.submittedAt,
    status: presented.status,
    statusLabel: presented.statusLabel,
    kind: presented.kind,
    mode: presented.mode,
    original,
    matched,
    note: extra ? `${base}${extra}` : base,
  };
}

function factFromOriginal(
  snapshot: OriginalFactSnapshot,
  refreshed: MemoryFact | null,
  now: Date,
): ComparisonFact {
  if (refreshed && refreshed.uuid === snapshot.uuid) {
    const view = factView(refreshed, now, true);
    return {
      ...view,
      source: snapshot.source,
      sourceDescription: snapshot.sourceDescription,
    };
  }
  const temporal = temporalPhase(snapshot.validAt, snapshot.invalidAt, now);
  return {
    uuid: snapshot.uuid,
    name: snapshot.name,
    fact: snapshot.fact,
    groupId: snapshot.groupId,
    source: snapshot.source,
    sourceDescription: snapshot.sourceDescription,
    validAt: snapshot.validAt,
    invalidAt: snapshot.invalidAt,
    temporal,
    temporalLabel: TEMPORAL_LABEL[temporal],
    fresh: false,
  };
}

function factView(fact: MemoryFact, now: Date, fresh: boolean): ComparisonFact {
  const temporal = temporalPhase(fact.valid_at, fact.invalid_at, now);
  return {
    uuid: fact.uuid,
    name: clip(fact.name, 200),
    fact: clip(fact.fact, 2000),
    groupId: fact.group_id,
    source: null,
    sourceDescription: null,
    validAt: fact.valid_at,
    invalidAt: fact.invalid_at,
    temporal,
    temporalLabel: TEMPORAL_LABEL[temporal],
    fresh,
  };
}

function timeOrNull(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  if (Number.isNaN(Date.parse(value))) return null;
  return value;
}

function clip(value: string, max: number): string {
  return redact(value).replace(/\s+/g, " ").trim().slice(0, max);
}
