import { describe, expect, it } from "vitest";
import {
  McpCallError,
  SAMPLE_ACCEPTANCE_ALIAS_FIELD,
  SAMPLE_ACCEPTANCE_ALIAS_MAIN,
  SAMPLE_ACCEPTANCE_ALIAS_QUERY,
  SAMPLE_ACCEPTANCE_FIELD_GROUP,
  SAMPLE_RETRIEVAL_QUERY,
  SAMPLE_RETRIEVAL_RANK,
  SampleMemory,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { RetrievalBaselineStore } from "./retrievalBaselineStore.js";
import { RetrievalStore } from "./retrievalStore.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");

function deps(partial: Partial<AppDeps> = {}): AppDeps {
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp:
      partial.mcp ??
      ({
        callTool: async (_name: string, args: Record<string, unknown>) => {
          if (args.query === SAMPLE_ACCEPTANCE_ALIAS_QUERY) {
            throw new McpCallError("The operation was aborted due to timeout");
          }
          return { facts: [] };
        },
      } as unknown as McpClient),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    retrievalTests: partial.retrievalTests,
    retrievalBaselines: partial.retrievalBaselines,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

async function postJson(app: ReturnType<typeof createApp>, url: string, body?: unknown) {
  return app.request(url, {
    method: "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function createCase(
  app: ReturnType<typeof createApp>,
  body: { title: string; query: string; groupId: string; topK: number; uuid: string },
) {
  const response = await postJson(app, "/api/retrieval-tests/cases", {
    title: body.title,
    query: body.query,
    groupId: body.groupId,
    topK: body.topK,
    includes: [{ uuid: body.uuid }],
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { case: { id: string } }).case.id;
}

describe("按分组运行检索用例", () => {
  it("两个同名分组互不带走，空范围和范围外编号都不跑", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ ...settings.current, mode: "live" });
    const retrievalTests = new RetrievalStore(null, () => NOW);
    let aliasCalls = 0;
    const calls: string[] = [];
    const mcp = {
      callTool: async (_name: string, args: Record<string, unknown>) => {
        calls.push(`${String(args.group_ids)}:${String(args.query)}`);
        if (args.query === SAMPLE_ACCEPTANCE_ALIAS_QUERY) {
          aliasCalls += 1;
          if (aliasCalls > 1) throw new McpCallError("The operation was aborted due to timeout");
          return {
            facts: [
              {
                uuid: SAMPLE_ACCEPTANCE_ALIAS_MAIN,
                fact: "由甲负责的正文",
                name: "验收负责人",
                valid_at: "2026-01-01T00:00:00.000Z",
                invalid_at: null,
              },
            ],
          };
        }
        return {
          facts: [
            {
              uuid: SAMPLE_RETRIEVAL_RANK[0],
              fact: "探针甲的正文",
              name: "探针",
              valid_at: "2026-01-01T00:00:00.000Z",
              invalid_at: null,
            },
          ],
        };
      },
    } as unknown as McpClient;
    const app = createApp(
      deps({ settings, retrievalTests, retrievalBaselines: new RetrievalBaselineStore(null), mcp }),
    );

    const north = await createCase(app, {
      title: "同名项目",
      query: SAMPLE_ACCEPTANCE_ALIAS_QUERY,
      groupId: "main",
      topK: 5,
      uuid: SAMPLE_ACCEPTANCE_ALIAS_MAIN,
    });
    const south = await createCase(app, {
      title: "同名项目",
      query: SAMPLE_ACCEPTANCE_ALIAS_QUERY,
      groupId: SAMPLE_ACCEPTANCE_FIELD_GROUP,
      topK: 5,
      uuid: SAMPLE_ACCEPTANCE_ALIAS_FIELD,
    });
    const probe = await createCase(app, {
      title: "同名项目",
      query: SAMPLE_RETRIEVAL_QUERY,
      groupId: "main",
      topK: 4,
      uuid: SAMPLE_RETRIEVAL_RANK[0],
    });

    const outside = await postJson(app, "/api/retrieval-tests/run", { groupId: "main", caseIds: [north, south] });
    expect(outside.status).toBe(400);
    expect(((await outside.json()) as { error: string }).error).toMatch(/不在分组 main/);
    expect(retrievalTests.book.list().every((item) => item.lastRanAt == null)).toBe(true);

    const vacant = await postJson(app, "/api/retrieval-tests/run", { groupId: "vacant" });
    expect(vacant.status).toBe(200);
    const vacantBody = (await vacant.json()) as {
      scope: { mode: string; caseIds: string[] };
      scoped: unknown[];
      summary: { total: number };
      download: { cases: unknown[] };
    };
    expect(vacantBody.scope).toEqual({ mode: "empty", groupId: "vacant", caseIds: [] });
    expect(vacantBody.scoped).toEqual([]);
    expect(vacantBody.summary.total).toBe(0);
    expect(vacantBody.download.cases).toEqual([]);
    expect(retrievalTests.book.list().every((item) => item.lastRanAt == null)).toBe(true);

    const none = await postJson(app, "/api/retrieval-tests/run", { groupId: "main", caseIds: [] });
    expect(none.status).toBe(200);
    expect(((await none.json()) as { scope: { mode: string; caseIds: string[] } }).scope).toEqual({
      mode: "empty",
      groupId: "main",
      caseIds: [],
    });
    expect(retrievalTests.book.get(north)?.lastRanAt).toBeNull();

    const first = await postJson(app, "/api/retrieval-tests/run", { groupId: "main", caseIds: [north] });
    expect(first.status).toBe(200);
    const saved = await postJson(app, `/api/retrieval-tests/${north}/baseline`);
    expect(saved.status).toBe(200);
    const before = retrievalTests.book.get(north);
    expect(before?.lastSuccess?.raw.some((fact) => fact.fact.includes("由甲负责"))).toBe(true);
    expect(retrievalTests.book.get(south)?.lastRanAt).toBeNull();
    expect(retrievalTests.book.get(probe)?.lastRanAt).toBeNull();
    expect(calls).toEqual([`main:${SAMPLE_ACCEPTANCE_ALIAS_QUERY}`]);

    const partial = await postJson(app, "/api/retrieval-tests/run", { groupId: "main" });
    expect(partial.status).toBe(200);
    const body = (await partial.json()) as {
      cases: Array<{ id: string; lastRanAt: string | null }>;
      scope: { mode: string; groupId: string; caseIds: string[] };
      scoped: Array<{
        id: string;
        lastError: string | null;
        lastRanAt: string | null;
        lastRun: { raw: Array<{ uuid: string }> } | null;
        lastSuccess: { ranAt: string; raw: Array<{ uuid: string; fact: string }> } | null;
        expectations: Array<{ outcome: string; rank: number | null; previousRank: number | null }>;
      }>;
      reports: Array<{ caseId: string; status: string; regressed: boolean }>;
      summary: { status: string; partial: number; regression: number };
      download: { cases: Array<{ id: string; expectations: Array<{ uuid: string }> }> };
    };
    expect(body.scope).toEqual({ mode: "group", groupId: "main", caseIds: [north, probe] });
    expect(body.cases.find((item) => item.id === south)?.lastRanAt).toBeNull();
    expect(body.summary).toMatchObject({ status: "partial", partial: 1, regression: 0 });
    expect(body.reports.find((item) => item.caseId === north)).toMatchObject({ status: "partial", regressed: false });

    const failed = body.scoped.find((item) => item.id === north);
    expect(failed?.expectations[0]).toMatchObject({ outcome: "failed", rank: null, previousRank: 1 });
    expect(failed?.lastSuccess?.ranAt).toBe(before?.lastSuccess?.ranAt);
    expect(failed?.lastSuccess?.raw.map((fact) => fact.uuid)).toEqual(before?.lastRun?.raw.map((fact) => fact.uuid));
    expect(failed?.lastRun?.raw.map((fact) => fact.uuid)).toEqual(before?.lastRun?.raw.map((fact) => fact.uuid));
    expect(failed?.lastError).toMatch(/timeout/i);

    const kept = body.scoped.find((item) => item.id === probe);
    expect(kept?.expectations[0]?.outcome).not.toBe("failed");
    expect(kept?.lastError).toBeNull();

    const dumped = JSON.stringify(body.download);
    expect(dumped).not.toContain("由甲负责");
    expect(dumped).not.toContain("探针甲");
    expect(dumped).not.toContain("\"fact\"");
    expect(body.download.cases.map((item) => item.id)).toEqual([north, probe]);
    expect(calls.some((item) => item.startsWith(`${SAMPLE_ACCEPTANCE_FIELD_GROUP}:`))).toBe(false);
  });

  it("不带范围时仍重跑全部，响应保持原来的 cases", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ ...settings.current, mode: "sample" });
    const app = createApp(deps({ settings, retrievalTests: new RetrievalStore(null, () => NOW) }));
    const north = await createCase(app, {
      title: "同名项目",
      query: SAMPLE_ACCEPTANCE_ALIAS_QUERY,
      groupId: "main",
      topK: 5,
      uuid: SAMPLE_ACCEPTANCE_ALIAS_MAIN,
    });
    const south = await createCase(app, {
      title: "同名项目",
      query: SAMPLE_ACCEPTANCE_ALIAS_QUERY,
      groupId: SAMPLE_ACCEPTANCE_FIELD_GROUP,
      topK: 5,
      uuid: SAMPLE_ACCEPTANCE_ALIAS_FIELD,
    });
    const ran = await postJson(app, "/api/retrieval-tests/run");
    expect(ran.status).toBe(200);
    const body = (await ran.json()) as { cases: Array<{ id: string; lastRanAt: string | null }>; scope?: unknown };
    expect(body.scope).toBeUndefined();
    expect(body.cases.map((item) => item.id)).toEqual([north, south]);
    expect(body.cases.every((item) => item.lastRanAt)).toBe(true);
  });
});
