import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import {
  CODYNC_BATCH_LIMIT,
  CODYNC_BOT_REVOKED_MESSAGE,
  assertCodyncBotAuthorized,
  classifyCodyncImportResult,
  codyncBotPermissionDenied,
  prepareCodyncBatch,
  summarizeCodyncBatch,
  toggleCodyncBatchKey,
} from "./codyncBatch.js";
import type { WorkerCapabilities } from "./dispatch.js";

const PAPER = { botId: "bot-paper", taskId: "task-paper-001", name: "整理纸样柜的结论", body: "纸样柜按季节分三层。" };

describe("批量选择和显式分组", () => {
  it("最多 10 条，第 11 条不会被加进去", () => {
    let selected: string[] = [];
    for (let index = 0; index < CODYNC_BATCH_LIMIT; index += 1) {
      const next = toggleCodyncBatchKey(selected, `bot/task-${index}`, true);
      expect(next.limited).toBe(false);
      selected = next.selected;
    }
    const blocked = toggleCodyncBatchKey(selected, "bot/task-extra", true);
    expect(blocked.limited).toBe(true);
    expect(blocked.selected).toEqual(selected);
    expect(toggleCodyncBatchKey(selected, "bot/task-0", false).selected).toHaveLength(9);
  });

  it("没有确认分组、分组为空或超过 10 条时不会开始写入", () => {
    expect(() => prepareCodyncBatch({ groupId: "studio", confirmed: false, items: [PAPER] })).toThrow(/先确认/);
    expect(() => prepareCodyncBatch({ groupId: "  ", confirmed: true, items: [PAPER] })).toThrow(/分组不能是空的/);
    expect(() => prepareCodyncBatch({ groupId: "studio", confirmed: true, items: [] })).toThrow(/至少一条/);
    const tooMany = Array.from({ length: 11 }, (_, index) => ({ ...PAPER, taskId: `task-${index}` }));
    expect(() => prepareCodyncBatch({ groupId: "studio", confirmed: true, items: tooMany })).toThrow(/10 条/);
    expect(() => prepareCodyncBatch({ groupId: "studio", confirmed: true, items: [PAPER, { ...PAPER }] })).toThrow(/两次/);
    expect(() => prepareCodyncBatch({ groupId: "studio", confirmed: true, items: [{ ...PAPER, name: "  " }] })).toThrow(
      SettingsError,
    );
  });

  it("确认后的分组原样保留，多余字段不会留下", () => {
    const prepared = prepareCodyncBatch({
      groupId: " studio ",
      confirmed: true,
      items: [{ ...PAPER, token: "cdy_mcp_batch", apiKey: "sk-batch" }],
    });
    expect(prepared.groupId).toBe("studio");
    expect(prepared.items).toEqual([PAPER]);
  });
});

describe("单条导入结果分类", () => {
  it("成功、重复、超时和授权撤销各自对应能不能重试", () => {
    expect(classifyCodyncImportResult({ status: 200, duplicate: false, unconfirmed: false })).toEqual({
      outcome: "imported",
      retryable: false,
      reconcile: false,
      permissionRevoked: false,
    });
    expect(classifyCodyncImportResult({ status: 200, duplicate: true, unconfirmed: false })).toMatchObject({
      outcome: "duplicate",
      retryable: false,
      reconcile: false,
    });
    expect(classifyCodyncImportResult({ status: 504, duplicate: false, unconfirmed: true })).toEqual({
      outcome: "unconfirmed",
      retryable: false,
      reconcile: true,
      permissionRevoked: false,
    });
    expect(classifyCodyncImportResult({ status: 200, duplicate: true, unconfirmed: true })).toMatchObject({
      outcome: "unconfirmed",
      retryable: false,
      reconcile: true,
    });
    expect(
      classifyCodyncImportResult({ status: 403, error: "forbidden: bot access revoked" }),
    ).toEqual({
      outcome: "failed",
      retryable: true,
      reconcile: false,
      permissionRevoked: true,
    });
    expect(classifyCodyncImportResult({ status: 404, error: "没有这条已完成的任务" })).toMatchObject({
      outcome: "failed",
      retryable: true,
      permissionRevoked: false,
    });
  });

  it("授权列表里没有这个 Bot，或级别是 deny，都算授权已撤销", () => {
    const capabilities = {
      level: "read",
      levelKnown: true,
      threadsWithoutABot: false,
      folders: [],
      bots: [
        {
          botId: "bot-paper",
          name: "纸样助手",
          agent: "cursor",
          folder: "/tmp/studio",
          projects: [],
          level: "read",
          levelKnown: true,
          roles: [],
          rolesKnown: false,
        },
        {
          botId: "bot-seal",
          name: "封存助手",
          agent: "cursor",
          folder: "/tmp/studio",
          projects: [],
          level: "deny",
          levelKnown: true,
          roles: [],
          rolesKnown: false,
        },
      ],
      agents: [],
    } satisfies WorkerCapabilities;
    expect(() => assertCodyncBotAuthorized(capabilities, "bot-paper")).not.toThrow();
    expect(() => assertCodyncBotAuthorized(capabilities, "bot-ink")).toThrow(CODYNC_BOT_REVOKED_MESSAGE);
    expect(() => assertCodyncBotAuthorized(capabilities, "bot-seal")).toThrow(CODYNC_BOT_REVOKED_MESSAGE);
    expect(codyncBotPermissionDenied("forbidden: this app cannot see bot bot-seal")).toBe(true);
    expect(codyncBotPermissionDenied("没有这条已完成的任务")).toBe(false);
  });

  it("四类结果同时出现时记成部分完成", () => {
    const summary = summarizeCodyncBatch([
      { outcome: "imported" },
      { outcome: "duplicate" },
      { outcome: "unconfirmed" },
      { outcome: "failed" },
    ]);
    expect(summary.partial).toBe(true);
    expect(summary.text).toContain("1 条已写入");
    expect(summary.text).toContain("1 条已有回执");
    expect(summary.text).toContain("1 条尚未确认");
    expect(summary.text).toContain("1 条失败");
    expect(summarizeCodyncBatch([{ outcome: "imported" }, { outcome: "imported" }]).partial).toBe(false);
    expect(summarizeCodyncBatch([{ outcome: "failed" }]).partial).toBe(false);
  });
});
