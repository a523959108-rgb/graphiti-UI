import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SAMPLE_REVIEW_CONFLICT,
  SAMPLE_REVIEW_DUPLICATE,
  SAMPLE_REVIEW_EPISODE_LEAD,
  SAMPLE_REVIEW_EPISODE_PEER,
  SAMPLE_REVIEW_LEAD_VALID_AT,
  SAMPLE_REVIEW_PEER_VALID_AT,
  SAMPLE_REVIEW_QUERY,
  SAMPLE_REVIEW_SEPARATE,
  SampleMemory,
  findMemoryReviewGroups,
  reviewFactFromLink,
  type MemoryFact,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport } from "./mcpClient.js";
import { MemoryReviewStore } from "./memoryReviewStore.js";
import { ProcessControl } from "./processControl.js";
import { createRuntime } from "./runtime.js";
import { SettingsStore } from "./settingsStore.js";

const SECRET = "sk-abcdefghij";
const NOW = new Date("2026-11-30T04:00:00.000Z");

function refusingTransport(calls: string[]): McpTransport {
  return {
    async post(_url, body) {
      const message = body as { method?: string; params?: { name?: string } };
      calls.push(message.method === "tools/call" ? message.params?.name ?? "tools/call" : message.method ?? "unknown");
      throw new Error("样例测试不应连接 MCP");
    },
  };
}

function deps(partial: Partial<AppDeps> & { calls?: string[] } = {}): AppDeps {
  const calls = partial.calls ?? [];
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp: partial.mcp ?? new McpClient(refusingTransport(calls), () => settings.current.mcpUrl),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    memoryReviews: partial.memoryReviews,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

async function sampleSettings(): Promise<SettingsStore> {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample" });
  return settings;
}

describe("待核对记录", () => {
  it("写入文件后新的 store 仍能读到，并丢掉未声明字段", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "memory-reviews-"));
    const file = path.join(dir, "memory-reviews.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        apiKey: SECRET,
        startCommand: ["drop-me"],
        reviews: [
          {
            groupId: "main",
            factUuids: [SAMPLE_REVIEW_CONFLICT[1], SAMPLE_REVIEW_CONFLICT[0]],
            reviewedAt: "2026-11-30T04:00:00.000Z",
            token: SECRET,
            password: "hidden",
            fact: `Bearer ${SECRET}`,
          },
        ],
      }),
      "utf8",
    );
    const loaded = new MemoryReviewStore(file, () => NOW);
    await loaded.load();
    expect(loaded.book.list()).toEqual([
      {
        groupId: "main",
        factUuids: [...SAMPLE_REVIEW_CONFLICT].sort(),
        reviewedAt: "2026-11-30T04:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(loaded.book.list())).not.toContain(SECRET);

    const settings = await sampleSettings();
    const calls: string[] = [];
    const app = createApp(deps({ calls, settings, memoryReviews: loaded }));
    const removed = await app.request("/api/memory-reviews", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", factUuids: [...SAMPLE_REVIEW_CONFLICT] }),
    });
    expect(removed.status).toBe(200);
    const marked = await app.request("/api/memory-reviews", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        groupId: "main",
        factUuids: [...SAMPLE_REVIEW_DUPLICATE],
        apiKey: SECRET,
        fact: `token: ${SECRET}`,
      }),
    });
    expect(marked.status).toBe(200);
    const body = (await marked.json()) as { reviews: Array<{ factUuids: string[] }> };
    expect(body.reviews).toEqual([
      {
        groupId: "main",
        factUuids: [...SAMPLE_REVIEW_DUPLICATE].sort(),
        reviewedAt: NOW.toISOString(),
      },
    ]);
    expect(JSON.stringify(body)).not.toContain(SECRET);
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("password");
    expect(text).not.toContain("startCommand");

    const again = new MemoryReviewStore(file, () => NOW);
    await again.load();
    expect(again.book.list()).toEqual(body.reviews);
    expect(calls).toEqual([]);

    const rejected = await app.request("/api/memory-reviews", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "sk-abcdefgh", factUuids: [...SAMPLE_REVIEW_DUPLICATE] }),
    });
    expect(rejected.status).toBe(400);
    expect(await readFile(file, "utf8")).not.toContain("sk-abcdefgh");
  });

  it("样例查询和子图上的已加载事实能分出冲突与重复，更正不写 Graphiti", async () => {
    const calls: string[] = [];
    const settings = await sampleSettings();
    const app = createApp(deps({ calls, settings }));
    const queried = await app.request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: SAMPLE_REVIEW_QUERY, groupId: "main", limit: 10 }),
    });
    expect(queried.status).toBe(200);
    const queryBody = (await queried.json()) as { facts: MemoryFact[] };
    expect(queryBody.facts.map((fact) => fact.uuid)).toEqual([
      ...SAMPLE_REVIEW_CONFLICT,
      ...SAMPLE_REVIEW_SEPARATE,
      ...SAMPLE_REVIEW_DUPLICATE,
    ]);
    const lead = queryBody.facts.find((fact) => fact.uuid === SAMPLE_REVIEW_CONFLICT[0]);
    expect(lead?.episodes).toEqual([SAMPLE_REVIEW_EPISODE_LEAD]);
    expect(lead?.uuid).toHaveLength(36);
    const fromQuery = findMemoryReviewGroups(queryBody.facts);
    expect(fromQuery.find((group) => group.kind === "conflict")?.factUuids).toEqual([...SAMPLE_REVIEW_CONFLICT].sort());
    expect(fromQuery.find((group) => group.kind === "duplicate")?.factUuids).toEqual([...SAMPLE_REVIEW_DUPLICATE].sort());

    const closed = queryBody.facts.map((fact) =>
      fact.uuid === SAMPLE_REVIEW_CONFLICT[0] ? { ...fact, invalid_at: SAMPLE_REVIEW_PEER_VALID_AT } : fact,
    );
    expect(findMemoryReviewGroups(closed).some((group) => group.kind === "conflict")).toBe(false);
    expect(findMemoryReviewGroups(closed).find((group) => group.kind === "duplicate")?.factUuids).toEqual([
      ...SAMPLE_REVIEW_DUPLICATE,
    ].sort());

    const graphed = await app.request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: SAMPLE_REVIEW_QUERY, groupId: "main", limit: 10 }),
    });
    expect(graphed.status).toBe(200);
    const graphBody = (await graphed.json()) as {
      subgraph: {
        links: Array<{
          id: string;
          source: string;
          target: string;
          name: string;
          fact: string;
          validAt: string | null;
          invalidAt: string | null;
          expiredAt: string | null;
          createdAt: string | null;
          episodes: string[];
          groupId: string;
        }>;
      };
    };
    const drawn = graphBody.subgraph.links.map((link) => reviewFactFromLink(link));
    expect(drawn.find((fact) => fact.uuid === SAMPLE_REVIEW_CONFLICT[1])?.episodes).toEqual([SAMPLE_REVIEW_EPISODE_PEER]);
    const fromGraph = findMemoryReviewGroups(drawn);
    expect(fromGraph.find((group) => group.kind === "conflict")?.factUuids).toEqual([...SAMPLE_REVIEW_CONFLICT].sort());
    expect(fromGraph.find((group) => group.kind === "duplicate")?.factUuids).toEqual([...SAMPLE_REVIEW_DUPLICATE].sort());

    const corrected = await app.request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "当前负责人",
        body: "待核对样例：更正后只保留一位负责人。",
        groupId: "main",
        source: "text",
        sourceDescription: "待核对样例·来源甲",
        correction: {
          uuid: SAMPLE_REVIEW_CONFLICT[0],
          name: "当前负责人",
          fact: "待核对样例：样例项目的当前负责人是林夏。",
          groupId: "main",
          source: "text",
          sourceDescription: "待核对样例·来源甲",
          validAt: SAMPLE_REVIEW_LEAD_VALID_AT,
          invalidAt: "",
        },
      }),
    });
    expect(corrected.status).toBe(200);
    const correctionBody = (await corrected.json()) as { message: string; receipt: { kind: string } };
    expect(correctionBody.message).toContain("没有发送到 Graphiti");
    expect(correctionBody.receipt.kind).toBe("correction");
    expect(calls).toEqual([]);
  });

  it("createRuntime 把已核对记录放在 settings.json 旁边", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "memory-reviews-runtime-"));
    const settingsFile = path.join(dir, "settings.json");
    const settings = new SettingsStore(settingsFile);
    await settings.save({ mode: "sample" });
    const first = await createRuntime(settingsFile);
    const marked = await first.app.request("/api/memory-reviews", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", factUuids: [...SAMPLE_REVIEW_CONFLICT] }),
    });
    expect(marked.status).toBe(200);
    const second = await createRuntime(settingsFile);
    const listed = await second.app.request("/api/memory-reviews");
    const body = (await listed.json()) as { reviews: Array<{ factUuids: string[] }> };
    expect(body.reviews.map((item) => item.factUuids)).toEqual([[...SAMPLE_REVIEW_CONFLICT].sort()]);
    const info = await stat(path.join(dir, "memory-reviews.json"));
    expect(info.mode & 0o777).toBe(0o600);
  });
});
