import { describe, expect, it } from "vitest";
import {
  AGENT_MEMORY_UNVERIFIED_LABEL,
  acceptAgentMemoryPreview,
  type AgentMemoryPreview,
} from "@graphiti-ui/domain";
import { PROJECT_MEMORY_BOUND_GROUP, PROJECT_MEMORY_NAME, PROJECT_MEMORY_OTHER_GROUP } from "@graphiti-ui/domain";
import { agentMemoryPreviewRequest } from "./agentMemoryClient";

function response(groupId: string, botId: string, projectId: string): AgentMemoryPreview {
  return {
    scope: {
      projectId,
      projectName: PROJECT_MEMORY_NAME,
      groupId,
      botId,
      botName: botId,
      savedBotId: botId,
      savedBotName: botId,
      botMatchesProject: true,
    },
    auth: { state: "unknown", label: "授权未知", detail: "授权未知。这不是无权限。" },
    connection: { verified: false, label: AGENT_MEMORY_UNVERIFIED_LABEL, detail: "尚未验证" },
    reader: null,
    mode: "sample",
    facts: [
      {
        uuid: groupId === PROJECT_MEMORY_BOUND_GROUP ? "north-fact" : "south-fact",
        fact: groupId === PROJECT_MEMORY_BOUND_GROUP ? "北分组记忆" : "南分组记忆",
        name: "项目说明",
        groupId,
        temporalLabel: "当前有效",
      },
    ],
    empty: false,
    preview: "ready",
    previewDetail: "已读",
  };
}

describe("项目工作台可见记忆", () => {
  it("请求只带项目和已选 Bot，不提交分组", () => {
    expect(agentMemoryPreviewRequest(" project-north ", " bot-north ")).toEqual({
      path: "/api/project-memory/visibility",
      body: { projectId: "project-north", botId: "bot-north" },
    });
    expect(Object.keys(agentMemoryPreviewRequest("project-north", "bot-north").body)).toEqual(["projectId", "botId"]);
  });

  it("同名项目切组后清掉旧结果，在途的旧分组响应也不留下", () => {
    const north = { projectId: "project-north", groupId: PROJECT_MEMORY_BOUND_GROUP, botId: "bot-north" };
    const south = { projectId: "project-south", groupId: PROJECT_MEMORY_OTHER_GROUP, botId: "bot-south" };
    const late = acceptAgentMemoryPreview(north, south, response(PROJECT_MEMORY_BOUND_GROUP, "bot-north", "project-north"));
    expect(late).toBeNull();

    const current = acceptAgentMemoryPreview(south, south, response(PROJECT_MEMORY_OTHER_GROUP, "bot-south", "project-south"));
    expect(current?.facts.map((fact) => fact.fact)).toEqual(["南分组记忆"]);
    expect(current?.connection.label).toBe("尚未做真实连接验证");
    expect(JSON.stringify(current)).not.toContain("北分组记忆");
  });

  it("授权未知的响应没有可读事实，也不能补成该 Bot 可读", () => {
    const scope = { projectId: "project-north", groupId: PROJECT_MEMORY_BOUND_GROUP, botId: "bot-north" };
    const unknown = response(PROJECT_MEMORY_BOUND_GROUP, "bot-north", "project-north");
    unknown.facts = [];
    unknown.preview = "skipped";
    unknown.previewDetail = "授权未知，没有发起试读。";
    unknown.reader = null;
    const accepted = acceptAgentMemoryPreview(scope, scope, unknown);
    expect(accepted?.auth.label).toBe("授权未知");
    expect(accepted?.facts).toEqual([]);
    expect(accepted?.reader).toBeNull();
    expect(accepted?.connection.verified).toBe(false);
  });
});
