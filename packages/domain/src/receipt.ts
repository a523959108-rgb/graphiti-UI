import { SettingsError } from "./errors.js";
import { McpCallError } from "./errors.js";
import { normalizeGroupId } from "./args.js";
import { redact } from "./redact.js";
import type { ConsoleMode } from "./types.js";

/** 写入回执只有这三种状态。名称相同不会单独把状态推进到「已找到对应片段」。 */
export type ReceiptStatus = "queued" | "matched" | "unconfirmed";

export const RECEIPT_STATUS_LABEL: Record<ReceiptStatus, string> = {
  queued: "已入队",
  matched: "已找到对应片段",
  unconfirmed: "暂未确认",
};

export const CHECK_SUBMISSION_LABEL = "查一下是否已提交";

export type WriteFailure = "unconfirmed" | "rejected";

export interface OriginalFactSnapshot {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  source: "text" | "json" | "message";
  sourceDescription: string;
  validAt: string | null;
  invalidAt: string | null;
}

export interface WriteReceipt {
  submissionId: string;
  name: string;
  groupId: string;
  submittedAt: string;
  status: ReceiptStatus;
  source: "text" | "json" | "message";
  sourceDescription: string;
  bodyExcerpt: string;
  episodeUuid: string | null;
  episodeName: string | null;
  kind: "write" | "correction";
  original: OriginalFactSnapshot | null;
  mode: ConsoleMode;
}

export interface PublicReceipt extends WriteReceipt {
  statusLabel: string;
}

/** 用来核对的片段。只读取提交标识、分组和片段 UUID，不按名称认领。 */
export interface EpisodeCandidate {
  uuid: string;
  name: string;
  content: string;
  group_id: string;
  source_description: string;
}

export interface RecordReceiptInput {
  submissionId: string;
  name: string;
  groupId: string;
  source: string;
  sourceDescription: string;
  body: string;
  status: "queued" | "unconfirmed";
  kind: "write" | "correction";
  original: OriginalFactSnapshot | null;
  mode: ConsoleMode;
  submittedAt?: string;
}

const SUBMISSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isSubmissionId(value: string): boolean {
  return SUBMISSION_ID.test(value);
}

export function submissionMarker(submissionId: string): string {
  if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
  return `submission:${submissionId.toLowerCase()}`;
}

/**
 * 把提交标识放在来源说明开头，避免后续 300 字截断把标识切掉。
 * 两条同名记忆因此仍能分开追踪。
 */
export function stampSourceDescription(sourceDescription: string, submissionId: string): string {
  const marker = submissionMarker(submissionId);
  const base = sourceDescription.trim().replace(/\s+/g, " ");
  if (!base) return marker;
  const room = 300 - marker.length - 1;
  const kept = room > 0 ? base.slice(0, room) : "";
  return kept ? `${marker} ${kept}` : marker;
}

export function textCarriesSubmission(text: string, submissionId: string): boolean {
  if (!isSubmissionId(submissionId)) return false;
  const marker = submissionMarker(submissionId);
  const haystack = text.toLowerCase();
  let from = 0;
  while (from < haystack.length) {
    const at = haystack.indexOf(marker, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : (haystack[at - 1] ?? "");
    const after = haystack[at + marker.length] ?? "";
    if (!isMarkerNeighbor(before) && !isMarkerNeighbor(after)) return true;
    from = at + marker.length;
  }
  return false;
}

function isMarkerNeighbor(char: string): boolean {
  return /[a-z0-9-]/i.test(char);
}

/**
 * 可靠匹配：同一分组里恰好一个片段带有该提交标识。
 * 只靠名称、或同一标识出现在多条片段上，都不升级。
 */
export function matchReceiptEpisode(
  receipt: Pick<WriteReceipt, "submissionId" | "groupId">,
  episodes: EpisodeCandidate[],
): EpisodeCandidate | null {
  const hits = new Map<string, EpisodeCandidate>();
  for (const episode of episodes) {
    if (!episode.uuid || episode.group_id !== receipt.groupId) continue;
    const haystack = `${episode.source_description}\n${episode.content}`;
    if (!textCarriesSubmission(haystack, receipt.submissionId)) continue;
    hits.set(episode.uuid, episode);
  }
  if (hits.size !== 1) return null;
  return [...hits.values()][0] ?? null;
}

/**
 * 传输超时才是「暂未确认」：请求可能已经进了队列。
 * MCP 已经返回的错误（包括工具结果里的非空 error）是明确失败，不能当成入队。
 */
export function isSubmitTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof McpCallError) return false;
  const name = "name" in error ? String((error as { name?: unknown }).name ?? "") : "";
  if (name === "TimeoutError") return true;
  const message = error instanceof Error ? error.message : "";
  return name === "AbortError" && /timeout/i.test(message);
}

export function classifyWriteError(error: unknown): WriteFailure {
  return isSubmitTimeout(error) ? "unconfirmed" : "rejected";
}

export function receiptStatusLabel(status: ReceiptStatus): string {
  return RECEIPT_STATUS_LABEL[status];
}

export function presentReceipt(receipt: WriteReceipt): PublicReceipt {
  const copy = cloneReceipt(receipt);
  return { ...copy, statusLabel: RECEIPT_STATUS_LABEL[copy.status] };
}

export class ReceiptBook {
  private items: WriteReceipt[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  list(): WriteReceipt[] {
    return this.items.map(cloneReceipt);
  }

  get(submissionId: string): WriteReceipt | null {
    const found = this.items.find((item) => item.submissionId === submissionId);
    return found ? cloneReceipt(found) : null;
  }

  record(input: RecordReceiptInput): WriteReceipt {
    if (!isSubmissionId(input.submissionId)) throw new SettingsError("提交标识不合法");
    if (this.items.some((item) => item.submissionId === input.submissionId)) {
      throw new SettingsError("提交标识重复");
    }
    if (input.status !== "queued" && input.status !== "unconfirmed") {
      throw new SettingsError("新回执只能是已入队或暂未确认");
    }
    const source = normalizeSource(input.source);
    const submittedAt = input.submittedAt ?? this.now().toISOString();
    const receipt: WriteReceipt = {
      submissionId: input.submissionId.toLowerCase(),
      name: clip(input.name, 200),
      groupId: normalizeGroupId(input.groupId),
      submittedAt,
      status: input.status,
      source,
      sourceDescription: clip(input.sourceDescription, 300),
      bodyExcerpt: clip(input.body, 240),
      episodeUuid: null,
      episodeName: null,
      kind: input.kind,
      original: input.original ? sanitizeOriginal(input.original) : null,
      mode: input.mode,
    };
    this.items.unshift(receipt);
    return cloneReceipt(receipt);
  }

  /**
   * 只读核对。找不到可靠片段时保持原状态，不会改成另一条提交，也不会产生新回执。
   * 已经匹配过的回执，如果这次窗口里暂时看不到片段，也不降级。
   */
  reconcile(
    submissionId: string,
    episodes: EpisodeCandidate[],
  ): { receipt: WriteReceipt; upgraded: boolean } {
    const index = this.items.findIndex((item) => item.submissionId === submissionId);
    if (index < 0) throw new SettingsError("没有这条回执");
    const current = this.items[index];
    if (!current) throw new SettingsError("没有这条回执");
    const hit = matchReceiptEpisode(current, episodes);
    if (!hit) return { receipt: cloneReceipt(current), upgraded: false };
    const already = current.status === "matched" && current.episodeUuid === hit.uuid;
    const next: WriteReceipt = {
      ...current,
      status: "matched",
      episodeUuid: hit.uuid,
      episodeName: clip(hit.name, 200),
    };
    this.items[index] = next;
    return { receipt: cloneReceipt(next), upgraded: !already };
  }

  replaceAll(items: WriteReceipt[]): void {
    this.items = items.map(cloneReceipt);
  }
}

export function normalizeSource(source: string): "text" | "json" | "message" {
  if (source === "text" || source === "json" || source === "message") return source;
  throw new SettingsError("来源类型只能是 text、json 或 message");
}

function sanitizeOriginal(original: OriginalFactSnapshot): OriginalFactSnapshot {
  return {
    uuid: original.uuid.trim(),
    name: clip(original.name, 200),
    fact: clip(original.fact, 2000),
    groupId: normalizeGroupId(original.groupId),
    source: normalizeSource(original.source),
    sourceDescription: clip(original.sourceDescription, 300),
    validAt: original.validAt,
    invalidAt: original.invalidAt,
  };
}

function clip(value: string, max: number): string {
  return redact(value).replace(/\s+/g, " ").trim().slice(0, max);
}

function cloneReceipt(receipt: WriteReceipt): WriteReceipt {
  return {
    ...receipt,
    original: receipt.original ? { ...receipt.original } : null,
  };
}
