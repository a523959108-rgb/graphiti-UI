import { describe, expect, it, vi } from "vitest";
import { SampleMemory } from "@graphiti-ui/domain";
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
