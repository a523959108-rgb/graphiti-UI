import {
  CODYNC_BATCH_RECOVERY_STORAGE_KEY,
  CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE,
  CODYNC_BATCH_RECOVERY_WRITING_MESSAGE,
  parseCodyncImports,
  RECEIPT_STATUS_LABEL,
  isSubmissionId,
  type CodyncBatchRecoveryOutcome,
  type CodyncBatchRecoveryRecord,
  type CodyncBatchRecoveryStore,
  type CodyncBatchStoredReceipt,
  type PublicReceipt,
  type ReceiptStatus,
} from "@graphiti-ui/domain";
import type { CodyncBatchRow } from "./codyncClient";

/** 恢复批量进度时只读这两条已有接口，不新开写入。 */
export const CODYNC_IMPORTS_READ_PATH = "/api/codync/imports";
export const CODYNC_RECEIPTS_READ_PATH = "/api/receipts";

export function createCodyncBatchRecoveryStore(
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null,
): { store: CodyncBatchRecoveryStore; persistent: boolean } {
  let memory: string | null = null;
  let persistent = storage !== null;
  return {
    persistent,
    store: {
      read: () => {
        if (!persistent || !storage) return memory;
        try {
          return storage.getItem(CODYNC_BATCH_RECOVERY_STORAGE_KEY);
        } catch {
          persistent = false;
          return memory;
        }
      },
      write: (serialized) => {
        memory = serialized;
        if (!persistent || !storage) return;
        try {
          storage.setItem(CODYNC_BATCH_RECOVERY_STORAGE_KEY, serialized);
        } catch {
          persistent = false;
        }
      },
    },
  };
}

export function browserCodyncBatchRecoveryStore(): { store: CodyncBatchRecoveryStore; persistent: boolean } {
  try {
    const storage = window.localStorage;
    storage.getItem(CODYNC_BATCH_RECOVERY_STORAGE_KEY);
    return createCodyncBatchRecoveryStore(storage);
  } catch {
    return createCodyncBatchRecoveryStore(null);
  }
}

export async function loadCodyncBatchEvidence(
  fetchImpl: typeof fetch = fetch,
): Promise<{ imports: ReturnType<typeof parseCodyncImports>; receipts: CodyncBatchStoredReceipt[] }> {
  let importsResponse: Response;
  let receiptsResponse: Response;
  try {
    importsResponse = await fetchImpl(CODYNC_IMPORTS_READ_PATH, { method: "GET", headers: { accept: "application/json" } });
    receiptsResponse = await fetchImpl(CODYNC_RECEIPTS_READ_PATH, { method: "GET", headers: { accept: "application/json" } });
  } catch {
    throw new Error(CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE);
  }
  if (!importsResponse.ok || !receiptsResponse.ok) throw new Error(CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE);
  const importsBody = await readObject(importsResponse);
  const receiptsBody = await readObject(receiptsResponse);
  let imports: ReturnType<typeof parseCodyncImports>;
  try {
    imports = parseCodyncImports(importsBody);
  } catch {
    throw new Error(CODYNC_BATCH_RECOVERY_UNAVAILABLE_MESSAGE);
  }
  const receipts = Array.isArray(receiptsBody.receipts)
    ? receiptsBody.receipts.map(asStoredReceipt).filter((item) => item !== null)
    : [];
  return { imports, receipts };
}

export function recoveryOutcomeFromRow(row: CodyncBatchRow): CodyncBatchRecoveryOutcome {
  return {
    botId: row.botId,
    taskId: row.taskId,
    name: row.name,
    outcome: row.outcome,
    retryable: row.retryable,
    reconcile: row.reconcile,
    permissionRevoked: row.permissionRevoked,
    duplicate: row.duplicate,
    message: row.message,
    error: row.error,
    checkHint: row.checkHint,
    submissionId: row.receipt?.submissionId || row.import?.submissionId || "",
    receiptStatus: row.receipt?.status ?? null,
    statusLabel: row.receipt?.statusLabel ?? "",
  };
}

/** 把恢复记录收成现有批量行。没有提交标识的进行中条目不能重试。 */
export function codyncBatchRowsFromRecovery(record: CodyncBatchRecoveryRecord): CodyncBatchRow[] {
  return record.items.map((item) => {
    const writing = item.progress === "writing";
    const outcome = item.outcome ?? "unconfirmed";
    const submissionId = item.submissionId;
    const status: ReceiptStatus | null = item.receiptStatus;
    return {
      botId: item.botId,
      taskId: item.taskId,
      name: item.name,
      outcome,
      retryable: writing ? false : item.retryable,
      reconcile: Boolean(submissionId) && item.reconcile,
      permissionRevoked: item.permissionRevoked,
      status: outcome === "failed" ? (item.permissionRevoked ? 403 : 400) : outcome === "unconfirmed" ? 504 : 200,
      duplicate: item.duplicate,
      unconfirmed: outcome === "unconfirmed",
      message: item.message || (writing ? CODYNC_BATCH_RECOVERY_WRITING_MESSAGE : ""),
      error: item.error,
      checkHint: item.checkHint,
      receipt: submissionId && status ? displayReceipt(record, item, submissionId, status) : null,
      import: submissionId
        ? {
            botId: item.botId,
            taskId: item.taskId,
            botName: "",
            completedAt: "",
            groupId: record.groupId,
            submissionId,
            title: item.name,
          }
        : null,
    };
  });
}

export function receiptCheckFromPublic(receipt: PublicReceipt): {
  submissionId: string;
  status: ReceiptStatus;
  statusLabel: string;
  groupId: string;
  mode: "live" | "sample";
} | null {
  if (!isSubmissionId(receipt.submissionId)) return null;
  if (receipt.mode !== "live" && receipt.mode !== "sample") return null;
  if (receipt.status !== "queued" && receipt.status !== "matched" && receipt.status !== "unconfirmed") return null;
  return {
    submissionId: receipt.submissionId.toLowerCase(),
    status: receipt.status,
    statusLabel: receipt.statusLabel,
    groupId: receipt.groupId,
    mode: receipt.mode,
  };
}

function displayReceipt(
  record: CodyncBatchRecoveryRecord,
  item: CodyncBatchRecoveryRecord["items"][number],
  submissionId: string,
  status: ReceiptStatus,
): PublicReceipt {
  return {
    submissionId,
    name: item.name,
    groupId: record.groupId,
    submittedAt: record.updatedAt,
    status,
    source: "text",
    sourceDescription: "",
    bodyExcerpt: "",
    episodeUuid: null,
    episodeName: null,
    kind: "write",
    original: null,
    mode: record.mode,
    statusLabel: item.statusLabel || RECEIPT_STATUS_LABEL[status],
  };
}

function asStoredReceipt(value: unknown): CodyncBatchStoredReceipt | null {
  const row = asRecord(value);
  const submissionId = text(row.submissionId).toLowerCase();
  if (!isSubmissionId(submissionId)) return null;
  const status = row.status;
  if (status !== "queued" && status !== "matched" && status !== "unconfirmed") return null;
  if (row.mode !== "live" && row.mode !== "sample") return null;
  const groupId = text(row.groupId);
  if (!groupId) return null;
  return {
    submissionId,
    groupId,
    mode: row.mode,
    status,
    statusLabel: text(row.statusLabel) || RECEIPT_STATUS_LABEL[status],
  };
}

async function readObject(response: Response): Promise<Record<string, unknown>> {
  const value = (await response.json().catch(() => ({}))) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
