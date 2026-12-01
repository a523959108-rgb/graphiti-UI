import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCEPTANCE_SAMPLE_IDS,
  McpCallError,
  SAMPLE_MCP_TIMEOUT_QUERY,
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
        callTool: async () => {
          throw new McpCallError("live mcp should not be called");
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

describe("检索回归基线接口", () => {
  it("两次样例运行：第一次存成基线，第二次对照为一致，文件里没有正文", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "retrieval-regression-"));
    const settings = new SettingsStore(null);
    await settings.save({ ...settings.current, mode: "sample" });
    const retrievalTests = new RetrievalStore(path.join(dir, "retrieval-tests.json"), () => NOW);
    const baselines = new RetrievalBaselineStore(path.join(dir, "retrieval-baselines.json"));
    const app = createApp(deps({ settings, retrievalTests, retrievalBaselines: baselines }));

    expect((await postJson(app, "/api/retrieval-tests/samples")).status).toBe(200);
    expect((await postJson(app, "/api/retrieval-tests/run")).status).toBe(200);
    const saved = await postJson(app, `/api/retrieval-tests/${ACCEPTANCE_SAMPLE_IDS.aliasPass}/baseline`);
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as { baseline: { raw: Array<{ uuid: string }>; scope: { project: string; groupId: string } } };
    expect(savedBody.baseline.scope).toMatchObject({ project: "同名项目", groupId: "main" });
    expect(savedBody.baseline.raw.length).toBeGreaterThan(0);

    const file = await readFile(path.join(dir, "retrieval-baselines.json"), "utf8");
    expect(file).not.toContain("由甲负责");
    expect(file).not.toContain("fact");
    expect(file).not.toContain("token");
    expect((await stat(path.join(dir, "retrieval-baselines.json"))).mode & 0o777).toBe(0o600);

    expect((await postJson(app, "/api/retrieval-tests/run")).status).toBe(200);
    const regression = await app.request("/api/retrieval-tests/regression");
    expect(regression.status).toBe(200);
    const body = (await regression.json()) as {
      connection: { mode: string };
      reports: Array<{ caseId: string; status: string; regressed: boolean }>;
      summary: { status: string };
    };
    expect(body.connection.mode).toBe("sample");
    expect(body.reports.find((item) => item.caseId === ACCEPTANCE_SAMPLE_IDS.aliasPass)).toMatchObject({
      status: "match",
      regressed: false,
    });

    const reloaded = new RetrievalBaselineStore(path.join(dir, "retrieval-baselines.json"));
    await reloaded.load();
    expect(reloaded.list()[0]?.priorStatus).toBe("match");
    expect(JSON.stringify(reloaded.list())).not.toContain("由甲负责");
  });

  it("换连接后不拿原基线判回退；没跑完的用例保持部分失败", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ ...settings.current, mode: "sample" });
    const retrievalTests = new RetrievalStore(null, () => NOW);
    const app = createApp(deps({ settings, retrievalTests, retrievalBaselines: new RetrievalBaselineStore(null) }));

    await postJson(app, "/api/retrieval-tests/samples");
    await postJson(app, "/api/retrieval-tests/run");
    expect((await postJson(app, `/api/retrieval-tests/${ACCEPTANCE_SAMPLE_IDS.aliasPass}/baseline`)).status).toBe(200);

    await settings.save({ ...settings.current, mode: "live" });
    const isolated = (await (await app.request("/api/retrieval-tests/regression")).json()) as {
      reports: Array<{ caseId: string; status: string; regressed: boolean; ranking: unknown[] }>;
    };
    const moved = isolated.reports.find((item) => item.caseId === ACCEPTANCE_SAMPLE_IDS.aliasPass);
    expect(moved).toMatchObject({ status: "isolated", regressed: false, ranking: [] });

    await settings.save({ ...settings.current, mode: "sample" });
    await retrievalTests.expectFact({
      query: SAMPLE_MCP_TIMEOUT_QUERY,
      groupId: "main",
      topK: 3,
      uuid: "timeout-fact",
    });
    const timeout = retrievalTests.book.list().find((item) => item.query === SAMPLE_MCP_TIMEOUT_QUERY);
    expect(timeout).toBeTruthy();
    await postJson(app, "/api/retrieval-tests/run");
    const finished = retrievalTests.book.get(ACCEPTANCE_SAMPLE_IDS.handoffPass);
    expect(finished?.lastRun).toBeTruthy();
    expect((await postJson(app, `/api/retrieval-tests/${finished?.id}/baseline`)).status).toBe(200);
    await retrievalTests.fail(finished!.id, "超时");
    const denied = await postJson(app, `/api/retrieval-tests/${finished?.id}/baseline`);
    expect(denied.status).toBe(400);

    const after = (await (await app.request("/api/retrieval-tests/regression")).json()) as {
      summary: { status: string; partial: number; regression: number };
      reports: Array<{ caseId: string; status: string; regressed: boolean }>;
    };
    expect(after.reports.find((item) => item.caseId === finished?.id)).toMatchObject({ status: "partial", regressed: false });
    expect(after.reports.find((item) => item.caseId === timeout?.id)?.status).toBe("none");
    expect(after.summary.status).toBe("partial");
    expect(after.summary.regression).toBe(0);
  });
});
