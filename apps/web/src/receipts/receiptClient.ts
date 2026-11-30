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

export async function checkReceipt(submissionId: string): Promise<{ receipt: PublicReceipt; resubmitted: boolean }> {
  const response = await fetch(`/api/receipts/${encodeURIComponent(submissionId)}/check`, {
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
