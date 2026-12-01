import { describe, expect, it } from "vitest";
import {
  DISPATCH_SAMPLE_DRAFT,
  SampleMemory,
  createHandoffSample,
  sheetIdForDispatch,
  type HandoffSheet,
  type TaskDraftSnapshot,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { DispatchStore } from "./dispatchStore.js";
import { HandoffStore } from "./handoffStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

const ALPHA = "alpha-memory";
const BETA = "beta-memory";
const NORTH_SUB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const SOUTH_SUB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const OLD_SUB = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";
const NORTH_REQUEST = "11111111-1111-4111-8111-111111111111";
const SOUTH_REQUEST = "22222222-2222-4222-8222-222222222222";
const OLD_REQUEST = "33333333-3333-4333-8333-333333333333";

function draftFor(projectId: string, groupId: string): TaskDraftSnapshot {
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${projectId}`,
    projectId,
    projectName: "同名项目",
    groupId,
    facts: DISPATCH_SAMPLE_DRAFT.facts.map((fact) => ({ ...fact, episodes: [...fact.episodes] })),
  };
}

function target() {
  return {
    botId: "bot-cursor",
    botName: "纸样 Cursor",
    folder: "/tmp/demo",
    approval: "ask" as const,
  };
}

describe("决策日志路由", () => {
  it("按冻结的项目和分组读取本地记录，合并同一次提交，并不连接外部服务", async () => {
    const calls: string[] = [];
    const now = () => new Date("2026-12-01T00:00:00.000Z");
    const dispatch = new DispatchStore(null, now);
    const north = dispatch.book.openImplement({
      draft: draftFor("project-alpha", ALPHA),
      target: target(),
      clientRequestId: NORTH_REQUEST,
    });
    dispatch.book.markLaunched(north.run.id, { botId: "bot-cursor", taskId: "task-alpha-impl", status: "done", replayed: false });
    dispatch.book.recordAdopted(north.handoff.id, {
      decision: "只属于 alpha 分组的决定",
      rationale: "alpha 的理由",
      scope: "alpha 的范围",
      submissionId: NORTH_SUB,
      receiptStatus: "queued",
      retrievalCaseId: "case-alpha",
      retrievalOutcome: "hit",
      factUuid: "fact-alpha",
    });
    const south = dispatch.book.openImplement({
      draft: draftFor("project-beta", BETA),
      target: target(),
      clientRequestId: SOUTH_REQUEST,
    });
    dispatch.book.recordAdopted(south.handoff.id, {
      decision: "只属于 beta 分组的决定",
      rationale: "beta 的理由",
      scope: "beta 的范围",
      submissionId: SOUTH_SUB,
      receiptStatus: "unconfirmed",
      retrievalCaseId: null,
      retrievalOutcome: null,
      factUuid: null,
    });
    const older = dispatch.book.openImplement({
      draft: draftFor("project-alpha", ALPHA),
      target: target(),
      clientRequestId: OLD_REQUEST,
      fresh: true,
    });
    dispatch.book.reserveSubmission(older.handoff.id, OLD_SUB);

    const sheetBase = createHandoffSample("agree");
    const sheet: HandoffSheet = {
      ...sheetBase,
      id: sheetIdForDispatch(north.handoff.id),
      writes: [{ questionId: "q-beijing", submissionId: NORTH_SUB, submittedAt: "2026-12-01T01:00:00.000Z" }],
      origin: {
        dispatchHandoffId: north.handoff.id,
        openedFromRunId: north.run.id,
        draftId: north.handoff.draft.id,
        projectId: "project-alpha",
        projectName: "同名项目",
        groupId: ALPHA,
        stage: "done",
        role: "implement",
        implementation: { botId: "bot-cursor", botName: "纸样 Cursor", taskId: "task-alpha-impl" },
        review: { botId: "bot-codex", botName: "墨线 Codex", taskId: "task-alpha-review" },
        citations: [
          {
            uuid: "fact-alpha",
            fact: "alpha 的引用",
            name: "关系",
            groupId: ALPHA,
            historical: false,
            temporal: "current",
            episodes: ["ep-alpha"],
          },
        ],
      },
    };
    const handoffs = new HandoffStore(null, now);
    handoffs.book.replaceAll([sheet]);

    const receipts = new ReceiptStore(null, now);
    await receipts.record({
      submissionId: NORTH_SUB,
      name: "alpha 回执",
      groupId: ALPHA,
      source: "text",
      sourceDescription: "多 Agent 交接单",
      body: "最终决策：回执摘录",
      status: "queued",
      kind: "write",
      original: null,
      mode: "sample",
      submittedAt: "2026-12-01T06:00:00.000Z",
    });
    await receipts.reconcile(NORTH_SUB, [
      {
        uuid: "ep-alpha-decision",
        name: "alpha 片段",
        content: "最终决策：回执摘录",
        group_id: ALPHA,
        source_description: `submission:${NORTH_SUB}`,
      },
    ]);
    await receipts.record({
      submissionId: SOUTH_SUB,
      name: "beta 回执",
      groupId: BETA,
      source: "text",
      sourceDescription: "多 Agent 交接单",
      body: "最终决策：只属于 beta 分组的决定",
      status: "unconfirmed",
      kind: "write",
      original: null,
      mode: "sample",
      submittedAt: "2026-12-01T07:00:00.000Z",
    });
    await receipts.record({
      submissionId: OLD_SUB,
      name: "已开始的回写",
      groupId: ALPHA,
      source: "text",
      sourceDescription: "多 Agent 交接单",
      body: "最终决策：只预留过的决定",
      status: "queued",
      kind: "write",
      original: null,
      mode: "sample",
      submittedAt: "2026-12-01T02:00:00.000Z",
    });

    const settings = new SettingsStore(null);
    const transport: McpTransport = {
      async post() {
        calls.push("mcp");
        throw new Error("决策日志不应连接 MCP");
      },
    };
    const deps: AppDeps = {
      settings,
      logs: new LogBuffer(now),
      mcp: new McpClient(transport, () => settings.current.mcpUrl),
      probe: async () => ({ listening: false, pid: null, command: null }),
      fetchHealth: async () => ({ ok: true, detail: "healthy" }),
      processes: new ProcessControl(),
      sample: new SampleMemory(now()),
      receipts,
      handoffs,
      dispatch,
      now,
      readLogFile: async () => "",
    };
    const app = createApp(deps);

    const alpha = await app.request(`/api/decision-log?projectId=project-alpha&groupId=${encodeURIComponent(` ${ALPHA} `)}`);
    expect(alpha.status).toBe(200);
    const alphaBody = (await alpha.json()) as {
      projectId: string;
      groupId: string;
      decisions: Array<{
        submissionId: string;
        decision: string;
        receiptStatus: string | null;
        receiptStatusLabel: string;
        handoffRunId: string | null;
        recordedAt: string;
        retrievalLabel: string;
      }>;
    };
    expect(alphaBody.projectId).toBe("project-alpha");
    expect(alphaBody.groupId).toBe(ALPHA);
    expect(alphaBody.decisions.map((item) => item.submissionId)).toEqual([NORTH_SUB, OLD_SUB]);
    expect(alphaBody.decisions.filter((item) => item.submissionId === NORTH_SUB)).toHaveLength(1);
    expect(alphaBody.decisions[0]).toMatchObject({
      decision: "只属于 alpha 分组的决定",
      receiptStatus: "matched",
      receiptStatusLabel: "已找到对应片段",
      handoffRunId: north.run.id,
      recordedAt: "2026-12-01T06:00:00.000Z",
      retrievalLabel: "命中",
    });
    expect(alphaBody.decisions[1]).toMatchObject({
      decision: "只预留过的决定",
      receiptStatus: "queued",
      receiptStatusLabel: "已入队",
    });
    expect(JSON.stringify(alphaBody)).not.toContain("beta 分组");

    const beta = await app.request("/api/decision-log?projectId=project-beta&groupId=beta-memory");
    expect(beta.status).toBe(200);
    const betaBody = (await beta.json()) as { decisions: Array<{ submissionId: string; receiptStatusLabel: string; decision: string }> };
    expect(betaBody.decisions).toEqual([
      expect.objectContaining({
        submissionId: SOUTH_SUB,
        decision: "只属于 beta 分组的决定",
        receiptStatusLabel: "暂未确认",
      }),
    ]);
    expect(JSON.stringify(betaBody)).not.toContain("alpha 分组");
    expect(calls).toEqual([]);
  });

  it("没有派单存储时仍能读交接单上的回写", async () => {
    const now = () => new Date("2026-12-01T00:00:00.000Z");
    const settings = new SettingsStore(null);
    const handoffs = new HandoffStore(null, now);
    const base = createHandoffSample("agree");
    handoffs.book.replaceAll([
      {
        ...base,
        id: "dh-12121212-1212-4121-8121-121212121212",
        writes: [
          {
            questionId: "q-beijing",
            submissionId: NORTH_SUB,
            submittedAt: "2026-12-01T03:00:00.000Z",
          },
        ],
        origin: {
          dispatchHandoffId: "12121212-1212-4121-8121-121212121212",
          openedFromRunId: "run-sheet",
          draftId: "draft-alpha",
          projectId: "project-alpha",
          projectName: "同名项目",
          groupId: ALPHA,
          stage: "done",
          role: "review",
          implementation: { botId: "bot-cursor", botName: "纸样 Cursor", taskId: "task-impl" },
          review: { botId: "bot-codex", botName: "墨线 Codex", taskId: "task-review" },
          citations: [
            {
              uuid: "fact-1",
              fact: "引用",
              name: "关系",
              groupId: ALPHA,
              historical: false,
              temporal: "current",
              episodes: ["ep-1"],
            },
          ],
        },
      },
    ]);
    const app = createApp({
      settings,
      logs: new LogBuffer(now),
      mcp: new McpClient(
        { async post() { throw new Error("不应连接"); } },
        () => settings.current.mcpUrl,
      ),
      probe: async () => ({ listening: false, pid: null, command: null }),
      fetchHealth: async () => ({ ok: true, detail: "healthy" }),
      processes: new ProcessControl(),
      sample: new SampleMemory(now()),
      handoffs,
      now,
      readLogFile: async () => "",
    });
    const response = await app.request("/api/decision-log?projectId=project-alpha&groupId=alpha-memory");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { decisions: Array<{ decision: string; handoffRunId: string | null }> };
    expect(body.decisions[0]?.handoffRunId).toBe("run-sheet");
    expect(body.decisions[0]?.decision).toContain("北京时间");
  });

  it("缺少项目编号或分组不合法时返回说明", async () => {
    const now = () => new Date("2026-12-01T00:00:00.000Z");
    const settings = new SettingsStore(null);
    const app = createApp({
      settings,
      logs: new LogBuffer(now),
      mcp: new McpClient({ async post() { throw new Error("不应连接"); } }, () => settings.current.mcpUrl),
      probe: async () => ({ listening: false, pid: null, command: null }),
      fetchHealth: async () => ({ ok: true, detail: "healthy" }),
      processes: new ProcessControl(),
      sample: new SampleMemory(now()),
      now,
      readLogFile: async () => "",
    });
    const missing = await app.request("/api/decision-log?groupId=alpha-memory");
    expect(missing.status).toBe(400);
    const missingBody = (await missing.json()) as { error: string };
    expect(missingBody.error).toContain("项目编号");
    const badGroup = await app.request("/api/decision-log?projectId=project-alpha&groupId=有空格");
    expect(badGroup.status).toBe(400);
  });
});
