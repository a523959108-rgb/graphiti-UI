import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCEPTANCE_SAMPLE_IDS,
  McpCallError,
  SAMPLE_ACCEPTANCE_ALIAS_FIELD,
  SAMPLE_ACCEPTANCE_ALIAS_MAIN,
  SAMPLE_ACCEPTANCE_FIELD_GROUP,
  SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
  SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
  SAMPLE_ACCEPTANCE_OVERLAP_LEFT,
  SAMPLE_ACCEPTANCE_OVERLAP_RIGHT,
  SAMPLE_LAB_FACT,
  SAMPLE_LAB_GROUP,
  SAMPLE_MCP_TIMEOUT_QUERY,
  SAMPLE_RETRIEVAL_QUERY,
  SAMPLE_RETRIEVAL_RANK,
  SampleMemory,
  buildFactQuery,
  retrievalVerdict,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { RetrievalStore } from "./retrievalStore.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const LATER = new Date("2026-11-30T06:00:00.000Z");

function deps(partial: Partial<AppDeps> = {}): AppDeps {
  const settings = partial.settings ?? new SettingsStore(null);
  const calls: string[] = [];
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp:
      partial.mcp ??
      ({
        callTool: async (name: string) => {
          calls.push(name);
          throw new McpCallError("live mcp should not be called");
        },
      } as unknown as McpClient),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    receipts: partial.receipts,
    retrievalTests: partial.retrievalTests,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

async function postJson(app: ReturnType<typeof createApp>, url: string, body?: unknown, method = "POST") {
  return app.request(url, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("检索测试接口", () => {
  it("样例里非默认分组命中，Top K 之外未命中，调大后出现排名", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings }));

    const lab = await postJson(app, "/api/retrieval-tests/expectations", {
      query: "实验室",
      groupId: SAMPLE_LAB_GROUP,
      topK: 10,
      uuid: SAMPLE_LAB_FACT,
    });
    expect(lab.status).toBe(200);

    const narrow = await postJson(app, "/api/retrieval-tests/expectations", {
      query: SAMPLE_RETRIEVAL_QUERY,
      groupId: "main",
      topK: 2,
      uuid: SAMPLE_RETRIEVAL_RANK[2],
      fact: "检索探针丙，稳定排在第 3 位。",
    });
    const narrowBody = (await narrow.json()) as { case: { id: string } };
    expect(narrow.status).toBe(200);

    const first = await postJson(app, "/api/retrieval-tests/run");
    const firstBody = (await first.json()) as {
      cases: Array<{ query: string; groupId: string; expectations: Array<{ uuid: string; outcome: string; rank: number | null; previousRank: number | null }> }>;
    };
    const labCase = firstBody.cases.find((item) => item.groupId === "lab");
    const probe = firstBody.cases.find((item) => item.query === SAMPLE_RETRIEVAL_QUERY);
    expect(labCase?.expectations[0]).toMatchObject({ uuid: SAMPLE_LAB_FACT, outcome: "hit", rank: 1, previousRank: null });
    expect(probe?.expectations[0]).toMatchObject({
      uuid: SAMPLE_RETRIEVAL_RANK[2],
      outcome: "miss",
      rank: null,
      previousRank: null,
    });

    const widened = await app.request(`/api/retrieval-tests/${narrowBody.case.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topK: 3 }),
    });
    expect(widened.status).toBe(200);
    const second = await postJson(app, "/api/retrieval-tests/run");
    const secondBody = (await second.json()) as typeof firstBody;
    const again = secondBody.cases.find((item) => item.query === SAMPLE_RETRIEVAL_QUERY);
    expect(again?.expectations[0]).toMatchObject({ outcome: "hit", rank: 3, previousRank: null });
  });

  it("样例超时查询让事实接口和重跑都走请求失败，不记成未命中", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings }));
    const direct = await postJson(app, "/api/query/facts", {
      query: SAMPLE_MCP_TIMEOUT_QUERY,
      groupId: "main",
      limit: 10,
    });
    expect(direct.status).toBe(502);
    const directBody = (await direct.json()) as { error?: string; facts?: unknown };
    expect(directBody.error).toMatch(/timeout/i);
    expect(directBody.facts).toBeUndefined();

    await postJson(app, "/api/retrieval-tests/expectations", {
      query: SAMPLE_MCP_TIMEOUT_QUERY,
      groupId: "main",
      topK: 10,
      uuid: SAMPLE_RETRIEVAL_RANK[0],
    });
    const ran = await postJson(app, "/api/retrieval-tests/run");
    expect(ran.status).toBe(200);
    const body = (await ran.json()) as {
      cases: Array<{ query: string; expectations: Array<{ outcome: string; rank: number | null; previousRank: number | null }> }>;
    };
    expect(body.cases[0]?.expectations[0]).toMatchObject({ outcome: "failed", rank: null, previousRank: null });
    expect(body.cases[0]?.expectations[0]?.outcome).not.toBe("miss");
  });

  it("假 MCP 抛出超时类 McpCallError 时记为请求失败，并且不改上次排名", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const mcp = {
      callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        throw new McpCallError("The operation was aborted due to timeout");
      },
    } as unknown as McpClient;
    let current = NOW;
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings, mcp, now: () => current }));

    const created = await postJson(app, "/api/retrieval-tests/expectations", {
      query: SAMPLE_RETRIEVAL_QUERY,
      groupId: "main",
      topK: 4,
      uuid: SAMPLE_RETRIEVAL_RANK[0],
    });
    const createdBody = (await created.json()) as { case: { id: string } };
    current = LATER;
    const first = await postJson(app, "/api/retrieval-tests/run");
    const firstBody = (await first.json()) as {
      cases: Array<{ expectations: Array<{ outcome: string; rank: number | null; previousRank: number | null }> }>;
    };
    expect(firstBody.cases[0]?.expectations[0]).toMatchObject({ outcome: "hit", rank: 1, previousRank: null });
    expect(calls).toHaveLength(0);

    await settings.save({ mode: "live" });
    const second = await postJson(app, "/api/retrieval-tests/run");
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as typeof firstBody;
    expect(secondBody.cases[0]?.expectations[0]).toMatchObject({ outcome: "failed", rank: null, previousRank: 1 });
    expect(calls.map((call) => call.name)).toEqual(["search_memory_facts"]);
    expect(calls[0]?.args).toEqual(
      buildFactQuery({ query: SAMPLE_RETRIEVAL_QUERY, groupId: "main", limit: 4 }),
    );
    expect(createdBody.case.id).toBeTruthy();
  });

  it("同一查询词、分组和 Top K 合并，连跑两次后上次排名是前一次的当前排名", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings }));
    await postJson(app, "/api/retrieval-tests/expectations", {
      query: SAMPLE_RETRIEVAL_QUERY,
      groupId: "main",
      topK: 4,
      uuid: SAMPLE_RETRIEVAL_RANK[0],
    });
    const merged = await postJson(app, "/api/retrieval-tests/expectations", {
      query: SAMPLE_RETRIEVAL_QUERY,
      groupId: "main",
      topK: 4,
      uuid: SAMPLE_RETRIEVAL_RANK[1],
    });
    const mergedBody = (await merged.json()) as { case: { expectations: Array<{ uuid: string }> } };
    expect(mergedBody.case.expectations.map((item) => item.uuid)).toEqual([
      SAMPLE_RETRIEVAL_RANK[0],
      SAMPLE_RETRIEVAL_RANK[1],
    ]);
    const listed = await app.request("/api/retrieval-tests");
    const listedBody = (await listed.json()) as { cases: unknown[] };
    expect(listedBody.cases).toHaveLength(1);

    await postJson(app, "/api/retrieval-tests/run");
    const second = await postJson(app, "/api/retrieval-tests/run");
    const body = (await second.json()) as {
      cases: Array<{ expectations: Array<{ uuid: string; rank: number | null; previousRank: number | null }> }>;
    };
    expect(body.cases[0]?.expectations[0]).toMatchObject({ rank: 1, previousRank: 1 });
    expect(body.cases[0]?.expectations[1]).toMatchObject({ rank: 2, previousRank: 2 });
  });

  it("写入文件后重新加载，用例和上次排名还在，并丢掉未声明字段", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "retrieval-tests-"));
    const file = path.join(dir, "retrieval-tests.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        apiKey: "sk-livekey",
        startCommand: ["should-drop"],
        cases: [
          {
            id: "case-kept",
            query: "探针",
            groupId: "main",
            topK: 4,
            createdAt: NOW.toISOString(),
            updatedAt: NOW.toISOString(),
            lastRanAt: NOW.toISOString(),
            lastError: null,
            token: "secret",
            expectations: [
              {
                uuid: "fact-a",
                fact: "可见",
                name: "PROBE",
                outcome: "hit",
                rank: 2,
                previousRank: 5,
                password: "hidden",
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const loaded = new RetrievalStore(file, () => NOW);
    await loaded.load();
    const restored = loaded.book.list()[0];
    expect(restored?.expectations[0]).toMatchObject({ outcome: "hit", rank: 2, previousRank: 5 });
    expect(restored).not.toHaveProperty("token");
    expect(JSON.stringify(loaded.book.list())).not.toContain("sk-livekey");
    expect(JSON.stringify(loaded.book.list())).not.toContain("password");

    await loaded.expectFact({ query: "探针", groupId: "main", topK: 4, uuid: "fact-b" });
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("startCommand");
    expect(text).not.toContain("password");
    expect(text).not.toContain("sk-livekey");
    const again = new RetrievalStore(file, () => LATER);
    await again.load();
    expect(again.book.list()[0]?.expectations.map((item) => item.uuid)).toEqual(["fact-a", "fact-b"]);
    expect(again.book.list()[0]?.expectations[0]).toMatchObject({ rank: 2, previousRank: 5, role: "include" });
    expect(again.book.list()[0]?.title).toBe("");
    expect(again.book.list()[0]?.checkedAt).toBeNull();
  });

  it("样例模式跑完三套验收：通过、故意失败和两层结果都不连接 MCP", async () => {
    const calls: string[] = [];
    const mcp = {
      callTool: async (name: string) => {
        calls.push(name);
        throw new McpCallError("live mcp should not be called");
      },
    } as unknown as McpClient;
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings, mcp }));

    const installed = await postJson(app, "/api/retrieval-tests/samples");
    expect(installed.status).toBe(200);
    const installedBody = (await installed.json()) as { cases: Array<{ id: string; groupId: string }> };
    expect(installedBody.cases.map((item) => item.id)).toEqual(expect.arrayContaining(Object.values(ACCEPTANCE_SAMPLE_IDS)));
    expect(new Set(installedBody.cases.filter((item) => item.groupId === "main").map((item) => item.id)).size).toBeGreaterThan(1);

    const ran = await postJson(app, "/api/retrieval-tests/run");
    expect(ran.status).toBe(200);
    const body = (await ran.json()) as {
      cases: Array<{
        id: string;
        groupId: string;
        expectations: Array<{ uuid: string; role: string; outcome: string; decisionOutcome: string; rank: number | null; decisionRank: number | null }>;
        lastRun: { raw: Array<{ uuid: string; episodes: string[] }>; decision: Array<{ uuid: string }> } | null;
        lastSuccess: { ranAt: string } | null;
      }>;
    };
    const byId = new Map(body.cases.map((item) => [item.id, item]));
    const aliasPass = byId.get(ACCEPTANCE_SAMPLE_IDS.aliasPass);
    const aliasFail = byId.get(ACCEPTANCE_SAMPLE_IDS.aliasFail);
    const handoffPass = byId.get(ACCEPTANCE_SAMPLE_IDS.handoffPass);
    const handoffFail = byId.get(ACCEPTANCE_SAMPLE_IDS.handoffFail);
    const overlapPass = byId.get(ACCEPTANCE_SAMPLE_IDS.overlapPass);
    const overlapFail = byId.get(ACCEPTANCE_SAMPLE_IDS.overlapFail);

    expect(retrievalVerdict({ expectations: aliasPass!.expectations as never })).toBe("passed");
    expect(aliasPass?.lastRun?.decision.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_ALIAS_MAIN]);
    expect(aliasPass?.lastRun?.raw[0]?.episodes.length).toBeGreaterThan(0);
    expect(aliasPass?.lastSuccess?.ranAt).toBeTruthy();
    expect(aliasFail?.groupId).toBe(SAMPLE_ACCEPTANCE_FIELD_GROUP);
    expect(aliasFail?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_ALIAS_MAIN)?.decisionOutcome).toBe("miss");
    expect(aliasFail?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_ALIAS_FIELD)?.decisionOutcome).toBe("wrong");
    expect(aliasFail?.lastSuccess).toBeNull();

    expect(handoffPass?.lastRun?.raw.map((fact) => fact.uuid)).toEqual([
      SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
      SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
    ]);
    expect(handoffPass?.lastRun?.decision.map((fact) => fact.uuid)).toEqual([SAMPLE_ACCEPTANCE_HANDOFF_FORMER]);
    expect(handoffPass?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_CURRENT)).toMatchObject({
      role: "exclude",
      outcome: "wrong",
      decisionOutcome: "clear",
    });
    expect(handoffFail?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_FORMER)?.decisionOutcome).toBe("miss");
    expect(handoffFail?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_HANDOFF_CURRENT)?.decisionOutcome).toBe("wrong");

    expect(overlapPass?.expectations.map((item) => item.decisionOutcome)).toEqual(["hit", "hit"]);
    expect(overlapFail?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_OVERLAP_LEFT)?.decisionOutcome).toBe("hit");
    expect(overlapFail?.expectations.find((item) => item.uuid === SAMPLE_ACCEPTANCE_OVERLAP_RIGHT)?.decisionOutcome).toBe("wrong");
    expect(calls).toEqual([]);

    const again = await postJson(app, "/api/retrieval-tests/samples");
    const reset = (await again.json()) as { cases: Array<{ id: string; lastRanAt: string | null }> };
    expect(reset.cases.find((item) => item.id === ACCEPTANCE_SAMPLE_IDS.aliasPass)?.lastRanAt).toBeNull();
  });
});
