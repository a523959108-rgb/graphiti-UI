import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SAMPLE_OLD_FACT, SampleMemory, buildCorrectionDraft } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId, body: JSON.stringify(body) };
}

function deps(partial: Partial<AppDeps> & { calls?: string[] } = {}): AppDeps {
  const calls = partial.calls ?? [];
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp: partial.mcp ?? new McpClient(scriptedTransport(calls), () => settings.current.mcpUrl),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    receipts: partial.receipts,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

function scriptedTransport(calls: string[]): McpTransport {
  return {
    async post(_url, body, sessionId) {
      const message = body as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } };
      if (message.method === "initialize") {
        return jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fake", version: "0.32.1" } },
        });
      }
      if (message.method === "notifications/initialized") {
        return { status: 202, contentType: "application/json", sessionId, body: "" };
      }
      if (message.method === "tools/call") calls.push(message.params?.name ?? "");
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
}

async function postMemory(app: ReturnType<typeof createApp>, body: Record<string, unknown>) {
  return app.request("/api/memory", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("写入回执", () => {
  it("样例里两条同名记忆按提交标识分开，核对不会打到 MCP", async () => {
    const calls: string[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const sample = new SampleMemory(NOW);
    sample.episodes.unshift({
      uuid: "decoy-episode",
      name: "同名备忘",
      content: "只是同名，没有提交标识",
      created_at: "2026-11-30T06:00:00.000Z",
      source: "text",
      source_description: "graphiti-console",
      group_id: "main",
    });
    const app = createApp(deps({ calls, settings, sample }));
    const first = await postMemory(app, { name: "同名备忘", body: "第一件同名的事", source: "text", groupId: "main" });
    const second = await postMemory(app, { name: "同名备忘", body: "第二件同名的事", source: "text", groupId: "lab" });
    const firstBody = (await first.json()) as { receipt: { submissionId: string; status: string; groupId: string; submittedAt: string } };
    const secondBody = (await second.json()) as { receipt: { submissionId: string; groupId: string } };
    expect(firstBody.receipt.submissionId).not.toBe(secondBody.receipt.submissionId);
    expect(firstBody.receipt.status).toBe("queued");
    expect(firstBody.receipt.groupId).toBe("main");
    expect(secondBody.receipt.groupId).toBe("lab");
    expect(firstBody.receipt.submittedAt).toBe(NOW.toISOString());

    const checkedFirst = await app.request(`/api/receipts/${firstBody.receipt.submissionId}/check`, { method: "POST" });
    const checkedSecond = await app.request(`/api/receipts/${secondBody.receipt.submissionId}/check`, { method: "POST" });
    const left = (await checkedFirst.json()) as { resubmitted: boolean; receipt: { statusLabel: string; episodeUuid: string } };
    const right = (await checkedSecond.json()) as { receipt: { statusLabel: string; episodeUuid: string } };
    expect(left.resubmitted).toBe(false);
    expect(left.receipt.statusLabel).toBe("已找到对应片段");
    expect(right.receipt.statusLabel).toBe("已找到对应片段");
    expect(left.receipt.episodeUuid).not.toBe(right.receipt.episodeUuid);
    expect(left.receipt.episodeUuid).not.toBe("decoy-episode");
    expect(sample.episodes.find((episode) => episode.uuid === left.receipt.episodeUuid)?.content).toContain("第一件");
    expect(sample.episodes.find((episode) => episode.uuid === right.receipt.episodeUuid)?.content).toContain("第二件");
    expect(calls).toEqual([]);
  });

  it("超时提供查一下是否已提交，并且不会自动再提交", async () => {
    const calls: string[] = [];
    let episodes: Array<Record<string, unknown>> = [];
    const transport: McpTransport = {
      async post(_url, body, sessionId) {
        const message = body as {
          id?: number;
          method?: string;
          params?: { name?: string; arguments?: { source_description?: string }; protocolVersion?: string };
        };
        if (message.method === "initialize") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fake", version: "0.32.1" } },
          });
        }
        if (message.method === "notifications/initialized") {
          return { status: 202, contentType: "application/json", sessionId, body: "" };
        }
        if (message.method === "tools/call") {
          const name = message.params?.name ?? "";
          calls.push(name);
          if (name === "add_memory") {
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          if (name === "get_episodes") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: { structuredContent: { episodes } },
            });
          }
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
      },
    };
    const app = createApp(deps({ mcp: new McpClient(transport, () => "http://127.0.0.1:8765/mcp/") }));
    const timedOut = await postMemory(app, {
      name: "可能已入队",
      body: "超时前也许已经交出去了。",
      source: "text",
      sourceDescription: "graphiti-console",
      groupId: "main",
    });
    expect(timedOut.status).toBe(504);
    const failure = (await timedOut.json()) as {
      queued: boolean;
      unconfirmed: boolean;
      resubmitted: boolean;
      checkHint: string;
      message: string;
      receipt: { submissionId: string; status: string; groupId: string; submittedAt: string };
    };
    expect(failure.queued).toBe(false);
    expect(failure.unconfirmed).toBe(true);
    expect(failure.resubmitted).toBe(false);
    expect(failure.checkHint).toBe("查一下是否已提交");
    expect(failure.message).toContain("不会自动重新提交");
    expect(failure.receipt.status).toBe("unconfirmed");
    expect(failure.receipt.groupId).toBe("main");
    expect(failure.receipt.submittedAt).toBe(NOW.toISOString());
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);

    episodes = [
      {
        uuid: "same-name-only",
        name: "可能已入队",
        content: "只有名称一样",
        created_at: NOW.toISOString(),
        source: "text",
        source_description: "graphiti-console",
        group_id: "main",
      },
    ];
    const missed = await app.request(`/api/receipts/${failure.receipt.submissionId}/check`, { method: "POST" });
    const missedBody = (await missed.json()) as { resubmitted: boolean; receipt: { status: string; statusLabel: string } };
    expect(missedBody.resubmitted).toBe(false);
    expect(missedBody.receipt.status).toBe("unconfirmed");
    expect(missedBody.receipt.statusLabel).toBe("暂未确认");

    episodes = [
      {
        uuid: "ep-found",
        name: "可能已入队",
        content: "超时前也许已经交出去了。",
        created_at: NOW.toISOString(),
        source: "text",
        source_description: `submission:${failure.receipt.submissionId} graphiti-console`,
        group_id: "main",
      },
    ];
    const found = await app.request(`/api/receipts/${failure.receipt.submissionId}/check`, { method: "POST" });
    const foundBody = (await found.json()) as { receipt: { statusLabel: string; episodeUuid: string } };
    expect(foundBody.receipt.statusLabel).toBe("已找到对应片段");
    expect(foundBody.receipt.episodeUuid).toBe("ep-found");
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);
    expect(calls).not.toContain("clear_graph");
  });

  it("工具返回的非空 error 不会留下已入队回执", async () => {
    const calls: string[] = [];
    const transport: McpTransport = {
      async post(_url, body, sessionId) {
        const message = body as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } };
        if (message.method === "initialize") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fake", version: "0.32.1" } },
          });
        }
        if (message.method === "notifications/initialized") {
          return { status: 202, contentType: "application/json", sessionId, body: "" };
        }
        if (message.method === "tools/call") {
          calls.push(message.params?.name ?? "");
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { error: "OPENAI_API_KEY=sk-test-secret" } },
          });
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
      },
    };
    const app = createApp(deps({ calls, mcp: new McpClient(transport, () => "http://127.0.0.1:8765/mcp/") }));
    const response = await postMemory(app, { name: "今日备忘", body: "正文", source: "text", groupId: "main" });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: string; message?: string; receipt?: unknown };
    expect(body.receipt).toBeUndefined();
    expect(body.message ?? "").not.toContain("入队");
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
    const listed = await app.request("/api/receipts");
    const list = (await listed.json()) as { receipts: unknown[] };
    expect(list.receipts).toEqual([]);
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);
  });

  it("非法 referenceTime 不会留下回执，也不会发出 MCP", async () => {
    const calls: string[] = [];
    const app = createApp(deps({ calls }));
    const response = await postMemory(app, {
      name: "坏时间",
      body: "不该发出去。",
      source: "text",
      groupId: "main",
      referenceTime: "昨天",
    });
    expect(response.status).toBe(400);
    const listed = await app.request("/api/receipts");
    const list = (await listed.json()) as { receipts: unknown[] };
    expect(list.receipts).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("本地回执文件不包含密钥", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-receipts-"));
    const file = path.join(dir, "receipts.json");
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings, receipts: new ReceiptStore(file, () => NOW) }));
    const response = await postMemory(app, {
      name: "密钥摘录",
      body: "正文 OPENAI_API_KEY=sk-test-secret",
      source: "text",
      sourceDescription: "token=sk-test-secret",
      groupId: "main",
    });
    expect(response.status).toBe(200);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("sk-test-secret");
    expect(text).toContain("[已隐藏]");
    const reloaded = new ReceiptStore(file, () => NOW);
    await reloaded.load();
    expect(reloaded.book.list()[0]?.groupId).toBe("main");
    expect(reloaded.book.list()[0]?.submittedAt).toBe(NOW.toISOString());
  });
});

describe("更正记忆", () => {
  it("样例更正预填原事实、分组和来源，回执可以并排对照，且不删除旧事实", async () => {
    const calls: string[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const sample = new SampleMemory(NOW);
    const original = sample.facts.find((fact) => fact.uuid === SAMPLE_OLD_FACT);
    if (!original) throw new Error("样例里缺少原事实");
    const draft = buildCorrectionDraft({
      uuid: original.uuid,
      name: original.name,
      fact: original.fact,
      groupId: original.group_id,
      source: "message",
      sourceDescription: "超出最近八条",
      validAt: original.valid_at,
      invalidAt: original.invalid_at,
    });
    const app = createApp(deps({ calls, settings, sample }));
    const response = await postMemory(app, {
      name: draft.name,
      body: "更正：早于最近窗口的片段说的是另一件事。",
      groupId: draft.groupId,
      source: draft.source,
      sourceDescription: draft.sourceDescription,
      referenceTime: "2027-06-01T00:00:00.000Z",
      correction: draft.original,
    });
    expect(response.status).toBe(200);
    const written = (await response.json()) as {
      message: string;
      receipt: { submissionId: string; kind: string; status: string; original: { fact: string; groupId: string; source: string; sourceDescription: string } };
    };
    expect(written.message).toContain("样例");
    expect(written.receipt.kind).toBe("correction");
    expect(written.receipt.status).toBe("queued");
    expect(written.receipt.original.fact).toBe(original.fact);
    expect(written.receipt.original.groupId).toBe("main");
    expect(written.receipt.original.source).toBe("message");
    expect(written.receipt.original.sourceDescription).toBe("超出最近八条");
    expect(sample.facts.find((fact) => fact.uuid === SAMPLE_OLD_FACT)?.invalid_at).toBeNull();

    const checked = await app.request(`/api/receipts/${written.receipt.submissionId}/check`, { method: "POST" });
    expect(checked.status).toBe(200);
    const comparison = await app.request(`/api/receipts/${written.receipt.submissionId}/comparison`);
    expect(comparison.status).toBe(200);
    const view = (await comparison.json()) as {
      original: { fact: string; groupId: string; source: string; sourceDescription: string; temporal: string };
      matched: { contentExcerpt: string; facts: Array<{ fact: string; validAt: string; temporal: string }> };
      note: string;
    };
    expect(view.original.fact).toBe(original.fact);
    expect(view.original.groupId).toBe("main");
    expect(view.original.source).toBe("message");
    expect(view.original.sourceDescription).toBe("超出最近八条");
    expect(view.original.temporal).toBe("current");
    expect(view.matched.contentExcerpt).toContain("更正：");
    expect(view.matched.facts[0]?.fact).toContain("更正：");
    expect(view.matched.facts[0]?.validAt).toBe("2027-06-01T00:00:00.000Z");
    expect(view.note).toContain("不会删除或覆盖");
    expect(calls).toEqual([]);
  });

  it("实时更正仍把 referenceTime 交给 add_memory，并排看到旧事实已失效", async () => {
    const calls: string[] = [];
    let stamped = "";
    let referenceTime = "";
    const transport: McpTransport = {
      async post(_url, body, sessionId) {
        const message = body as {
          id?: number;
          method?: string;
          params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string };
        };
        if (message.method === "initialize") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fake", version: "0.32.1" } },
          });
        }
        if (message.method === "notifications/initialized") {
          return { status: 202, contentType: "application/json", sessionId, body: "" };
        }
        if (message.method === "tools/call") {
          const name = message.params?.name ?? "";
          calls.push(name);
          const args = message.params?.arguments ?? {};
          if (name === "add_memory") {
            stamped = String(args.source_description ?? "");
            referenceTime = String(args.reference_time ?? "");
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: { structuredContent: { result: { message: "queued" } } },
            });
          }
          if (name === "get_episodes") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                structuredContent: {
                  episodes: [
                    {
                      uuid: "ep-new",
                      name: "RECALLS",
                      content: "更正后的说法。",
                      created_at: NOW.toISOString(),
                      source: "text",
                      source_description: stamped,
                      group_id: "main",
                    },
                  ],
                },
              },
            });
          }
          if (name === "get_entity_edge") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                structuredContent: {
                  uuid: "fact-old",
                  name: "RECALLS",
                  fact: "旧事实已经不再成立。",
                  source_node_uuid: "a",
                  target_node_uuid: "b",
                  group_id: "main",
                  created_at: "2026-11-21T02:00:00.000Z",
                  valid_at: "2026-11-21T02:00:00.000Z",
                  invalid_at: "2026-11-30T03:00:00.000Z",
                  expired_at: null,
                  episodes: ["ep-old"],
                  attributes: {},
                },
              },
            });
          }
          if (name === "get_episode_entities") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                structuredContent: {
                  edges: [
                    {
                      uuid: "fact-new",
                      name: "RECALLS",
                      fact: "更正后的说法。",
                      source_node_uuid: "a",
                      target_node_uuid: "b",
                      group_id: "main",
                      created_at: NOW.toISOString(),
                      valid_at: "2027-06-01T00:00:00.000Z",
                      invalid_at: null,
                      expired_at: null,
                      episodes: ["ep-new"],
                      attributes: {},
                    },
                  ],
                },
              },
            });
          }
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
      },
    };
    const app = createApp(deps({ mcp: new McpClient(transport, () => "http://127.0.0.1:8765/mcp/") }));
    const response = await postMemory(app, {
      name: "RECALLS",
      body: "更正后的说法。",
      groupId: "main",
      source: "text",
      sourceDescription: "手工更正",
      referenceTime: "2027-06-01T00:00:00.000Z",
      correction: {
        uuid: "fact-old",
        name: "RECALLS",
        fact: "旧事实已经不再成立。",
        groupId: "main",
        source: "text",
        sourceDescription: "手工更正",
        validAt: "2026-11-21T02:00:00.000Z",
        invalidAt: null,
      },
    });
    expect(response.status).toBe(200);
    const written = (await response.json()) as { receipt: { submissionId: string } };
    expect(stamped.startsWith(`submission:${written.receipt.submissionId}`)).toBe(true);
    expect(referenceTime).toBe("2027-06-01T00:00:00.000Z");
    const checked = await app.request(`/api/receipts/${written.receipt.submissionId}/check`, { method: "POST" });
    expect(checked.status).toBe(200);
    const comparison = await app.request(`/api/receipts/${written.receipt.submissionId}/comparison`);
    const view = (await comparison.json()) as {
      original: { fact: string; temporal: string; temporalLabel: string };
      matched: { episodeUuid: string; facts: Array<{ fact: string }> };
    };
    expect(view.original.fact).toBe("旧事实已经不再成立。");
    expect(view.original.temporal).toBe("expired");
    expect(view.original.temporalLabel).toBe("已失效");
    expect(view.matched.episodeUuid).toBe("ep-new");
    expect(view.matched.facts[0]?.fact).toBe("更正后的说法。");
    expect(calls.filter((name) => name === "add_memory")).toHaveLength(1);
    expect(calls).not.toContain("clear_graph");
    expect(calls).not.toContain("delete_episode");
    expect(calls).not.toContain("delete_entity_edge");
  });
});
