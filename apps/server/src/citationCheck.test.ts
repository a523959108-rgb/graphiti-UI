import { describe, expect, it } from "vitest";
import {
  createCitationSampleDraft,
  SAMPLE_CITATION_BURIED,
  SAMPLE_CITATION_CURRENT,
  SAMPLE_CITATION_CURRENT_TEXT,
  SAMPLE_CITATION_EPISODE_CLOSED,
  SAMPLE_CITATION_EXPIRED,
  SAMPLE_CITATION_EXPIRED_AT,
  SAMPLE_CITATION_EXPIRED_NOW,
  SAMPLE_CITATION_EXPIRED_THEN,
  SAMPLE_CITATION_HISTORICAL,
  SAMPLE_CITATION_QUERY,
  SAMPLE_CITATION_TIMEOUT,
  SAMPLE_CITATION_TIMEOUT_TEXT,
  SAMPLE_CITATION_TOP_K,
  SampleMemory,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");

interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

function deps(partial: Partial<AppDeps> & { calls?: ToolCall[] } = {}): AppDeps {
  const calls = partial.calls ?? [];
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp:
      partial.mcp ??
      ({
        callTool: async (name: string, args: Record<string, unknown>) => {
          calls.push({ name, args });
          throw new Error("live mcp should not be called");
        },
      } as unknown as McpClient),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

function edge(uuid: string, fact: string, extra: Record<string, unknown> = {}) {
  return {
    uuid,
    name: "任务依据",
    fact,
    source_node_uuid: "source",
    target_node_uuid: "target",
    group_id: "main",
    created_at: "2026-04-01T00:00:00.000Z",
    valid_at: "2026-03-31T16:00:00.000Z",
    invalid_at: null,
    expired_at: null,
    episodes: ["episode-live"],
    ...extra,
  };
}

async function postJson(app: ReturnType<typeof createApp>, url: string, body: unknown) {
  return app.request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("派单前引用检查接口", () => {
  it("样例里按 UUID 核实五类结果，跌出 Top K 的事实不靠搜索", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ calls, settings }));
    const drafts = createCitationSampleDraft();

    const search = await postJson(app, "/api/query/facts", {
      query: SAMPLE_CITATION_QUERY,
      groupId: "main",
      limit: SAMPLE_CITATION_TOP_K,
    });
    const searchBody = (await search.json()) as { facts: Array<{ uuid: string }> };
    expect(search.status).toBe(200);
    expect(searchBody.facts.map((fact) => fact.uuid)).not.toContain(SAMPLE_CITATION_BURIED);

    const response = await postJson(app, "/api/task-citations/check", { citations: drafts });
    const body = (await response.json()) as {
      items: Array<{
        factUuid: string;
        bucket: string;
        verdict: string;
        keepSnapshot: boolean;
        previous: { fact: string };
        current: { fact: string; invalidAt: string | null; episodeUuids: string[] } | null;
        currentSources: Array<{ uuid: string; content: string | null }>;
      }>;
      summary: { current: number; expired: number; historical: number; unverifiable: number };
    };
    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
    expect(body.summary).toEqual({ current: 2, expired: 1, historical: 1, unverifiable: 1 });
    const buried = body.items.find((item) => item.factUuid === SAMPLE_CITATION_BURIED);
    expect(buried?.bucket).toBe("current");
    expect(buried?.verdict).toBe("current");
    const expired = body.items.find((item) => item.factUuid === SAMPLE_CITATION_EXPIRED);
    expect(expired?.previous.fact).toBe(SAMPLE_CITATION_EXPIRED_THEN);
    expect(expired?.current?.fact).toBe(SAMPLE_CITATION_EXPIRED_NOW);
    expect(expired?.current?.episodeUuids).toEqual([SAMPLE_CITATION_EPISODE_CLOSED]);
    expect(expired?.currentSources[0]?.content).toContain("窗口已经关闭");
    const historical = body.items.find((item) => item.factUuid === SAMPLE_CITATION_HISTORICAL);
    expect(historical?.bucket).toBe("historical");
    const timeout = body.items.find((item) => item.factUuid === SAMPLE_CITATION_TIMEOUT);
    expect(timeout?.keepSnapshot).toBe(true);
    expect(timeout?.current).toBeNull();
    expect(timeout?.previous.fact).toBe(SAMPLE_CITATION_TIMEOUT_TEXT);
  });

  it("更新草稿时超时的那条保留旧快照，已失效的那条改成当前依据", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings }));
    const drafts = createCitationSampleDraft();
    const response = await postJson(app, "/api/task-citations/apply", {
      citations: drafts,
      update: [
        { groupId: "main", factUuid: SAMPLE_CITATION_EXPIRED },
        { groupId: "main", factUuid: SAMPLE_CITATION_TIMEOUT },
      ],
    });
    const body = (await response.json()) as {
      updated: Array<{ factUuid: string }>;
      kept: Array<{ factUuid: string; reason: string }>;
      citations: Array<{ factUuid: string; fact: string; invalidAt: string | null }>;
    };
    expect(response.status).toBe(200);
    expect(body.updated.map((item) => item.factUuid)).toEqual([SAMPLE_CITATION_EXPIRED]);
    expect(body.kept[0]?.factUuid).toBe(SAMPLE_CITATION_TIMEOUT);
    expect(body.kept[0]?.reason).toContain("保留旧快照");
    expect(body.citations.find((item) => item.factUuid === SAMPLE_CITATION_EXPIRED)).toMatchObject({
      fact: SAMPLE_CITATION_EXPIRED_NOW,
      invalidAt: SAMPLE_CITATION_EXPIRED_AT,
    });
    expect(body.citations.find((item) => item.factUuid === SAMPLE_CITATION_TIMEOUT)?.fact).toBe(
      SAMPLE_CITATION_TIMEOUT_TEXT,
    );
    expect(body.citations.find((item) => item.factUuid === SAMPLE_CITATION_CURRENT)?.fact).toBe(
      SAMPLE_CITATION_CURRENT_TEXT,
    );
  });

  it("实时模式按 UUID 调 get_entity_edge，不走 Top K 搜索；单条超时不影响其余引用", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    const buriedId = "fact-buried-live";
    const timeoutId = "fact-timeout-live";
    const mcp = {
      callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "search_memory_facts") return { facts: [] };
        if (name === "get_episodes") {
          return {
            episodes: [
              {
                uuid: "episode-live",
                name: "现场来源",
                content: "按 UUID 读到的来源正文。",
                created_at: "2026-04-01T00:00:00.000Z",
                source: "text",
                source_description: "现场来源",
                group_id: "main",
              },
            ],
          };
        }
        if (name === "get_entity_edge" && args.uuid === timeoutId) {
          const error = new Error("The operation was aborted due to timeout");
          error.name = "TimeoutError";
          throw error;
        }
        if (name === "get_entity_edge" && args.uuid === buriedId) {
          return { edge: edge(buriedId, "跌出搜索结果后仍能按 UUID 读到。") };
        }
        throw new Error(`unexpected ${name}`);
      },
    } as unknown as McpClient;
    const app = createApp(deps({ calls, settings, mcp }));
    const response = await postJson(app, "/api/task-citations/check", {
      citations: [
        {
          groupId: "main",
          factUuid: buriedId,
          fact: "跌出搜索结果后仍能按 UUID 读到。",
          name: "任务依据",
          validAt: "2026-03-31T16:00:00.000Z",
          invalidAt: null,
          episodeUuids: ["episode-live"],
          historicalBackground: false,
        },
        {
          groupId: "main",
          factUuid: timeoutId,
          fact: "旧快照原文。",
          validAt: null,
          invalidAt: null,
          episodeUuids: ["episode-old"],
          historicalBackground: false,
        },
      ],
    });
    const body = (await response.json()) as {
      items: Array<{ factUuid: string; bucket: string; keepSnapshot: boolean; previous: { fact: string } }>;
    };
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.name)).not.toContain("search_memory_facts");
    expect(calls.filter((call) => call.name === "get_entity_edge").map((call) => call.args)).toEqual([
      { uuid: buriedId, group_id: "main" },
      { uuid: timeoutId, group_id: "main" },
    ]);
    expect(body.items.find((item) => item.factUuid === buriedId)?.bucket).toBe("current");
    const timeout = body.items.find((item) => item.factUuid === timeoutId);
    expect(timeout?.bucket).toBe("unverifiable");
    expect(timeout?.keepSnapshot).toBe(true);
    expect(timeout?.previous.fact).toBe("旧快照原文。");
  });

  it("来源列表失败时仍保留已经按 UUID 读到的事实", async () => {
    const mcp = {
      callTool: async (name: string) => {
        if (name === "get_entity_edge") return edge("fact-1", "依据还在。");
        throw new Error("get_episodes timed out");
      },
    } as unknown as McpClient;
    const app = createApp(deps({ mcp }));
    const response = await postJson(app, "/api/task-citations/check", {
      citations: [
        {
          groupId: "main",
          factUuid: "fact-1",
          fact: "依据还在。",
          episodeUuids: ["missing-episode"],
          historicalBackground: false,
        },
      ],
    });
    const body = (await response.json()) as {
      items: Array<{ verdict: string; previousSources: Array<{ missingNote: string | null }> }>;
    };
    expect(response.status).toBe(200);
    expect(body.items[0]?.verdict).toBe("current");
    expect(body.items[0]?.previousSources[0]?.missingNote).toContain("没有读到");
  });

  it("分组对不上时不把别的分组的事实写进结论", async () => {
    const mcp = {
      callTool: async (name: string) => {
        if (name === "get_episodes") return { episodes: [] };
        if (name === "get_entity_edge") return edge("fact-1", "实验室里的另一条。", { group_id: "lab" });
        throw new Error(name);
      },
    } as unknown as McpClient;
    const app = createApp(deps({ mcp }));
    const response = await postJson(app, "/api/task-citations/check", {
      citations: [{ groupId: "main", factUuid: "fact-1", fact: "草稿原文。", historicalBackground: false }],
    });
    const body = (await response.json()) as { items: Array<{ bucket: string; current: unknown; detail: string }> };
    expect(body.items[0]?.bucket).toBe("unverifiable");
    expect(body.items[0]?.current).toBeNull();
    expect(body.items[0]?.detail).toContain("不属于原来的分组");
  });

  it("原文里的密钥不会回到响应里", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ settings }));
    const response = await postJson(app, "/api/task-citations/check", {
      citations: [
        {
          groupId: "main",
          factUuid: SAMPLE_CITATION_CURRENT,
          fact: "token: abcdefghijk",
          historicalBackground: false,
        },
      ],
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("abcdefghijk");
    expect(text).toContain("[已隐藏]");
  });

  it("超过上限时拒绝，并且不调用 MCP", async () => {
    const calls: ToolCall[] = [];
    const app = createApp(deps({ calls }));
    const citations = Array.from({ length: 25 }, (_, index) => ({
      groupId: "main",
      factUuid: `fact-${index}`,
      fact: "一条引用",
      historicalBackground: false,
    }));
    const response = await postJson(app, "/api/task-citations/check", { citations });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });
});
