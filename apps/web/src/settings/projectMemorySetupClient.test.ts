import { describe, expect, it } from "vitest";
import {
  projectMemoryChoiceError,
  projectMemoryConfigRequest,
  projectMemoryCopyText,
  projectMemoryTestRequest,
} from "./projectMemorySetupClient";

describe("项目记忆连接器设置请求", () => {
  it("选中项目时不提交分组，未选项目时只提交手填分组", () => {
    const selected = projectMemoryConfigRequest({
      projectId: "11111111-1111-4111-8111-111111111111",
      groupId: "main",
      mode: "sample",
    });
    expect(selected).toEqual({
      path: "/api/project-memory/config",
      body: { projectId: "11111111-1111-4111-8111-111111111111", mode: "sample" },
    });
    expect(Object.keys(selected.body).sort()).toEqual(["mode", "projectId"]);

    const manual = projectMemoryTestRequest({ projectId: "", groupId: "  north-memory  ", mode: "live" });
    expect(manual.body).toEqual({ groupId: "north-memory", mode: "live" });
    expect(manual.path).toBe("/api/project-memory/test");
    expect(manual.body).not.toHaveProperty("command");
    expect(manual.body).not.toHaveProperty("mcpUrl");
    expect(manual.body).not.toHaveProperty("entryPoint");
  });

  it("没有模式或分组时在本地说明，复制文本保持服务器生成的 JSON", () => {
    expect(projectMemoryChoiceError({ projectId: "", groupId: "", mode: "" })).toContain("没有默认模式");
    expect(projectMemoryChoiceError({ projectId: "", groupId: "   ", mode: "sample" })).toContain("不会回退到 main");
    expect(projectMemoryChoiceError({ projectId: "", groupId: "north-memory", mode: "live" })).toBeNull();
    const json = '{\n  "mcpServers": {}\n}';
    expect(projectMemoryCopyText(json)).toBe(json);
  });
});
