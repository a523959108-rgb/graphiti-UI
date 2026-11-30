import { describe, expect, it } from "vitest";
import {
  ACTIVITY_SAMPLE_IDS,
  IMPORT_DRAFT_SOURCE_ID,
  IMPORT_MIGRATION_SOURCE_ID,
  SampleMemory,
  SELFTEST_SOURCE_ID,
  UNKNOWN_SOURCE_LABEL,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";

const MIGRATION = "local-agent-migration import-ready";
const DRAFT = "共享记忆-可导入事实草稿.md (2026-11-30)";
const SELFTEST = "graphiti-memory self-test";
const FULL_NODE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TARGET_NODE = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const MISSING_EPISODE = "abababab-abab-4aba-8aba-abababababab";

type ToolCall = { name: string; arguments: Record<string, unknown> };

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId, body: JSON.stringify(body) };
}

function liveTransport(calls: ToolCall[]): McpTransport {
  const episodes = [
    {
      uuid: "ep-old",
      name: "共享记忆导入 1. 人与偏好",
      content: "OPENAI_API_KEY=sk-test-secret",
      created_at: "2026-11-30T01:00:00.000Z",
      source: "text",
      source_description: MIGRATION,
      group_id: "main",
    },
    {
      uuid: "ep-new",
      name: "未登记",
      content: "一条没有映射的片段。",
      created_at: "2026-11-30T09:00:00.000Z",
      source: "text",
      source_description: "unlisted-source-for-test",
      group_id: "main",
    },
    {
      uuid: "ep-mid",
      name: "共享记忆导入 4. 助手对照",
      content: "",
      created_at: "2026-11-30T05:00:00.000Z",
      source: "text",
      source_description: DRAFT,
      group_id: "main",
    },
    {
      uuid: "ep-none",
      name: "graphiti-selftest-41d39089",
      content: "自检正文",
      created_at: null,
      source: "text",
      source_description: SELFTEST,
      group_id: "main",
    },
  ];
  return {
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
        const args = message.params?.arguments ?? {};
        calls.push({ name, arguments: args });
        if (name === "get_episodes") {
          const group = String(args.group_ids ?? "");
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { episodes: group === "main" ? episodes : [] } },
          });
        }
        if (name === "get_episode_entities") {
          const uuids = Array.isArray(args.episode_uuids) ? args.episode_uuids : [];
          const edges = uuids.map((uuid) => ({
            uuid: `fact-${String(uuid)}`,
            name: "LINKS",
            fact: "实时溯源事实。",
            source_node_uuid: FULL_NODE,
            target_node_uuid: TARGET_NODE,
            group_id: "main",
            created_at: "2026-11-30T01:00:00.000Z",
            valid_at: "2026-11-30T01:00:00.000Z",
            invalid_at: null,
            expired_at: null,
            episodes: [uuid],
            attributes: { fact_embedding: [0.2] },
          }));
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              structuredContent: {
                nodes: [{ uuid: FULL_NODE, labels: ["Entity"], group_id: "main" }],
                edges,
              },
            },
          });
        }
      }
      return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
    },
  };
}

function deps(partial: Partial<AppDeps> = {}): AppDeps {
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => new Date("2026-11-30T12:00:00.000Z")),
    mcp: partial.mcp ?? new McpClient(liveTransport([]), () => settings.current.mcpUrl),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(new Date("2026-11-30T12:00:00.000Z")),
    now: partial.now ?? (() => new Date("2026-11-30T12:00:00.000Z")),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

describe("活动流 API", () => {
  it("样例按入库时间排序，可按分组和三种来源筛选，并且不调用 MCP", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings, mcp: new McpClient(liveTransport(calls), () => settings.current.mcpUrl) }));
    const response = await app.request("/api/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      mode: string;
      timezone: string;
      windowNote: string;
      items: Array<{ name: string; source: { label: string; sourceDescription: string }; contentAvailable: boolean }>;
      sources: Array<{ id: string; label: string; sourceDescription: string; count: number }>;
    };
    expect(body.mode).toBe("sample");
    expect(body.timezone).toBe("Asia/Shanghai");
    expect(body.windowNote).toContain("北京时间");
    expect(body.items.map((item) => item.name)).toEqual([
      "graphiti-selftest-41d39089",
      "共享记忆导入 4. 助手对照",
      "共享记忆导入 2. 机器与网络",
      "共享记忆导入 1. 人与偏好",
    ]);
    expect(body.sources.map((source) => source.sourceDescription)).toEqual([MIGRATION, DRAFT, SELFTEST]);
    expect(body.items.every((item) => item.contentAvailable === false)).toBe(true);
    expect(calls).toEqual([]);

    const filtered = await app.request("/api/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", sourceId: IMPORT_MIGRATION_SOURCE_ID }),
    });
    const filteredBody = (await filtered.json()) as {
      items: Array<{ source: { sourceDescription: string } }>;
      sources: unknown[];
    };
    expect(filteredBody.items).toHaveLength(2);
    expect(filteredBody.items.every((item) => item.source.sourceDescription === MIGRATION)).toBe(true);
    expect(filteredBody.sources).toHaveLength(3);

    const otherGroup = await app.request("/api/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "lab" }),
    });
    const otherBody = (await otherGroup.json()) as { items: unknown[] };
    expect(otherBody.items).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("样例溯源返回关联事实，来源 UUID 不截断，空正文说明范围", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const response = await createApp(
      deps({ settings, mcp: new McpClient(liveTransport(calls), () => settings.current.mcpUrl) }),
    ).request("/api/activity/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", episodeUuid: ACTIVITY_SAMPLE_IDS.machines }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      episodeUuid: string;
      found: boolean;
      contentAvailable: boolean;
      contentScope: string;
      facts: Array<{ source: { uuid: string; name: string | null; scope: string | null }; target: { uuid: string } }>;
    };
    expect(body.found).toBe(true);
    expect(body.episodeUuid).toBe(ACTIVITY_SAMPLE_IDS.machines);
    expect(body.contentAvailable).toBe(false);
    expect(body.contentScope).toContain("没有读到正文");
    expect(body.facts[0]?.source.uuid).toBe(ACTIVITY_SAMPLE_IDS.missingNode);
    expect(body.facts[0]?.source.uuid).not.toBe(ACTIVITY_SAMPLE_IDS.missingNode.slice(0, 8));
    expect(body.facts[0]?.source.name).toBeNull();
    expect(body.facts[0]?.source.scope).toContain("UUID 保持完整");
    expect(body.facts[0]?.target.uuid).toBe(ACTIVITY_SAMPLE_IDS.nodeB);
    expect(calls).toEqual([]);
  });

  it("实时活动流按入库时间排序，未识别来源为来源未知", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    const app = createApp(deps({ settings, mcp: new McpClient(liveTransport(calls), () => settings.current.mcpUrl) }));
    const response = await app.request("/api/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: Array<{ uuid: string; content: string | null; source: { label: string } }>;
      sources: Array<{ id: string; label: string }>;
    };
    expect(body.items.map((item) => item.uuid)).toEqual(["ep-new", "ep-mid", "ep-old", "ep-none"]);
    expect(body.sources.map((source) => source.id)).toEqual([
      IMPORT_MIGRATION_SOURCE_ID,
      IMPORT_DRAFT_SOURCE_ID,
      SELFTEST_SOURCE_ID,
      "unknown",
    ]);
    expect(JSON.stringify(body)).not.toContain("sk-test-secret");
    expect(JSON.stringify(body)).toContain("已隐藏");

    const unknown = await app.request("/api/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", sourceId: "unknown" }),
    });
    const unknownBody = (await unknown.json()) as {
      items: Array<{ uuid: string; source: { label: string } }>;
      sources: Array<{ id: string; label: string }>;
    };
    expect(unknownBody.sources.find((source) => source.id === "unknown")?.label).toBe(UNKNOWN_SOURCE_LABEL);
    expect(unknownBody.items.map((item) => item.uuid)).toEqual(["ep-new"]);
    expect(unknownBody.items[0]?.source.label).toBe(UNKNOWN_SOURCE_LABEL);
    expect(calls.map((call) => call.name)).toEqual(["get_episodes", "get_episodes"]);
    expect(calls[0]?.arguments.group_ids).toBe("main");
    expect(calls.some((call) => call.name === "clear_graph")).toBe(false);
  });

  it("实时溯源保留完整来源 UUID；窗口外的片段保留 UUID 并说明范围", async () => {
    const calls: ToolCall[] = [];
    const app = createApp(deps({ mcp: new McpClient(liveTransport(calls), () => "http://127.0.0.1:8765/mcp/") }));
    const found = await app.request("/api/activity/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", episodeUuid: "ep-old" }),
    });
    const foundBody = (await found.json()) as {
      episodeUuid: string;
      found: boolean;
      content: string | null;
      facts: Array<{ source: { uuid: string; name: string | null }; target: { uuid: string; name: string | null } }>;
    };
    expect(foundBody.found).toBe(true);
    expect(foundBody.episodeUuid).toBe("ep-old");
    expect(foundBody.content ?? "").not.toContain("sk-test-secret");
    expect(foundBody.content ?? "").toContain("已隐藏");
    expect(foundBody.facts[0]?.source.uuid).toBe(FULL_NODE);
    expect(foundBody.facts[0]?.source.name).toBeNull();
    expect(foundBody.facts[0]?.target.uuid).toBe(TARGET_NODE);
    expect(JSON.stringify(foundBody)).not.toContain("fact_embedding");
    const entityCall = calls.find((call) => call.name === "get_episode_entities");
    expect(entityCall?.arguments.episode_uuids).toEqual(["ep-old"]);

    const missing = await app.request("/api/activity/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", episodeUuid: MISSING_EPISODE }),
    });
    const missingBody = (await missing.json()) as { episodeUuid: string; found: boolean; contentScope: string; facts: unknown[] };
    expect(missingBody.found).toBe(false);
    expect(missingBody.episodeUuid).toBe(MISSING_EPISODE);
    expect(missingBody.contentScope).toContain("没有读到正文");
    expect(missingBody.contentScope).toContain("30");
    expect(missingBody.facts.length).toBeGreaterThan(0);
    const missingCall = calls.filter((call) => call.name === "get_episode_entities").at(-1);
    expect(missingCall?.arguments.episode_uuids).toEqual([MISSING_EPISODE]);
  });

  it("空的或过长的片段 UUID 被拒绝，并且不会发给 MCP", async () => {
    const calls: ToolCall[] = [];
    const app = createApp(deps({ mcp: new McpClient(liveTransport(calls), () => "http://127.0.0.1:8765/mcp/") }));
    const empty = await app.request("/api/activity/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", episodeUuid: "   " }),
    });
    expect(empty.status).toBe(400);
    const tooLong = await app.request("/api/activity/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: "main", episodeUuid: "a".repeat(200) }),
    });
    expect(tooLong.status).toBe(400);
    expect(calls).toEqual([]);
  });
});
