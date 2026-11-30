import { describe, expect, it } from "vitest";
import { ToolDeniedError } from "./errors.js";
import { assertAllowedTool } from "./allowlist.js";
import { SettingsError } from "./errors.js";
import { parseSettings } from "./settings.js";
import { parseSseMessage, unwrapToolResult } from "./mcpParse.js";
import { buildAddMemoryArgs, buildFactQuery } from "./args.js";
import {
  SAMPLE_ARCHIVED_EPISODE,
  SAMPLE_LAB_FACT,
  SAMPLE_LAB_GROUP,
  SAMPLE_MULTI_FACT,
  SAMPLE_OLD_EPISODE,
  SAMPLE_RECENT_EPISODE,
  SampleMemory,
} from "./sample.js";
import { isFactActive, temporalPhase } from "./temporal.js";

describe("工具白名单", () => {
  it("拒绝清空和删除", () => {
    for (const name of ["clear_graph", "delete_episode", "delete_entity_edge", "read_cypher", "query_cypher"]) {
      expect(() => assertAllowedTool(name)).toThrow(ToolDeniedError);
    }
    expect(assertAllowedTool("add_memory")).toBe("add_memory");
  });
});

describe("设置", () => {
  it("拒绝公网 MCP 和 .env 日志", () => {
    expect(() => parseSettings({ mcpUrl: "http://10.0.0.8:8765/mcp/" })).toThrow(SettingsError);
    expect(() => parseSettings({ logFilePath: "/tmp/project/.env" })).toThrow(/\.env/);
    expect(() => parseSettings({ mode: "demo" })).toThrow(/模式/);
  });

  it("接受回环地址和空启动命令，并把尾斜杠收成实机要的形式", () => {
    const settings = parseSettings({ mcpUrl: "http://127.0.0.1:8765/mcp/", startCommand: [] });
    expect(settings.mcpUrl).toBe("http://127.0.0.1:8765/mcp");
    expect(parseSettings({ mcpUrl: "http://127.0.0.1:8765/mcp" }).mcpUrl).toBe(settings.mcpUrl);
    expect(settings.groupId).toBe("main");
    expect(settings.mode).toBe("live");
    expect(() => parseSettings({ mcpUrl: "http://10.0.0.8:8765/mcp" })).toThrow(SettingsError);
    expect(() => parseSettings({ mcpUrl: "http://10.0.0.8:8765/mcp/" })).toThrow(SettingsError);
  });

  it("拒绝把密钥写进启动命令或分组", () => {
    expect(() => parseSettings({ startCommand: ["env", "OPENAI_API_KEY=sk-test-secret"] })).toThrow(/密钥/);
    expect(() => parseSettings({ groupId: "sk-test-secret" })).toThrow(/密钥/);
    expect(() => parseSettings({ mcpUrl: "http://127.0.0.1:8765/mcp/?api_key=supersecret" })).toThrow(/密钥/);
  });
});

describe("MCP 解析", () => {
  it("从 SSE 取出最后一条 JSON-RPC", () => {
    const body = [
      "event: message",
      'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\\"message\\":\\"ok\\",\\"facts\\":[]}"}]}}',
      "",
    ].join("\n");
    const message = parseSseMessage(body);
    expect(unwrapToolResult(message)).toEqual({ message: "ok", facts: [] });
  });

  it("把工具结果里的 error 字段当成失败，并脱敏", () => {
    expect(() =>
      unwrapToolResult({
        result: { structuredContent: { error: "OPENAI_API_KEY=sk-test-secret" } },
      }),
    ).toThrow(/已隐藏/);
    let thrown: unknown;
    try {
      unwrapToolResult({
        result: {
          content: [{ type: "text", text: JSON.stringify({ error: 'token: "abcdefghijk"' }) }],
        },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("已隐藏");
    expect((thrown as Error).message).not.toContain("abcdefghijk");
  });

  it("丢掉事实里的嵌入", () => {
    const unwrapped = unwrapToolResult({
      result: {
        structuredContent: { facts: [{ fact: "一条事实", fact_embedding: [1, 2] }] },
      },
    });
    expect(unwrapped).toEqual({ facts: [{ fact: "一条事实" }] });
  });

  it("解开 structuredContent 里的 result，并继续丢掉嵌入", () => {
    const unwrapped = unwrapToolResult({
      result: {
        structuredContent: {
          result: {
            message: "Facts retrieved successfully",
            facts: [{ fact: "一条事实", fact_embedding: [0.1, 0.2] }],
          },
        },
      },
    });
    expect(unwrapped).toEqual({
      message: "Facts retrieved successfully",
      facts: [{ fact: "一条事实" }],
    });
  });

  it("result 包层里的 error 也是失败，搜索不会变成空 payload", () => {
    expect(() =>
      unwrapToolResult({
        result: { structuredContent: { result: { error: "搜索失败 OPENAI_API_KEY=sk-test-secret" } } },
      }),
    ).toThrow(/已隐藏/);
    expect(() =>
      unwrapToolResult({
        result: {
          content: [{ type: "text", text: JSON.stringify({ result: { error: "写入失败" } }) }],
        },
      }),
    ).toThrow(/写入失败/);
  });

  it("文本 JSON 里的 result 包层同样解开为节点和片段", () => {
    expect(
      unwrapToolResult({
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({ result: { nodes: [{ uuid: "n1", name: "控制台" }] } }),
            },
          ],
        },
      }),
    ).toEqual({ nodes: [{ uuid: "n1", name: "控制台" }] });
    expect(
      unwrapToolResult({
        result: {
          structuredContent: { result: { episodes: [{ uuid: "e1", name: "旧片段" }] } },
        },
      }),
    ).toEqual({ episodes: [{ uuid: "e1", name: "旧片段" }] });
  });

  it("没有 error 的空事实列表仍是成功的空结果", () => {
    expect(
      unwrapToolResult({
        result: { structuredContent: { result: { message: "ok", facts: [] } } },
      }),
    ).toEqual({ message: "ok", facts: [] });
  });
});

describe("参数", () => {
  it("空查询和非法 JSON 会被拒绝", () => {
    expect(() => buildFactQuery({ query: "  ", groupId: "main", limit: 10 })).toThrow(/查询词/);
    expect(() =>
      buildAddMemoryArgs({
        name: "记录",
        body: "{",
        groupId: "main",
        source: "json",
        sourceDescription: "",
      }),
    ).toThrow(/JSON/);
  });
});

describe("样例记忆", () => {
  it("能搜到虚构事实，写入不需要 MCP", () => {
    const memory = new SampleMemory(new Date("2026-11-30T04:00:00.000Z"));
    expect(memory.searchFacts("Relate", "main", 10).length).toBeGreaterThan(0);
    const added = memory.add({
      name: "今日备忘",
      body: "样例里记一笔。",
      groupId: "main",
      source: "text",
      sourceDescription: "graphiti-console",
    });
    expect(added.message).toContain("queued");
    expect(memory.episodesFor("main", 5)[0]?.name).toBe("今日备忘");
  });

  it("最近 8 条不含更早片段，30 条窗口仍能按 UUID 读到正文", () => {
    const now = new Date("2026-11-30T04:00:00.000Z");
    const memory = new SampleMemory(now);
    const recent = memory.episodesFor("main", 8);
    expect(recent.some((episode) => episode.uuid === SAMPLE_OLD_EPISODE)).toBe(false);
    expect(recent.some((episode) => episode.uuid === SAMPLE_RECENT_EPISODE)).toBe(true);
    expect(memory.episodeByUuid(SAMPLE_OLD_EPISODE, "main")?.content).toContain("早于最近八条");
    expect(memory.episodeByUuid(SAMPLE_ARCHIVED_EPISODE, "main")).toBeNull();
    expect(memory.factByUuid(SAMPLE_MULTI_FACT, "main")?.episodes).toEqual([
      SAMPLE_RECENT_EPISODE,
      SAMPLE_OLD_EPISODE,
      SAMPLE_ARCHIVED_EPISODE,
    ]);
    expect(memory.factByUuid(SAMPLE_LAB_FACT, "main")).toBeNull();
    expect(memory.factByUuid(SAMPLE_LAB_FACT, SAMPLE_LAB_GROUP)?.group_id).toBe(SAMPLE_LAB_GROUP);
  });

  it("referenceTime 写成事实的 valid_at", () => {
    const now = new Date("2026-11-30T04:00:00.000Z");
    const memory = new SampleMemory(now);
    memory.add({
      name: "将来",
      body: "这件事还没发生。",
      groupId: "main",
      source: "text",
      sourceDescription: "",
      referenceTime: "2027-06-01T00:00:00.000Z",
      now,
    });
    const created = memory.facts.at(-1);
    expect(created?.valid_at).toBe("2027-06-01T00:00:00.000Z");
    expect(temporalPhase(created?.valid_at, created?.invalid_at, now)).toBe("pending");
  });
});

describe("事实是否成立", () => {
  const now = new Date("2026-11-30T04:00:00.000Z");

  it("未来的 invalid_at 仍然有效，即使调用方另外持有 expired_at", () => {
    expect(isFactActive("2027-11-30T04:00:00.000Z", now)).toBe(true);
    expect(isFactActive(null, now)).toBe(true);
    expect(isFactActive("", now)).toBe(true);
    expect(isFactActive("   ", now)).toBe(true);
    expect(isFactActive("not-a-date", now)).toBe(true);
    expect(isFactActive("2026-11-29T04:00:00.000Z", now)).toBe(false);
    expect(isFactActive(now.toISOString(), now)).toBe(false);
    expect(isFactActive(new Date(now.getTime() + 1).toISOString(), now)).toBe(true);
  });

  it("区分尚未生效、当前有效和已失效，expired_at 不参与", () => {
    expect(temporalPhase("2027-01-01T00:00:00.000Z", null, now)).toBe("pending");
    expect(temporalPhase("2026-11-01T00:00:00.000Z", null, now)).toBe("current");
    expect(temporalPhase("2026-11-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", now)).toBe("current");
    expect(temporalPhase("2026-11-01T00:00:00.000Z", "2026-11-29T00:00:00.000Z", now)).toBe("expired");
    expect(temporalPhase("2027-01-01T00:00:00.000Z", "2026-11-29T00:00:00.000Z", now)).toBe("expired");
    expect(temporalPhase(null, null, now)).toBe("current");
  });
});
