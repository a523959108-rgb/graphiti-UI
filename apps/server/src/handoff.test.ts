import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HANDOFF_SAMPLE_IDS, SampleMemory, createHandoffSample, type HandoffSheet } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { HandoffStore } from "./handoffStore.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { createRuntime } from "./runtime.js";
import { SettingsStore } from "./settingsStore.js";

const SECRET = "sk-abcdefghij";
const NOW = new Date("2026-11-30T08:30:00.000Z");

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId, body: JSON.stringify(body) };
}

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
    handoffs: partial.handoffs,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

async function sampleSettings(): Promise<SettingsStore> {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample" });
  return settings;
}

async function postSample(app: ReturnType<typeof createApp>, scenario: string) {
  return app.request("/api/handoffs/samples", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario, apiKey: SECRET }),
  });
}

describe("交接单持久化与写入回执", () => {
  it("写入数据目录后新的 store 仍能读到，并丢掉未声明字段", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoffs-"));
    const file = path.join(dir, "agent-handoffs.json");
    const sample = createHandoffSample("agree");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        apiKey: SECRET,
        token: SECRET,
        password: "hidden",
        startCommand: ["drop-me"],
        handoffs: [{ ...sample, mcpUrl: "http://127.0.0.1:9", embedding: [1] }],
      }),
      "utf8",
    );
    const loaded = new HandoffStore(file, () => NOW);
    await loaded.load();
    expect(loaded.book.get(sample.id)?.conclusions).toBe(sample.conclusions);
    expect(JSON.stringify(loaded.book.list())).not.toContain(SECRET);

    const settings = await sampleSettings();
    const calls: string[] = [];
    const app = createApp(deps({ calls, settings, handoffs: loaded }));
    const saved = await app.request(`/api/handoffs/${sample.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...sample,
        conclusions: "保存后的实现结论仍然写明北京时间。",
        apiKey: SECRET,
        token: SECRET,
        password: "hidden",
        startCommand: ["drop-me"],
      }),
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { handoff: HandoffSheet };
    expect(body.handoff.conclusions).toContain("保存后的实现结论");
    expect(JSON.stringify(body)).not.toContain(SECRET);
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("password");
    expect(text).not.toContain("startCommand");
    expect(text).toContain("保存后的实现结论");

    const rejected = await app.request(`/api/handoffs/${sample.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...sample, conclusions: `token: ${SECRET}` }),
    });
    expect(rejected.status).toBe(400);
    expect(await readFile(file, "utf8")).not.toContain(SECRET);
    expect(calls).toEqual([]);

    const again = new HandoffStore(file, () => NOW);
    await again.load();
    expect(again.book.get(sample.id)?.conclusions).toContain("保存后的实现结论");
  });

  it("样例模式下双方一致可以直接确认，来源说明以 submission: 开头，并且不调用 MCP", async () => {
    const calls: string[] = [];
    const sample = new SampleMemory(NOW);
    const settings = await sampleSettings();
    const app = createApp(deps({ calls, settings, sample, handoffs: new HandoffStore(null, () => NOW) }));
    const loaded = await postSample(app, "agree");
    expect(loaded.status).toBe(200);
    const confirmed = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.agree}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId: "q-beijing" }),
    });
    expect(confirmed.status).toBe(200);
    const body = (await confirmed.json()) as {
      message: string;
      queued: boolean;
      stampedSourceDescription: string;
      receipt: { submissionId: string; status: string; mode: string };
      handoff: HandoffSheet;
    };
    expect(body.queued).toBe(false);
    expect(body.message).toContain("没有发送到 Graphiti");
    expect(body.receipt.status).toBe("queued");
    expect(body.receipt.mode).toBe("sample");
    expect(body.stampedSourceDescription).toMatch(/^submission:[0-9a-f-]{36} /);
    expect(body.stampedSourceDescription).toContain(body.receipt.submissionId);
    expect(body.handoff.writes.map((item) => item.submissionId)).toEqual([body.receipt.submissionId]);
    const episode = sample.episodes.find((item) => item.content.includes("最终决策"));
    expect(episode?.source_description).toBe(body.stampedSourceDescription);
    expect(episode?.content).toContain("Cursor（cursor-task-beijing-time）");
    expect(episode?.content).toContain("评审助手（review-task-beijing-time）");
    expect(episode?.content).not.toContain("最终选择：");
    expect(calls).toEqual([]);
  });

  it("分歧要先采纳，失败时保留实现结果", async () => {
    const calls: string[] = [];
    const sample = new SampleMemory(NOW);
    const settings = await sampleSettings();
    const app = createApp(deps({ calls, settings, sample }));
    expect((await postSample(app, "diverge")).status).toBe(200);
    const blocked = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.diverge}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId: "q-channel" }),
    });
    expect(blocked.status).toBe(400);
    const marked = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.diverge}/opinions/q-channel`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ disposition: "adopt", token: SECRET }),
    });
    expect(marked.status).toBe(200);
    const confirmed = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.diverge}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId: "q-channel", finalChoice: "改走现有写入回执" }),
    });
    expect(confirmed.status).toBe(200);
    const episode = sample.episodes.find((item) => item.content.includes("最终选择：改走现有写入回执"));
    expect(episode?.content).toContain("实现依据：");
    expect(episode?.content).toContain("评审依据：");
    expect(episode?.source_description).toMatch(/^submission:[0-9a-f-]{36} /);
    expect(JSON.stringify(await confirmed.json())).not.toContain(SECRET);

    expect((await postSample(app, "failed")).status).toBe(200);
    const failedWrite = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.failed}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId: "q-keep" }),
    });
    expect(failedWrite.status).toBe(400);
    const kept = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.failed}`);
    expect(kept.status).toBe(200);
    const keptBody = (await kept.json()) as { handoff: HandoffSheet };
    expect(keptBody.handoff.review?.status).toBe("failed");
    expect(keptBody.handoff.conclusions).toContain("实现栏仍可编辑");
    expect(keptBody.handoff.requirements).toContain("继续接力");
    expect(keptBody.handoff.writes).toEqual([]);
    expect(calls).toEqual([]);
    const remembered = sample.episodes.filter((item) => item.content.includes("评审失败"));
    expect(remembered).toEqual([]);
  });

  it("实时确认只调用一次 add_memory，提交标识在 source_description 开头", async () => {
    const seen: Array<{ name: string; source_description?: string; episode_body?: string }> = [];
    const transport: McpTransport = {
      async post(_url, body, sessionId) {
        const message = body as {
          id?: number;
          method?: string;
          params?: { name?: string; arguments?: { source_description?: string; episode_body?: string } };
        };
        if (message.method === "initialize") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: "2025-03-26", serverInfo: { name: "fake", version: "0.32.1" } },
          }, sessionId);
        }
        if (message.method === "notifications/initialized") {
          return { status: 202, contentType: "application/json", sessionId, body: "" };
        }
        if (message.method === "tools/call") {
          const name = message.params?.name ?? "";
          seen.push({
            name,
            source_description: message.params?.arguments?.source_description,
            episode_body: message.params?.arguments?.episode_body,
          });
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { status: "queued" } },
          });
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
      },
    };
    const app = createApp(
      deps({
        mcp: new McpClient(transport, () => "http://127.0.0.1:8765/mcp"),
        handoffs: new HandoffStore(null, () => NOW),
      }),
    );
    expect((await postSample(app, "agree")).status).toBe(200);
    const confirmed = await app.request(`/api/handoffs/${HANDOFF_SAMPLE_IDS.agree}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId: "q-nav" }),
    });
    expect(confirmed.status).toBe(200);
    const body = (await confirmed.json()) as { queued: boolean; message: string; stampedSourceDescription: string };
    expect(body.queued).toBe(true);
    expect(body.message).toContain("已入队");
    expect(seen.map((item) => item.name)).toEqual(["add_memory"]);
    expect(seen[0]?.source_description).toBe(body.stampedSourceDescription);
    expect(seen[0]?.source_description).toMatch(/^submission:[0-9a-f-]{36} /);
    expect(seen[0]?.episode_body).toContain("最终决策：");
    expect(seen.some((item) => item.name === "clear_graph")).toBe(false);
  });

  it("运行时把交接单写到设置旁边的 agent-handoffs.json", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoff-runtime-"));
    const { app } = await createRuntime(path.join(dir, "settings.json"));
    const response = await app.request("/api/handoffs/samples", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "failed" }),
    });
    expect(response.status).toBe(200);
    const text = await readFile(path.join(dir, "agent-handoffs.json"), "utf8");
    expect(text).toContain("cursor-task-review-keep");
    expect(text).toContain("评审没有跑完");
    const info = await stat(path.join(dir, "agent-handoffs.json"));
    expect(info.mode & 0o777).toBe(0o600);
  });
});
