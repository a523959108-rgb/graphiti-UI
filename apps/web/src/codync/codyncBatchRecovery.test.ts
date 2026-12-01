import { describe, expect, it } from "vitest";
import {
  CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE,
  CODYNC_BATCH_RECOVERY_STORAGE_KEY,
  CODYNC_BATCH_RECOVERY_WRITING_MESSAGE,
  beginCodyncBatchRecovery,
  confirmCodyncBatchRecovery,
  rememberCodyncBatchRecovery,
  restoreCodyncBatchRecovery,
  type CodyncImportRecord,
} from "@graphiti-ui/domain";
import {
  CODYNC_IMPORTS_READ_PATH,
  CODYNC_RECEIPTS_READ_PATH,
  codyncBatchRowsFromRecovery,
  createCodyncBatchRecoveryStore,
  loadCodyncBatchEvidence,
} from "./codyncBatchRecovery";

const NOW = new Date("2026-12-01T08:00:00.000Z");
const PAPER = { botId: "bot-paper", taskId: "task-paper-001", name: "整理纸样柜的结论" };
const INK = { botId: "bot-ink", taskId: "task-ink-002", name: "墨线对照的结论" };
const ID_PAPER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const ID_INK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

describe("批量进度的本机存储和只读核对", () => {
  it("不同分组和模式分开放，写入途中的行不能重试", () => {
    const memory = new Map<string, string>();
    const holder = createCodyncBatchRecoveryStore({
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
    });
    const studio = beginCodyncBatchRecovery({ mode: "live", groupId: "studio", items: [PAPER, INK], now: NOW });
    const restored = restoreCodyncBatchRecovery(
      studio,
      {
        imports: [importOf(PAPER, "studio", ID_PAPER)],
        receipts: [
          {
            submissionId: ID_PAPER,
            groupId: "studio",
            mode: "live",
            status: "queued",
            statusLabel: "已入队",
          },
        ],
      },
      NOW,
    );
    rememberCodyncBatchRecovery(holder.store, restored);
    const sample = beginCodyncBatchRecovery({ mode: "sample", groupId: "studio", items: [INK], now: NOW });
    rememberCodyncBatchRecovery(holder.store, sample);
    expect(memory.get(CODYNC_BATCH_RECOVERY_STORAGE_KEY)).toBeTruthy();
    const rows = codyncBatchRowsFromRecovery(restored);
    expect(rows[0]).toMatchObject({ outcome: "imported", retryable: false, reconcile: false });
    expect(rows[0]?.import?.submissionId).toBe(ID_PAPER);
    expect(rows[0]?.receipt?.submissionId).toBe(ID_PAPER);
    expect(rows[1]).toMatchObject({
      outcome: "unconfirmed",
      retryable: false,
      reconcile: false,
      message: CODYNC_BATCH_RECOVERY_WRITING_MESSAGE,
    });
    expect(rows[1]?.import).toBeNull();

    const absent = confirmCodyncBatchRecovery(restored, { imports: [importOf(PAPER, "studio", ID_PAPER)], receipts: [] }, [], NOW);
    const absentRows = codyncBatchRowsFromRecovery(absent);
    expect(absentRows[1]).toMatchObject({ outcome: "failed", retryable: true, reconcile: false, error: CODYNC_BATCH_RECOVERY_ABSENT_MESSAGE });
    expect(holder.persistent).toBe(true);
  });

  it("读取落库回执只发两个 GET，服务不可用时不改去重结果", async () => {
    const calls: string[] = [];
    const evidence = await loadCodyncBatchEvidence(async (input, init) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${String(input)}`);
      if (String(input) === CODYNC_IMPORTS_READ_PATH) {
        return jsonResponse({
          imports: [
            {
              ...importOf(PAPER, "studio", ID_PAPER),
              token: "cdy_mcp_batch",
              body: "纸样柜按季节分三层。",
            },
          ],
        });
      }
      return jsonResponse({
        receipts: [
          {
            submissionId: ID_PAPER,
            groupId: "studio",
            mode: "live",
            status: "queued",
            statusLabel: "已入队",
            body: "不要留下正文",
            apiKey: "sk-batch",
          },
          {
            submissionId: ID_INK,
            groupId: "lab",
            mode: "sample",
            status: "queued",
            statusLabel: "已入队",
          },
        ],
      });
    });
    expect(calls).toEqual([`GET ${CODYNC_IMPORTS_READ_PATH}`, `GET ${CODYNC_RECEIPTS_READ_PATH}`]);
    expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
    expect(JSON.stringify(evidence.imports[0])).not.toContain("token");
    expect(JSON.stringify(evidence.receipts)).not.toContain("sk-batch");
    expect(evidence.receipts.map((item) => item.groupId).sort()).toEqual(["lab", "studio"]);

    const unavailable = loadCodyncBatchEvidence(async () => jsonResponse({ error: "Codync 未连接" }, 503));
    await expect(unavailable).rejects.toThrow(/暂时读不到已落库回执/);
  });
});

function importOf(task: { botId: string; taskId: string; name: string }, groupId: string, submissionId: string): CodyncImportRecord {
  return {
    botId: task.botId,
    taskId: task.taskId,
    botName: "纸样助手",
    completedAt: "2026-11-30T16:40:00.000Z",
    groupId,
    submissionId,
    title: task.name,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
