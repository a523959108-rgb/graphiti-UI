import { describe, expect, it, vi } from "vitest";
import {
  SAMPLE_ARCHIVED_EPISODE,
  SAMPLE_LAB_FACT,
  SAMPLE_LAB_GROUP,
  SAMPLE_LAB_NODE,
  SAMPLE_MULTI_FACT,
  SAMPLE_OLD_EPISODE,
  SAMPLE_OLD_FACT,
  SAMPLE_RECENT_EPISODE,
  SampleMemory,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return {
    status: 200,
    contentType: "application/json",
    sessionId,
    body: JSON.stringify(body),
  };
}

function scriptedTransport(calls: string[]): McpTransport {
  return {
    async post(_url, body, sessionId) {
      const message = body as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } };
      if (message.method === "initialize") {
        calls.push("initialize");
        return jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion,
            capabilities: {},
            serverInfo: { name: "fake-graphiti", version: "0.32.1" },
          },
        });
      }
      if (message.method === "notifications/initialized") {
        calls.push("initialized");
        return { status: 202, contentType: "application/json", sessionId, body: "" };
      }
      if (message.method === "tools/list") {
        calls.push("tools/list");
        return jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [
              { name: "get_status" },
              { name: "search_memory_facts" },
              { name: "search_nodes" },
              { name: "get_episodes" },
              { name: "add_memory" },
              { name: "clear_graph" },
            ],
          },
        });
      }
      if (message.method === "tools/call") {
        const name = message.params?.name ?? "";
        calls.push(name);
        if (name === "search_memory_facts") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    message: "Facts retrieved successfully",
                    facts: [
                      {
                        uuid: "fact-1",
                        name: "USES",
                        fact: "控制台使用共享记忆。",
                        fact_embedding: [0.1],
                        source_node_uuid: "a",
                        target_node_uuid: "b",
                        group_id: "main",
                        created_at: null,
                        valid_at: null,
                        invalid_at: null,
                        expired_at: null,
                        episodes: [],
                        attributes: {},
                      },
                    ],
                  }),
                },
              ],
            },
          });
        }
        if (name === "add_memory") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ message: "Episode '今日备忘' queued for processing in group 'main'" }),
                },
              ],
            },
          });
        }
        if (name === "get_status") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: JSON.stringify({ status: "ok", message: "connected to relate" }) }] },
          });
        }
        if (name === "get_episodes") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: JSON.stringify({ message: "ok", episodes: [] }) }] },
          });
        }
      }
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
}

function clientReturningError(calls: string[]): McpClient {
  return new McpClient(
    {
      async post(_url, body, sessionId) {
        const message = body as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } };
        if (message.method === "initialize") {
          calls.push("initialize");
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
    },
    () => "http://127.0.0.1:8765/mcp/",
  );
}

function clientReturningStructured(payload: unknown, calls: string[]): McpClient {
  return new McpClient(
    {
      async post(_url, body, sessionId) {
        const message = body as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } };
        if (message.method === "initialize") {
          calls.push("initialize");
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
            result: { structuredContent: payload },
          });
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
      },
    },
    () => "http://127.0.0.1:8765/mcp/",
  );
}

function clientWithBrokenProvenance(calls: string[]): McpClient {
  return new McpClient(
    {
      async post(_url, body, sessionId) {
        const message = body as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } };
        if (message.method === "initialize") {
          calls.push("initialize");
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
          if (name === "get_episode_entities") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: { structuredContent: { error: "provenance unavailable" } },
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
                      uuid: "ep-1",
                      name: "片段",
                      content: "内容",
                      created_at: null,
                      source: "text",
                      source_description: "",
                      group_id: "main",
                    },
                  ],
                },
              },
            });
          }
          if (name === "search_nodes") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                structuredContent: {
                  nodes: [
                    {
                      uuid: "node-1",
                      name: "控制台",
                      labels: ["Entity"],
                      created_at: null,
                      summary: null,
                      group_id: "main",
                      attributes: {},
                    },
                  ],
                },
              },
            });
          }
          if (name === "search_memory_facts") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                structuredContent: {
                  facts: [
                    {
                      uuid: "fact-1",
                      name: "USES",
                      fact: "控制台使用共享记忆。",
                      source_node_uuid: "node-1",
                      target_node_uuid: "node-2",
                      group_id: "main",
                      created_at: null,
                      valid_at: null,
                      invalid_at: null,
                      expired_at: null,
                      episodes: ["ep-1"],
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
    },
    () => "http://127.0.0.1:8765/mcp/",
  );
}

function deps(partial: Partial<AppDeps> & { calls?: string[] } = {}): AppDeps {
  const calls = partial.calls ?? [];
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => new Date("2026-11-30T04:00:00.000Z")),
    mcp: partial.mcp ?? new McpClient(scriptedTransport(calls), () => settings.current.mcpUrl),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(new Date("2026-11-30T04:00:00.000Z")),
    now: partial.now ?? (() => new Date("2026-11-30T04:00:00.000Z")),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

describe("本控制台 API", () => {
  it("健康检查不涉及 Graphiti", async () => {
    const response = await createApp(deps()).request("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: "graphiti-ui", bind: "loopback-only" });
  });

  it("拒绝 clear_graph，并且不发出 MCP 请求", async () => {
    const calls: string[] = [];
    const response = await createApp(deps({ calls })).request("/api/tools/call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "clear_graph", arguments: { group_ids: "main" } }),
    });
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("拒绝删除工具", async () => {
    for (const name of ["delete_episode", "delete_entity_edge"]) {
      const response = await createApp(deps()).request("/api/tools/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, arguments: { uuid: "x" } }),
      });
      expect(response.status).toBe(403);
    }
  });

  it("经假 MCP 查询事实时去掉嵌入", async () => {
    const calls: string[] = [];
    const response = await createApp(deps({ calls })).request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "共享记忆", groupId: "main", limit: 10 }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { facts: Array<Record<string, unknown>> };
    expect(body.facts[0]?.fact).toBe("控制台使用共享记忆。");
    expect(JSON.stringify(body)).not.toContain("fact_embedding");
    expect(calls).toContain("search_memory_facts");
  });

  it("写入成功的文案说明已经入队", async () => {
    const response = await createApp(deps()).request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "今日备忘",
        body: "记下一件还不能立刻搜到的事。",
        source: "text",
        sourceDescription: "graphiti-console",
        groupId: "main",
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { message: string };
    expect(body.message).toContain("入队");
    expect(body.message).not.toContain("已可搜索");
  });

  it("样例写入不会打到 MCP", async () => {
    const calls: string[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(deps({ calls, settings })).request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "样例", body: "只在内存里。", source: "text", groupId: "main" }),
    });
    const body = (await response.json()) as { message: string };
    expect(body.message).toContain("样例");
    expect(calls).toEqual([]);
  });

  it("端口已被占用时不会 spawn", async () => {
    const spawn = vi.fn();
    const processes = new ProcessControl(spawn);
    const settings = new SettingsStore(null);
    await settings.save({ startCommand: ["/usr/bin/false"] });
    const response = await createApp(
      deps({
        settings,
        processes,
        probe: async () => ({ listening: true, pid: 42, command: "python" }),
      }),
    ).request("/api/service/start", { method: "POST" });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("端口已有服务");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("停止按钮不会杀掉外来进程", async () => {
    const response = await createApp(deps()).request("/api/service/stop", { method: "POST" });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("不是由本控制台启动");
  });

  it("日志里的密钥赋值会被隐藏", async () => {
    const logs = new LogBuffer();
    logs.push("写入", false, "OPENAI_API_KEY=sk-test-secret");
    const response = await createApp(deps({ logs })).request("/api/logs");
    const body = (await response.json()) as { entries: Array<{ summary: string }> };
    expect(body.entries[0]?.summary).toBe("OPENAI_API_KEY=[已隐藏]");
  });

  it("端口未开时实时状态不调用 MCP", async () => {
    const calls: string[] = [];
    const response = await createApp(deps({ calls })).request("/api/status");
    const body = (await response.json()) as { mode: string; health: Array<{ id: string; state: string }> };
    expect(body.mode).toBe("live");
    expect(body.health.find((row) => row.id === "port")?.state).toBe("fail");
    expect(body.health.find((row) => row.id === "init")?.state).toBe("fail");
    expect(calls).toEqual([]);
  });

  it("样例图谱包含三种边，并说明这不是全图", async () => {
    const calls: string[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(deps({ calls, settings })).request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "", groupId: "main" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      notice: string;
      subgraph: { links: Array<{ state: string }>; nodes: unknown[] };
    };
    expect(body.notice).toContain("不是整张");
    expect(new Set(body.subgraph.links.map((link) => link.state))).toEqual(
      new Set(["active", "superseded", "retracted"]),
    );
    expect(body.subgraph.nodes.length).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });

  it("拒绝 Cypher 工具名，并且不发出 MCP 请求", async () => {
    for (const name of ["read_cypher", "query_cypher", "cypher"]) {
      const calls: string[] = [];
      const response = await createApp(deps({ calls })).request("/api/tools/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, arguments: { query: "MATCH (n) RETURN n" } }),
      });
      expect(response.status).toBe(403);
      expect(calls).toEqual([]);
    }
  });

  it("工具以普通结果返回 error 时不算写入成功，响应里没有密钥", async () => {
    const calls: string[] = [];
    const response = await createApp(deps({ calls, mcp: clientReturningError(calls) })).request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "今日备忘", body: "正文", source: "text", groupId: "main" }),
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: string; message?: string };
    expect(body.message ?? "").not.toContain("入队");
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
    expect(body.error).toContain("已隐藏");
    expect(calls).toContain("add_memory");
  });

  it("事实搜索失败时返回错误，而不是空列表", async () => {
    const calls: string[] = [];
    const response = await createApp(deps({ calls, mcp: clientReturningError(calls) })).request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "共享记忆", groupId: "main", limit: 10 }),
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: string; facts?: unknown };
    expect(body.facts).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
  });

  it("structuredContent.result 里的事实能被读出，而不是空列表", async () => {
    const calls: string[] = [];
    const response = await createApp(
      deps({
        calls,
        mcp: clientReturningStructured(
          {
            result: {
              message: "Facts retrieved successfully",
              facts: [
                {
                  uuid: "fact-wrapped",
                  name: "USES",
                  fact: "控制台使用共享记忆。",
                  fact_embedding: [0.2],
                  source_node_uuid: "a",
                  target_node_uuid: "b",
                  group_id: "main",
                  created_at: null,
                  valid_at: null,
                  invalid_at: null,
                  expired_at: null,
                  episodes: [],
                  attributes: {},
                },
              ],
            },
          },
          calls,
        ),
      }),
    ).request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "共享记忆", groupId: "main", limit: 10 }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { facts: Array<{ uuid: string; fact: string }> };
    expect(body.facts).toEqual([expect.objectContaining({ uuid: "fact-wrapped", fact: "控制台使用共享记忆。" })]);
    expect(JSON.stringify(body)).not.toContain("fact_embedding");
  });

  it("result 包层里的搜索 error 不是空列表", async () => {
    const calls: string[] = [];
    const response = await createApp(
      deps({
        calls,
        mcp: clientReturningStructured({ result: { error: "搜索失败 OPENAI_API_KEY=sk-test-secret" } }, calls),
      }),
    ).request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "共享记忆", groupId: "main", limit: 10 }),
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: string; facts?: unknown };
    expect(body.facts).toBeUndefined();
    expect(body.error).toContain("已隐藏");
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
    expect(calls).toContain("search_memory_facts");
  });

  it("没有 error 的空 result.facts 仍是成功的空搜索", async () => {
    const calls: string[] = [];
    const response = await createApp(
      deps({
        calls,
        mcp: clientReturningStructured({ result: { message: "ok", facts: [] } }, calls),
      }),
    ).request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "没有命中", groupId: "main", limit: 10 }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { facts: unknown[] };
    expect(body.facts).toEqual([]);
  });

  it("result 包层里的写入 error 不算已入队", async () => {
    const calls: string[] = [];
    const response = await createApp(
      deps({
        calls,
        mcp: clientReturningStructured({ result: { error: "队列拒绝 OPENAI_API_KEY=sk-test-secret" } }, calls),
      }),
    ).request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "今日备忘", body: "正文", source: "text", groupId: "main" }),
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: string; message?: string; queued?: boolean };
    expect(body.queued).not.toBe(true);
    expect(body.message ?? "").not.toContain("入队");
    expect(body.error).toContain("已隐藏");
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
    expect(calls).toContain("add_memory");
  });

  it("片段溯源失败时仍然返回搜索子图", async () => {
    const calls: string[] = [];
    const response = await createApp(deps({ calls, mcp: clientWithBrokenProvenance(calls) })).request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "共享记忆", groupId: "main" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { notice: string; subgraph: { nodes: unknown[]; links: unknown[] } };
    expect(body.notice).toContain("不是整张");
    expect(body.notice).toContain("片段溯源没有取到");
    expect(body.subgraph.nodes.length).toBeGreaterThan(0);
    expect(calls).toContain("search_memory_facts");
    expect(calls).not.toContain("clear_graph");
  });

  it("日志接口会再脱敏一次，并拒绝反射跨域来源", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ logFilePath: "/var/log/mcp.log" });
    const response = await createApp(
      deps({ settings, readLogFile: async () => 'OPENAI_API_KEY="super-secret-value"' }),
    ).request("/api/logs", { headers: { origin: "http://evil.example" } });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await response.json()) as { file: { text: string } };
    expect(body.file.text).toBe('OPENAI_API_KEY="[已隐藏]"');
    expect(body.file.text).not.toContain("super-secret-value");
  });

  it("样例图谱按分组和 UUID 定位默认会隐藏的失效边", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(deps({ settings })).request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "没有这个词",
        groupId: SAMPLE_LAB_GROUP,
        focus: { kind: "fact", uuid: SAMPLE_LAB_FACT },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      focus: { found: boolean; hiddenByDefault: boolean; groupId: string };
      subgraph: { links: Array<{ id: string; groupId: string; state: string; temporal: string }> };
    };
    expect(body.focus.found).toBe(true);
    expect(body.focus.hiddenByDefault).toBe(true);
    expect(body.focus.groupId).toBe(SAMPLE_LAB_GROUP);
    expect(body.subgraph.links.map((link) => link.id)).toContain(SAMPLE_LAB_FACT);
    const link = body.subgraph.links.find((item) => item.id === SAMPLE_LAB_FACT);
    expect(link?.groupId).toBe(SAMPLE_LAB_GROUP);
    expect(link?.state).not.toBe("active");
    expect(link?.temporal).toBe("expired");
  });

  it("样例图谱按片段 UUID 补上早于最近 8 条的关联边", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings }));
    const plain = await app.request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "", groupId: "main" }),
    });
    const plainBody = (await plain.json()) as {
      subgraph: { episodes: Array<{ uuid: string }>; links: Array<{ id: string }> };
    };
    expect(plainBody.subgraph.episodes.some((episode) => episode.uuid === SAMPLE_OLD_EPISODE)).toBe(false);
    expect(plainBody.subgraph.links.some((link) => link.id === SAMPLE_OLD_FACT)).toBe(false);

    const focused = await app.request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "",
        groupId: "main",
        focus: { kind: "episode", uuid: SAMPLE_OLD_EPISODE },
      }),
    });
    expect(focused.status).toBe(200);
    const body = (await focused.json()) as {
      focus: { found: boolean; episode: { content: string } | null; rangeNote: string | null };
      subgraph: { links: Array<{ id: string }>; episodes: Array<{ uuid: string }> };
    };
    expect(body.focus.found).toBe(true);
    expect(body.focus.episode?.content).toContain("早于最近八条");
    expect(body.focus.rangeNote).toBeNull();
    expect(body.subgraph.links.some((link) => link.id === SAMPLE_OLD_FACT)).toBe(true);
    expect(body.subgraph.episodes.some((episode) => episode.uuid === SAMPLE_OLD_EPISODE)).toBe(true);
  });

  it("读不到旧片段正文时保留 UUID，并能反查关联事实", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(deps({ settings })).request("/api/episodes/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        groupId: "main",
        uuids: [SAMPLE_RECENT_EPISODE, SAMPLE_OLD_EPISODE, SAMPLE_ARCHIVED_EPISODE],
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      episodes: Array<{ uuid: string; content: string; source_description: string; created_at: string | null }>;
      missing: string[];
      rangeNote: string;
      facts: Array<{ uuid: string; episodes: string[]; temporal: string }>;
    };
    expect(body.episodes.map((episode) => episode.uuid).sort()).toEqual(
      [SAMPLE_OLD_EPISODE, SAMPLE_RECENT_EPISODE].sort(),
    );
    expect(body.episodes.find((episode) => episode.uuid === SAMPLE_RECENT_EPISODE)?.content).toContain("共享记忆");
    expect(body.episodes.find((episode) => episode.uuid === SAMPLE_OLD_EPISODE)?.source_description).toBe("超出最近八条");
    expect(body.missing).toEqual([SAMPLE_ARCHIVED_EPISODE]);
    expect(body.rangeNote).toContain("30");
    const multi = body.facts.find((fact) => fact.uuid === SAMPLE_MULTI_FACT);
    expect(multi?.episodes).toEqual([SAMPLE_RECENT_EPISODE, SAMPLE_OLD_EPISODE, SAMPLE_ARCHIVED_EPISODE]);
    expect(multi?.temporal).toBe("current");
    expect(body.facts.some((fact) => fact.uuid === SAMPLE_OLD_FACT)).toBe(true);
  });

  it("样例节点跳转留在请求的分组里", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(deps({ settings })).request("/api/graph", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "zzzz",
        groupId: SAMPLE_LAB_GROUP,
        focus: { kind: "node", uuid: SAMPLE_LAB_NODE },
      }),
    });
    const body = (await response.json()) as {
      focus: { found: boolean };
      subgraph: { nodes: Array<{ id: string; name: string; groupId: string }> };
    };
    expect(body.focus.found).toBe(true);
    expect(body.subgraph.nodes.find((node) => node.id === SAMPLE_LAB_NODE)).toMatchObject({
      name: "实验室节点",
      groupId: SAMPLE_LAB_GROUP,
    });
  });

  it("referenceTime 会传给 add_memory，非法时间不会发请求", async () => {
    const seen: Array<{ name?: string; arguments?: Record<string, unknown> }> = [];
    const mcp = new McpClient(
      {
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
            seen.push({ name: message.params?.name, arguments: message.params?.arguments });
            return jsonResponse({
              jsonrpc: "2.0",
              id: message.id,
              result: { structuredContent: { result: { message: "queued" } } },
            });
          }
          return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
        },
      },
      () => "http://127.0.0.1:8765/mcp/",
    );
    const ok = await createApp(deps({ mcp })).request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "将来",
        body: "这件事还没发生。",
        source: "text",
        groupId: "main",
        referenceTime: "2027-06-01T00:00:00.000Z",
      }),
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { message: string };
    expect(okBody.message).toContain("入队");
    expect(seen[0]?.name).toBe("add_memory");
    expect(seen[0]?.arguments?.reference_time).toBe("2027-06-01T00:00:00.000Z");

    const calls: string[] = [];
    const rejected = await createApp(deps({ calls })).request("/api/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "坏时间",
        body: "不该发出去。",
        source: "text",
        groupId: "main",
        referenceTime: "昨天",
      }),
    });
    expect(rejected.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("样例模式下的状态检查不调用 MCP", async () => {
    const calls: string[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(deps({ calls, settings })).request("/api/status");
    const body = (await response.json()) as { mode: string; health: Array<{ id: string; state: string }> };
    expect(body.mode).toBe("sample");
    expect(body.health.find((row) => row.id === "init")?.state).toBe("skipped");
    expect(calls).toEqual([]);
  });
});
