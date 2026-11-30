import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { ACTIVITY_SAMPLE_IDS, IMPORT_MIGRATION_SOURCE_ID, SampleMemory, UNKNOWN_SOURCE_LABEL } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { createRuntime } from "./runtime.js";
import { SettingsStore } from "./settingsStore.js";
import { SourceAliasStore } from "./sourceAliasStore.js";

const MIGRATION = "local-agent-migration import-ready";
const DRAFT = "共享记忆-可导入事实草稿.md (2026-11-30)";
const SECRET = "sk-abcdefghij";

type ToolCall = { name: string; arguments: Record<string, unknown> };

interface FeedBody {
  items: Array<{ uuid?: string; name: string; source: { id: string; label: string; sourceDescription: string } }>;
  sources: Array<{ id: string; label: string; count: number; sourceDescription: string }>;
}

interface CatalogBody {
  mode: string;
  note: string;
  rows: Array<{
    sourceDescription: string;
    label: string;
    id: string;
    origin: string;
    seen: boolean;
    count: number;
    agentName: string | null;
  }>;
  alias?: { sourceDescription: string; agentName: string | null };
}

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return { status: 200, contentType: "application/json", sessionId, body: JSON.stringify(body) };
}

function liveTransport(calls: ToolCall[], episodes: unknown[]): McpTransport {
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
}

function refusingTransport(calls: ToolCall[]): McpTransport {
  return {
    async post() {
      calls.push({ name: "unexpected", arguments: {} });
      throw new Error("样例不应该调用 MCP");
    },
  };
}

function deps(partial: Partial<AppDeps> = {}): AppDeps {
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => new Date("2026-11-30T12:00:00.000Z")),
    mcp: partial.mcp ?? new McpClient(refusingTransport([]), () => settings.current.mcpUrl),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(new Date("2026-11-30T12:00:00.000Z")),
    now: partial.now ?? (() => new Date("2026-11-30T12:00:00.000Z")),
    readLogFile: partial.readLogFile ?? (async () => ""),
    sourceAliases: partial.sourceAliases,
    receipts: partial.receipts,
    retrievalTests: partial.retrievalTests,
  };
}

type RequestApp = { request: ReturnType<typeof createApp>["request"] };

async function postJson(app: RequestApp, pathName: string, body: unknown) {
  return app.request(pathName, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function putAlias(
  app: RequestApp,
  sourceDescription: string,
  agentName: string | null,
  extra: Record<string, unknown> = {},
) {
  return app.request("/api/source-aliases", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceDescription, agentName, groupId: "main", ...extra }),
  });
}

describe("来源别名", () => {
  it("样例里把两条来源归到同一个 Agent，保存后活动流立刻换筛选和标签", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "source-aliases-"));
    const settingsFile = path.join(dir, "settings.json");
    const aliasFile = path.join(dir, "source-aliases.json");
    const settings = new SettingsStore(settingsFile);
    await settings.save({ mode: "sample" });
    const sourceAliases = new SourceAliasStore(aliasFile);
    await sourceAliases.load();
    const calls: ToolCall[] = [];
    const app = createApp(
      deps({
        settings,
        sourceAliases,
        mcp: new McpClient(refusingTransport(calls), () => settings.current.mcpUrl),
      }),
    );

    const listed = await app.request("/api/source-aliases?groupId=main");
    expect(listed.status).toBe(200);
    const catalog = (await listed.json()) as CatalogBody;
    expect(catalog.mode).toBe("sample");
    expect(catalog.note).toContain("北京时间");
    expect(catalog.rows.find((row) => row.sourceDescription === MIGRATION)).toMatchObject({
      seen: true,
      count: 2,
      origin: "builtin",
      label: "手动导入",
      id: IMPORT_MIGRATION_SOURCE_ID,
    });
    expect(catalog.rows.find((row) => row.sourceDescription === "Ori")).toMatchObject({
      seen: false,
      origin: "builtin",
      label: "Ori",
    });
    expect(calls).toEqual([]);

    const first = await putAlias(app, MIGRATION, "导入助手", { apiKey: SECRET, token: "drop-me" });
    expect(first.status).toBe(200);
    const second = await putAlias(app, DRAFT, "导入助手");
    expect(second.status).toBe(200);
    const saved = (await second.json()) as CatalogBody;
    expect(saved.alias).toEqual({ sourceDescription: DRAFT, agentName: "导入助手" });
    expect(saved.rows.find((row) => row.sourceDescription === MIGRATION)?.id).toBe("alias:导入助手");
    expect(saved.rows.find((row) => row.sourceDescription === DRAFT)?.id).toBe("alias:导入助手");
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    expect(JSON.stringify(saved)).not.toContain("apiKey");

    const merged = (await (await postJson(app, "/api/activity", { groupId: "main", sourceId: "alias:导入助手" })).json()) as FeedBody;
    expect(merged.sources.filter((source) => source.label === "导入助手")).toEqual([
      expect.objectContaining({ id: "alias:导入助手", count: 3 }),
    ]);
    expect(merged.items).toHaveLength(3);
    expect(merged.items.every((item) => item.source.label === "导入助手")).toBe(true);
    expect(new Set(merged.items.map((item) => item.source.sourceDescription))).toEqual(new Set([MIGRATION, DRAFT]));
    expect(merged.sources.find((source) => source.id === IMPORT_MIGRATION_SOURCE_ID)).toBeUndefined();

    const traced = await postJson(app, "/api/activity/trace", {
      groupId: "main",
      episodeUuid: ACTIVITY_SAMPLE_IDS.machines,
    });
    const tracedBody = (await traced.json()) as { source: { label: string } };
    expect(tracedBody.source.label).toBe("导入助手");

    await putAlias(app, MIGRATION, "归档助手");
    await putAlias(app, DRAFT, "归档助手");
    const renamed = (await (await postJson(app, "/api/activity", { groupId: "main" })).json()) as FeedBody;
    expect(renamed.sources.filter((source) => source.label === "导入助手")).toHaveLength(0);
    expect(renamed.sources.find((source) => source.label === "归档助手")).toMatchObject({ count: 3 });
    expect(renamed.items.filter((item) => item.source.sourceDescription === MIGRATION).every((item) => item.source.label === "归档助手")).toBe(true);

    const cleared = await putAlias(app, MIGRATION, null);
    expect(cleared.status).toBe(200);
    const unknown = (await (await postJson(app, "/api/activity", { groupId: "main", sourceId: "unknown" })).json()) as FeedBody;
    expect(unknown.sources.find((source) => source.id === "unknown")).toMatchObject({
      label: UNKNOWN_SOURCE_LABEL,
      count: 2,
    });
    expect(unknown.items.every((item) => item.source.label === UNKNOWN_SOURCE_LABEL)).toBe(true);
    expect(unknown.items.every((item) => item.source.sourceDescription === MIGRATION)).toBe(true);
    const stillNamed = unknown.sources.find((source) => source.label === "归档助手");
    expect(stillNamed?.count).toBe(1);

    expect(calls).toEqual([]);
    const info = await stat(aliasFile);
    expect(info.mode & 0o777).toBe(0o600);
    const text = await readFile(aliasFile, "utf8");
    expect(text).toContain("归档助手");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("token");

    const restarted = await createRuntime(settingsFile);
    const again = (await (await postJson(restarted.app, "/api/activity", { groupId: "main" })).json()) as FeedBody;
    expect(again.sources.find((source) => source.label === "归档助手")?.count).toBe(1);
    expect(again.items.filter((item) => item.source.sourceDescription === MIGRATION).every((item) => item.source.label === UNKNOWN_SOURCE_LABEL)).toBe(true);
    expect(again.items.filter((item) => item.source.sourceDescription === DRAFT).every((item) => item.source.label === "归档助手")).toBe(true);
  });

  it("载入时丢掉未声明字段，像密钥的名称拒绝保存", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "source-aliases-parse-"));
    const file = path.join(dir, "source-aliases.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        apiKey: SECRET,
        startCommand: ["should-drop"],
        aliases: [{ sourceDescription: "desk-note", agentName: "书房助手", token: SECRET, password: "hidden" }],
      }),
      "utf8",
    );
    const loaded = new SourceAliasStore(file);
    await loaded.load();
    expect(loaded.book.list()).toEqual([{ sourceDescription: "desk-note", agentName: "书房助手" }]);
    expect(JSON.stringify(loaded.book.list())).not.toContain(SECRET);
    expect(JSON.stringify(loaded.book.list())).not.toContain("password");
    await loaded.save({ sourceDescription: "desk-note", agentName: "书房助手" });
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);

    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings, sourceAliases: loaded }));
    const rejected = await putAlias(app, "OPENAI_API_KEY=sk-test-secret", "助手");
    expect(rejected.status).toBe(400);
    const rejectedName = await putAlias(app, "plain-source", SECRET);
    expect(rejectedName.status).toBe(400);
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("password");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("OPENAI_API_KEY");
    expect(text).toContain("书房助手");

    const again = new SourceAliasStore(file);
    await again.load();
    expect(again.book.list()).toEqual([{ sourceDescription: "desk-note", agentName: "书房助手" }]);
  });

  it("实时模式复用活动流的 get_episodes，前缀接近的说明不归并", async () => {
    const calls: ToolCall[] = [];
    const episodes = [
      {
        uuid: "exact",
        name: "正好",
        content: "正文",
        created_at: "2026-11-30T02:00:00.000Z",
        source: "text",
        source_description: "desk-note",
        group_id: "main",
      },
      {
        uuid: "padded",
        name: "带空白",
        content: "正文",
        created_at: "2026-11-30T03:00:00.000Z",
        source: "text",
        source_description: "  desk-note  ",
        group_id: "main",
      },
      {
        uuid: "prefix",
        name: "前缀",
        content: "正文",
        created_at: "2026-11-30T04:00:00.000Z",
        source: "text",
        source_description: "desk-note-extra",
        group_id: "main",
      },
      {
        uuid: "secret",
        name: "密钥说明",
        content: "正文",
        created_at: "2026-11-30T05:00:00.000Z",
        source: "text",
        source_description: SECRET,
        group_id: "main",
      },
    ];
    const settings = new SettingsStore(null);
    const app = createApp(
      deps({
        settings,
        mcp: new McpClient(liveTransport(calls, episodes), () => settings.current.mcpUrl),
      }),
    );
    const saved = await putAlias(app, "desk-note", "书房助手");
    expect(saved.status).toBe(200);
    const catalog = (await saved.json()) as CatalogBody;
    expect(JSON.stringify(catalog)).not.toContain(SECRET);
    expect(catalog.rows.find((row) => row.sourceDescription === "desk-note")).toMatchObject({
      seen: true,
      count: 2,
      label: "书房助手",
    });
    expect(catalog.rows.find((row) => row.sourceDescription === "desk-note-extra")?.label).toBe(UNKNOWN_SOURCE_LABEL);

    const filtered = (await (
      await postJson(app, "/api/activity", { groupId: "main", sourceId: "alias:书房助手" })
    ).json()) as FeedBody;
    expect(filtered.items.map((item) => item.uuid).sort()).toEqual(["exact", "padded"]);
    expect(filtered.items.every((item) => item.source.label === "书房助手")).toBe(true);
    expect(JSON.stringify(filtered)).not.toContain(SECRET);
    const all = (await (await postJson(app, "/api/activity", { groupId: "main" })).json()) as FeedBody;
    expect(all.items.find((item) => item.uuid === "prefix")?.source.label).toBe(UNKNOWN_SOURCE_LABEL);
    expect(all.sources.find((source) => source.label === "书房助手")?.count).toBe(2);
    expect(calls.every((call) => call.name === "get_episodes")).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]?.arguments).toMatchObject({ group_ids: "main", max_episodes: 30 });
    expect(calls.some((call) => call.name === "clear_graph")).toBe(false);
  });
});
