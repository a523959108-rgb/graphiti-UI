import { normalizeGroupId } from "./args.js";
import { isSubmissionId, receiptStatusLabel } from "./receipt.js";
import type { ReceiptStatus, WriteReceipt } from "./receipt.js";
import type { ConsoleMode, MemoryFact } from "./types.js";
import type { CodyncImportRecord } from "./codync.js";

/**
 * 任务导入、回执和事实只按精确标识对齐。
 * 任务加分组决定提交标识，回执上的片段标识决定事实。名称、Bot 名和正文都不认领。
 */

export type CodyncReceiptLinkState =
  | "linked"
  | "received"
  | "pending-index"
  | "unconfirmed"
  | "unlinked"
  | "legacy"
  | "unreadable"
  | "absent";

export interface CodyncLinkedFact {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  episodeUuid: string;
}

export interface CodyncReceiptLink {
  botId: string;
  taskId: string;
  groupId: string;
  submissionId: string;
  receiptStatus: ReceiptStatus | null;
  statusLabel: string;
  mode: ConsoleMode | null;
  state: CodyncReceiptLinkState;
  note: string;
  checkAvailable: boolean;
  episodeUuid: string | null;
  episodeName: string | null;
  facts: CodyncLinkedFact[];
}

export interface CodyncReceiptLinkInput {
  record: CodyncImportRecord;
  receipt: WriteReceipt | null;
  facts?: readonly MemoryFact[];
  /** 按片段标识读取事实失败时的说明。空串表示这次读取没有报错。 */
  factReadNote?: string;
}

const RECEIVED_LIVE =
  "Graphiti 已接收这条写入，事实待索引。这条回执还没有片段标识，不能列出事实。";
const RECEIVED_SAMPLE =
  "这条写入留在样例内存，回执仍是已入队。还没有片段标识，事实待索引，不能列出事实。";
const PENDING_INDEX = "已对上片段，事实仍待索引。还没有带这个片段标识的事实。";
const UNCONFIRMED = "尚未确认是否已经入队。核对只按提交标识查找片段，不会再次写入。";
const UNLINKED = "已找到对应片段，但还没有带这个片段标识的事实。";
const LEGACY = "这是较早的回执，没有片段标识，不能据此列出事实。";
const LINKED = "这些事实带有这条回执的片段标识。";
const ABSENT = "没有这一任务在这一分组的回执。";

export function presentCodyncReceiptLink(input: CodyncReceiptLinkInput): CodyncReceiptLink {
  const record = input.record;
  const groupId = normalizeGroupId(record.groupId);
  const submissionId = record.submissionId.toLowerCase();
  const base = {
    botId: record.botId,
    taskId: record.taskId,
    groupId,
    submissionId,
  };
  const receipt = matchedReceipt(input.receipt, submissionId, groupId);
  if (!receipt) {
    return {
      ...base,
      receiptStatus: null,
      statusLabel: "",
      mode: null,
      state: "absent",
      note: ABSENT,
      checkAvailable: false,
      episodeUuid: null,
      episodeName: null,
      facts: [],
    };
  }
  const episodeUuid = receipt.episodeUuid?.trim() || null;
  const facts = episodeUuid ? linkedFacts(input.facts ?? [], episodeUuid, groupId) : [];
  const readNote = episodeUuid ? (input.factReadNote ?? "").trim() : "";
  const statusLabel = receiptStatusLabel(receipt.status);
  const shared = {
    ...base,
    receiptStatus: receipt.status,
    statusLabel,
    mode: receipt.mode,
    episodeUuid,
    episodeName: episodeUuid ? receipt.episodeName : null,
  };
  if (facts.length > 0) {
    return {
      ...shared,
      state: "linked",
      note: readNote ? `${LINKED}${readNote}` : LINKED,
      checkAvailable: false,
      facts,
    };
  }
  if (readNote) {
    const suffix = readNote.endsWith("。") ? "" : "。";
    return {
      ...shared,
      state: "unreadable",
      note: `${readNote}${suffix}不能把这次失败当成没有事实。`,
      checkAvailable: true,
      facts: [],
    };
  }
  if (receipt.status === "unconfirmed") {
    return { ...shared, state: "unconfirmed", note: UNCONFIRMED, checkAvailable: true, facts: [] };
  }
  if (receipt.status === "queued" && !episodeUuid) {
    return {
      ...shared,
      state: "received",
      note: receipt.mode === "sample" ? RECEIVED_SAMPLE : RECEIVED_LIVE,
      checkAvailable: true,
      facts: [],
    };
  }
  if (receipt.status === "queued" && episodeUuid) {
    return { ...shared, state: "pending-index", note: PENDING_INDEX, checkAvailable: true, facts: [] };
  }
  if (receipt.status === "matched" && episodeUuid) {
    return { ...shared, state: "unlinked", note: UNLINKED, checkAvailable: true, facts: [] };
  }
  return { ...shared, state: "legacy", note: LEGACY, checkAvailable: true, facts: [] };
}

/** 回执回到原任务：提交标识和分组必须同时命中，且只能有一条。 */
export function codyncTaskForReceipt(
  imports: readonly CodyncImportRecord[],
  submissionId: string,
  groupId: string,
): CodyncImportRecord | null {
  if (!isSubmissionId(submissionId)) return null;
  let normalized = "";
  try {
    normalized = normalizeGroupId(groupId);
  } catch {
    return null;
  }
  const id = submissionId.toLowerCase();
  const hits = imports.filter((item) => item.submissionId === id && sameGroup(item.groupId, normalized));
  if (hits.length !== 1) return null;
  return hits[0] ?? null;
}

function matchedReceipt(
  receipt: WriteReceipt | null,
  submissionId: string,
  groupId: string,
): WriteReceipt | null {
  if (!receipt) return null;
  if (receipt.submissionId.toLowerCase() !== submissionId) return null;
  if (!sameGroup(receipt.groupId, groupId)) return null;
  return receipt;
}

function linkedFacts(facts: readonly MemoryFact[], episodeUuid: string, groupId: string): CodyncLinkedFact[] {
  const seen = new Set<string>();
  const linked: CodyncLinkedFact[] = [];
  for (const fact of facts) {
    const uuid = fact.uuid.trim();
    if (!uuid || seen.has(uuid)) continue;
    if (!fact.episodes.includes(episodeUuid)) continue;
    if (!sameGroup(fact.group_id, groupId)) continue;
    seen.add(uuid);
    linked.push({
      uuid,
      name: fact.name,
      fact: fact.fact,
      groupId,
      episodeUuid,
    });
  }
  return linked;
}

function sameGroup(left: string, right: string): boolean {
  try {
    return normalizeGroupId(left) === normalizeGroupId(right);
  } catch {
    return false;
  }
}
