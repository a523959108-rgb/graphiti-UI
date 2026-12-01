import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import {
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_BOUND_TEXT,
  PROJECT_MEMORY_OTHER_TEXT,
} from "./projectMemory.js";
import {
  PROJECT_MEMORY_ENTRY_FILE,
  buildProjectMemoryConnectorConfig,
  formatProjectMemoryConnectorConfig,
  isolateProjectMemoryFacts,
  parseProjectMemorySetupRequest,
  projectMemoryForeignTexts,
  projectMemoryPasteSteps,
  resolveProjectMemoryBinding,
} from "./projectMemorySetup.js";

const ENTRY = `/opt/graphiti-UI/apps/server/dist/${PROJECT_MEMORY_ENTRY_FILE}`;
const PROJECTS = [
  { id: "11111111-1111-4111-8111-111111111111", name: "北楼", groupId: "north-memory" },
  { id: "22222222-2222-4222-8222-222222222222", name: "南楼", groupId: PROJECT_MEMORY_BOUND_GROUP },
];

describe("项目记忆连接器的设置请求", () => {
  it("只接受项目、分组和模式，不接受命令、路径、凭据或地址", () => {
    expect(parseProjectMemorySetupRequest({ groupId: "north-memory", mode: "sample" })).toEqual({
      projectId: "",
      groupId: "north-memory",
      mode: "sample",
    });
    for (const extra of [
      { command: "bash" },
      { args: [ENTRY] },
      { entryPoint: "/tmp/evil.js" },
      { mcpUrl: "http://10.0.0.8/mcp" },
      { url: "http://127.0.0.1:1/mcp" },
      { token: "sk-abcdefghij" },
      { env: { PATH: "/tmp" } },
    ]) {
      expect(() => parseProjectMemorySetupRequest({ groupId: "north-memory", mode: "sample", ...extra })).toThrow(
        /不会接受命令/,
      );
    }
    expect(() => parseProjectMemorySetupRequest({ groupId: "north-memory" })).toThrow(/没有默认模式/);
    expect(() => parseProjectMemorySetupRequest([])).toThrow(SettingsError);
  });

  it("选中项目时用项目绑定的分组，不选时必须手填且不会改成 main", () => {
    const selected = parseProjectMemorySetupRequest({
      projectId: PROJECTS[0]?.id,
      mode: "live",
    });
    expect(resolveProjectMemoryBinding(selected, PROJECTS)).toEqual({
      projectId: PROJECTS[0]?.id,
      projectName: "北楼",
      groupId: "north-memory",
    });
    expect(() =>
      resolveProjectMemoryBinding(
        parseProjectMemorySetupRequest({ projectId: PROJECTS[0]?.id, groupId: "south-memory", mode: "live" }),
        PROJECTS,
      ),
    ).toThrow(/不能改成别的分组/);
    expect(() =>
      resolveProjectMemoryBinding(parseProjectMemorySetupRequest({ mode: "sample" }), PROJECTS),
    ).toThrow(/不会回退到 main/);
    expect(() =>
      resolveProjectMemoryBinding(parseProjectMemorySetupRequest({ groupId: "   ", mode: "sample" }), PROJECTS),
    ).toThrow(/不会回退到 main/);
    expect(
      resolveProjectMemoryBinding(parseProjectMemorySetupRequest({ groupId: " main ", mode: "sample" }), PROJECTS).groupId,
    ).toBe("main");
  });

  it("生成的 JSON 使用固定入口和设置里的回环地址", () => {
    const sample = buildProjectMemoryConnectorConfig({
      groupId: "north-memory",
      mode: "sample",
      entryPoint: ENTRY,
      mcpUrl: "http://127.0.0.1:9999/mcp/",
    });
    expect(sample.mcpServers["graphiti-project-memory"].command).toBe("node");
    expect(sample.mcpServers["graphiti-project-memory"].args).toEqual([ENTRY]);
    expect(sample.mcpServers["graphiti-project-memory"].env).toEqual({
      GRAPHITI_MEMORY_GROUP: "north-memory",
      GRAPHITI_MEMORY_MODE: "sample",
    });

    const live = buildProjectMemoryConnectorConfig({
      groupId: "north-memory",
      mode: "live",
      entryPoint: ENTRY,
      mcpUrl: "http://127.0.0.1:9999/mcp/",
    });
    expect(live.mcpServers["graphiti-project-memory"].env.GRAPHITI_MCP_URL).toBe("http://127.0.0.1:9999/mcp");
    expect(formatProjectMemoryConnectorConfig(live)).toContain("projectMemoryMcp.js");
    expect(() =>
      buildProjectMemoryConnectorConfig({
        groupId: "north-memory",
        mode: "live",
        entryPoint: "/tmp/node",
        mcpUrl: "http://127.0.0.1:8765/mcp",
      }),
    ).toThrow(/projectMemoryMcp\.js/);
    expect(() =>
      buildProjectMemoryConnectorConfig({
        groupId: "north-memory",
        mode: "live",
        entryPoint: ENTRY,
        mcpUrl: "http://10.0.0.8/mcp",
      }),
    ).toThrow(/回环/);
  });

  it("粘贴步骤写明 Codync 的位置，并区分还没构建的情况", () => {
    const ready = projectMemoryPasteSteps({
      entryReady: true,
      mode: "sample",
      mcpUrl: "http://127.0.0.1:8765/mcp",
    });
    expect(ready.join("\n")).toContain("Extensions → Connectors → Custom connector → Config");
    expect(ready.join("\n")).not.toContain("当前还没有构建产物");
    const missing = projectMemoryPasteSteps({
      entryReady: false,
      mode: "live",
      mcpUrl: "http://127.0.0.1:8765/mcp",
    });
    expect(missing[0]).toContain("还没有构建产物");
    expect(missing.join("\n")).toContain("http://127.0.0.1:8765/mcp");
  });

  it("另一分组的正文不能留在结果里", () => {
    expect(projectMemoryForeignTexts(PROJECT_MEMORY_BOUND_GROUP)).toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(projectMemoryForeignTexts(PROJECT_MEMORY_BOUND_GROUP)).not.toContain(PROJECT_MEMORY_BOUND_TEXT);
    const kept = isolateProjectMemoryFacts(PROJECT_MEMORY_BOUND_GROUP, [
      { uuid: "a", fact: PROJECT_MEMORY_BOUND_TEXT, groupId: PROJECT_MEMORY_BOUND_GROUP, temporalLabel: "仍有效" },
    ]);
    expect(kept.isolated).toBe(true);
    const leaked = isolateProjectMemoryFacts(PROJECT_MEMORY_BOUND_GROUP, [
      { uuid: "b", fact: PROJECT_MEMORY_OTHER_TEXT, groupId: PROJECT_MEMORY_BOUND_GROUP, temporalLabel: "仍有效" },
    ]);
    expect(leaked).toEqual({ isolated: false });
    const crossed = isolateProjectMemoryFacts("north-memory", [
      { uuid: "c", fact: "北楼的事实", groupId: "south-memory", temporalLabel: "仍有效" },
    ]);
    expect(crossed.isolated).toBe(false);
  });
});
