import type { ComparisonView, OriginalFactSnapshot, PublicReceipt } from "@graphiti-ui/domain";
import { ApiError } from "../api";

export interface MemorySubmitPayload {
  name: string;
  body: string;
  groupId: string;
  source: string;
  sourceDescription: string;
  referenceTime?: string;
  correction?: OriginalFactSnapshot | null;
}

export interface MemorySubmitResult {
  outcome: "queued" | "unconfirmed";
  message: string;
  receipt: PublicReceipt | null;
  resubmitted: false;
}

/** 只发一次。超时回执由服务端留下，这里不会自动再提交。 */
export async function submitMemory(payload: MemorySubmitPayload): Promise<MemorySubmitResult> {
  const response = await fetch("/api/memory", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await readObject(response);
  if (response.status === 504 && body.unconfirmed === true) {
    return {
      outcome: "unconfirmed",
      message: text(body.message) || text(body.error) || "请求超时，尚未确认是否入队。",
      receipt: asReceipt(body.receipt),
      resubmitted: false,
    };
  }
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  return {
    outcome: "queued",
    message: text(body.message),
    receipt: asReceipt(body.receipt),
    resubmitted: false,
  };
}

export async function loadReceipts(): Promise<PublicReceipt[]> {
  const response = await fetch("/api/receipts", { headers: { accept: "application/json" } });
  const body = await readObject(response);
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  return Array.isArray(body.receipts) ? body.receipts.filter(isReceipt) : [];
}

export const RECEIPT_HISTORY_PAGE_SIZE = 10;

export interface ReceiptHistoryQuery {
  groupId: string;
  status?: string;
  kind?: string;
  query?: string;
  limit?: number;
  cursor?: string | null;
}

export interface ReceiptHistoryPage {
  mode: "sample" | "live";
  groupId: string;
  receipts: PublicReceipt[];
  total: number;
  limit: number;
  nextCursor: string | null;
}

/** 回执历史正在看的连接模式和分组。模式还没读到时不发详情和溯源。 */
export interface ReceiptScope {
  mode: "sample" | "live" | null;
  groupId: string;
}

export function receiptListInScope(
  page: Pick<ReceiptHistoryPage, "mode" | "groupId">,
  scope: ReceiptScope,
): boolean {
  return scope.mode != null && page.mode === scope.mode && page.groupId === scope.groupId;
}

/**
 * 只有当前这一页里的提交才读详情。
 * 分组或模式刚切换、列表还是上一范围或是空的时，返回 null，避免用旧编号打到新范围。
 */
export function receiptDetailRequestId(
  page: Pick<ReceiptHistoryPage, "mode" | "groupId" | "receipts"> | null,
  selectedId: string | null,
  scope: ReceiptScope,
): string | null {
  if (!selectedId || !page || !receiptListInScope(page, scope)) return null;
  return page.receipts.some((item) => item.submissionId === selectedId) ? selectedId : null;
}

/** 溯源只跟着已经落在当前模式和分组里的详情走。 */
export function receiptTraceTarget(
  detail: Pick<PublicReceipt, "mode" | "groupId" | "submissionId" | "episodeUuid"> | null,
  selectedId: string | null,
  scope: ReceiptScope,
): { groupId: string; episodeUuid: string } | null {
  if (!detail?.episodeUuid || detail.submissionId !== selectedId) return null;
  if (scope.mode == null || detail.mode !== scope.mode || detail.groupId !== scope.groupId) return null;
  return { groupId: detail.groupId, episodeUuid: detail.episodeUuid };
}

/** 范围已经变过的响应不能再写回界面。切回原分组也算一次新的请求。 */
export function receiptResponseCurrent(requestId: number, currentId: number): boolean {
  return requestId === currentId;
}

/** 历史列表始终带上分组。搜索词只在这个分组里匹配名称或提交标识。 */
export function receiptHistoryPath(input: ReceiptHistoryQuery): string {
  const params = new URLSearchParams();
  params.set("groupId", input.groupId);
  if (input.status) params.set("status", input.status);
  if (input.kind) params.set("kind", input.kind);
  if (input.query) params.set("q", input.query);
  if (input.limit) params.set("limit", String(input.limit));
  if (input.cursor) params.set("cursor", input.cursor);
  return `/api/receipts?${params.toString()}`;
}

export function receiptDetailPath(submissionId: string, groupId: string): string {
  const params = new URLSearchParams();
  params.set("groupId", groupId);
  return `/api/receipts/${encodeURIComponent(submissionId)}?${params.toString()}`;
}

export function receiptCheckPath(submissionId: string, groupId?: string): string {
  const base = `/api/receipts/${encodeURIComponent(submissionId)}/check`;
  if (!groupId) return base;
  const params = new URLSearchParams();
  params.set("groupId", groupId);
  return `${base}?${params.toString()}`;
}

export async function loadReceiptHistory(input: ReceiptHistoryQuery): Promise<ReceiptHistoryPage> {
  const response = await fetch(receiptHistoryPath({ ...input, limit: input.limit ?? RECEIPT_HISTORY_PAGE_SIZE }), {
    headers: { accept: "application/json" },
  });
  const body = await readObject(response);
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  return asHistory(body);
}

export async function loadReceiptDetail(submissionId: string, groupId: string): Promise<PublicReceipt> {
  const response = await fetch(receiptDetailPath(submissionId, groupId), { headers: { accept: "application/json" } });
  const body = await readObject(response);
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const receipt = asReceipt(body.receipt);
  if (!receipt) throw new ApiError("没有这条回执");
  return receipt;
}

export async function checkReceipt(
  submissionId: string,
  groupId?: string,
): Promise<{ receipt: PublicReceipt; resubmitted: boolean }> {
  const response = await fetch(receiptCheckPath(submissionId, groupId), {
    method: "POST",
    headers: { accept: "application/json" },
  });
  const body = await readObject(response);
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  const receipt = asReceipt(body.receipt);
  if (!receipt) throw new ApiError("没有这条回执");
  return { receipt, resubmitted: body.resubmitted === true };
}

export async function loadComparison(submissionId: string): Promise<ComparisonView> {
  const response = await fetch(`/api/receipts/${encodeURIComponent(submissionId)}/comparison`, {
    headers: { accept: "application/json" },
  });
  const body = await readObject(response);
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  return body as unknown as ComparisonView;
}

async function readObject(response: Response): Promise<Record<string, unknown>> {
  const value = (await response.json().catch(() => ({}))) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isReceipt(value: unknown): value is PublicReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { submissionId?: unknown; status?: unknown };
  return typeof record.submissionId === "string" && typeof record.status === "string";
}

function asReceipt(value: unknown): PublicReceipt | null {
  return isReceipt(value) ? value : null;
}

function asHistory(value: Record<string, unknown>): ReceiptHistoryPage {
  if (value.mode !== "sample" && value.mode !== "live") throw new ApiError("回执历史响应不完整");
  if (typeof value.groupId !== "string" || !Array.isArray(value.receipts)) throw new ApiError("回执历史响应不完整");
  return {
    mode: value.mode,
    groupId: value.groupId,
    receipts: value.receipts.filter(isReceipt),
    total: typeof value.total === "number" ? value.total : value.receipts.length,
    limit: typeof value.limit === "number" ? value.limit : value.receipts.length,
    nextCursor: typeof value.nextCursor === "string" && value.nextCursor ? value.nextCursor : null,
  };
}
