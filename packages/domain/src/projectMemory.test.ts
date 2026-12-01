import { describe, expect, it } from "vitest";
import { LoopbackError, SettingsError } from "./errors.js";
import { SAMPLE_MCP_TIMEOUT_QUERY } from "./sample.js";
import {
  PROJECT_MEMORY_ARCHIVED_EPISODE,
  PROJECT_MEMORY_BOUND_FACT,
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_BOUND_TEXT,
  PROJECT_MEMORY_EMPTY_QUERY,
  PROJECT_MEMORY_EXPIRED_FACT,
  PROJECT_MEMORY_EXPIRED_TEXT,
  PROJECT_MEMORY_NAME,
  PROJECT_MEMORY_OTHER_FACT,
  PROJECT_MEMORY_OTHER_GROUP,
  PROJECT_MEMORY_OTHER_TEXT,
  PROJECT_MEMORY_TOOLS,
  createProjectMemorySample,
  hasGroupOverride,
  keepBoundFacts,
  parseProjectMemoryStartup,
  presentProjectFact,
  projectMemoryToolDefinitions,
} from "./projectMemory.js";
import type { MemoryFact } from "./types.js";

const NOW = new Date("2026-12-01T03:00:00.000Z");

describe("项目记忆连接器的启动配置", () => {
  it("没有分组时拒绝启动，不会改用 main", () => {
    expect(() => parseProjectMemoryStartup({ GRAPHITI_MEMORY_MODE: "sample" })).toThrow(SettingsError);
    expect(() => parseProjectMemoryStartup({ GRAPHITI_MEMORY_MODE: "sample" })).toThrow(/不会回退到默认分组/);
    expect(() =>
      parseProjectMemoryStartup({ GRAPHITI_MEMORY_GROUP: "   ", GRAPHITI_MEMORY_MODE: "sample" }),
    ).toThrow(/不会回退到默认分组/);
  });

  it("显式写出的分组才会绑定，模式和回环地址也要合法", () => {
    expect(
      parseProjectMemoryStartup({
        GRAPHITI_MEMORY_GROUP: " main ",
        GRAPHITI_MEMORY_MODE: "live",
      }),
    ).toEqual({ groupId: "main", mode: "live", mcpUrl: "http://127.0.0.1:8765/mcp" });
    expect(() =>
      parseProjectMemoryStartup({ GRAPHITI_MEMORY_GROUP: "alpha-memory", GRAPHITI_MEMORY_MODE: "demo" }),
    ).toThrow(/没有默认模式/);
    expect(() =>
      parseProjectMemoryStartup({
        GRAPHITI_MEMORY_GROUP: "alpha-memory",
        GRAPHITI_MEMORY_MODE: "live",
        GRAPHITI_MCP_URL: "http://10.0.0.8/mcp",
      }),
    ).toThrow(LoopbackError);
  });

  it("请求参数里的分组字段一律视为覆盖", () => {
    expect(hasGroupOverride({ project: "同名项目" })).toBe(false);
    expect(hasGroupOverride({ project: "同名项目", group_id: PROJECT_MEMORY_BOUND_GROUP })).toBe(true);
    expect(hasGroupOverride({ uuid: "x", nested: { groupIds: ["main"] } })).toBe(true);
    expect(hasGroupOverride({ uuids: ["a"], group: "" })).toBe(true);
  });
});

describe("项目记忆的样例隔离", () => {
  const memory = createProjectMemorySample(NOW);

  it("同名项目只返回绑定分组里的事实，包含已经失效的那条", () => {
    const hits = memory.searchFacts(PROJECT_MEMORY_NAME, PROJECT_MEMORY_BOUND_GROUP, 10);
    expect(hits.map((fact) => fact.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_EXPIRED_FACT]);
    expect(hits.map((fact) => fact.fact)).toEqual([PROJECT_MEMORY_BOUND_TEXT, PROJECT_MEMORY_EXPIRED_TEXT]);
    expect(hits.some((fact) => fact.fact === PROJECT_MEMORY_OTHER_TEXT)).toBe(false);

    const other = memory.searchFacts(PROJECT_MEMORY_NAME, PROJECT_MEMORY_OTHER_GROUP, 10);
    expect(other.map((fact) => fact.uuid)).toEqual([PROJECT_MEMORY_OTHER_FACT]);
  });

  it("按 UUID 取事实时跨分组返回空", () => {
    expect(memory.factByUuid(PROJECT_MEMORY_OTHER_FACT, PROJECT_MEMORY_BOUND_GROUP)).toBeNull();
    expect(memory.factByUuid(PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_BOUND_GROUP)?.group_id).toBe(
      PROJECT_MEMORY_BOUND_GROUP,
    );
  });

  it("查无此事是空列表，超时查询仍会抛出", () => {
    expect(memory.searchFacts(PROJECT_MEMORY_EMPTY_QUERY, PROJECT_MEMORY_BOUND_GROUP, 10)).toEqual([]);
    expect(() => memory.searchFacts(SAMPLE_MCP_TIMEOUT_QUERY, PROJECT_MEMORY_BOUND_GROUP, 10)).toThrow(/timeout/i);
  });

  it("归档片段不在可读窗口里", () => {
    const readable = memory.episodesFor(PROJECT_MEMORY_BOUND_GROUP, 30).map((episode) => episode.uuid);
    expect(readable).toContain("dddddddd-dddd-4ddd-8ddd-ddddddddddd1");
    expect(readable).not.toContain(PROJECT_MEMORY_ARCHIVED_EPISODE);
  });
});

describe("返回前按分组核实", () => {
  it("丢掉分组为空或属于其他分组的事实，并保留有效期和来源 UUID", () => {
    const fact: MemoryFact = {
      uuid: PROJECT_MEMORY_EXPIRED_FACT,
      name: "项目说明",
      fact: PROJECT_MEMORY_EXPIRED_TEXT,
      source_node_uuid: "s",
      target_node_uuid: "t",
      group_id: PROJECT_MEMORY_BOUND_GROUP,
      created_at: "2020-01-01T00:00:00.000Z",
      valid_at: "2020-01-01T00:00:00.000Z",
      invalid_at: "2020-06-01T00:00:00.000Z",
      expired_at: null,
      episodes: ["dddddddd-dddd-4ddd-8ddd-ddddddddddd1", PROJECT_MEMORY_ARCHIVED_EPISODE],
      attributes: { fact_embedding: [0.1] },
    };
    const foreign = { ...fact, uuid: PROJECT_MEMORY_OTHER_FACT, group_id: PROJECT_MEMORY_OTHER_GROUP };
    const blank = { ...fact, uuid: "blank", group_id: "" };
    expect(keepBoundFacts([fact, foreign, blank], PROJECT_MEMORY_BOUND_GROUP).map((item) => item.uuid)).toEqual([
      PROJECT_MEMORY_EXPIRED_FACT,
    ]);
    const view = presentProjectFact(fact, NOW);
    expect(view.temporal).toBe("expired");
    expect(view.temporalLabel).toBe("已失效");
    expect(view.validAt).toBe("2020-01-01T00:00:00.000Z");
    expect(view.invalidAt).toBe("2020-06-01T00:00:00.000Z");
    expect(view.sourceUuids).toEqual(["dddddddd-dddd-4ddd-8ddd-ddddddddddd1", PROJECT_MEMORY_ARCHIVED_EPISODE]);
    expect(view.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
  });

  it("三个工具的参数里没有分组字段", () => {
    const tools = projectMemoryToolDefinitions();
    expect(tools.map((tool) => tool.name)).toEqual([...PROJECT_MEMORY_TOOLS]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      const properties = tool.inputSchema.properties as Record<string, unknown>;
      expect(Object.keys(properties).some((key) => /group/i.test(key))).toBe(false);
      expect(hasGroupOverride(properties)).toBe(false);
    }
  });
});
