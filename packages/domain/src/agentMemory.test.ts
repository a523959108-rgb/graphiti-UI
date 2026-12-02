import { describe, expect, it } from "vitest";
import {
  AGENT_MEMORY_AUTH_LABEL,
  AGENT_MEMORY_READER_LABEL,
  AGENT_MEMORY_UNVERIFIED_LABEL,
  acceptAgentMemoryPreview,
  classifyAgentMemoryAuth,
  parseAgentMemoryRequest,
  resolveAgentMemoryScope,
  type AgentMemoryPreview,
  type AgentMemoryProject,
} from "./agentMemory.js";
import { PROJECT_MEMORY_BOUND_GROUP, PROJECT_MEMORY_NAME, PROJECT_MEMORY_OTHER_GROUP } from "./projectMemory.js";
import { parseWorkerCapabilities, sampleCapabilitiesPayload } from "./dispatch.js";
import { SettingsError } from "./errors.js";

const NORTH = "north-bot";
const SOUTH = "south-bot";

function projects(): AgentMemoryProject[] {
  return [
    {
      id: "project-north",
      name: PROJECT_MEMORY_NAME,
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      botId: NORTH,
      botName: "北 Bot",
    },
    {
      id: "project-south",
      name: PROJECT_MEMORY_NAME,
      groupId: PROJECT_MEMORY_OTHER_GROUP,
      botId: SOUTH,
      botName: "南 Bot",
    },
  ];
}

function capabilities(patch?: {
  level?: string | null;
  bots?: Array<Record<string, unknown>>;
}) {
  const payload = sampleCapabilitiesPayload();
  const you = payload.you as Record<string, unknown>;
  if (patch && "level" in patch) you.level = patch.level;
  if (patch?.bots) payload.bots = patch.bots;
  return parseWorkerCapabilities(payload);
}

function preview(groupId: string, botId: string, facts: AgentMemoryPreview["facts"]): AgentMemoryPreview {
  return {
    scope: {
      projectId: groupId === PROJECT_MEMORY_BOUND_GROUP ? "project-north" : "project-south",
      projectName: PROJECT_MEMORY_NAME,
      groupId,
      botId,
      botName: botId,
      savedBotId: botId,
      savedBotName: botId,
      botMatchesProject: true,
    },
    auth: {
      state: "allowed",
      label: AGENT_MEMORY_AUTH_LABEL.allowed,
      detail: "允许",
    },
    connection: {
      verified: false,
      label: AGENT_MEMORY_UNVERIFIED_LABEL,
      detail: "未验证",
    },
    reader: {
      kind: "console-sample",
      label: AGENT_MEMORY_READER_LABEL["console-sample"],
      botReadable: false,
    },
    mode: "sample",
    facts,
    empty: facts.length === 0,
    preview: "ready",
    previewDetail: "已读",
  };
}

describe("Agent 可见记忆", () => {
  it("同名项目按编号取各自的分组，请求不能改分组", () => {
    const north = resolveAgentMemoryScope({ projectId: "project-north", botId: NORTH }, projects());
    const south = resolveAgentMemoryScope({ projectId: "project-south", botId: SOUTH }, projects());
    expect(north.projectName).toBe(south.projectName);
    expect(north.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(south.groupId).toBe(PROJECT_MEMORY_OTHER_GROUP);
    expect(north.botMatchesProject).toBe(true);

    expect(() =>
      parseAgentMemoryRequest({
        projectId: "project-north",
        botId: NORTH,
        groupId: PROJECT_MEMORY_OTHER_GROUP,
      }),
    ).toThrow(SettingsError);
    expect(() => parseAgentMemoryRequest({ projectId: "project-north", botId: NORTH, token: "sk-abcdefghij" })).toThrow(
      /不能改分组/,
    );
  });

  it("区分允许试读、无权限和授权未知", () => {
    const allowed = classifyAgentMemoryAuth("bot-cursor", capabilities());
    expect(allowed).toMatchObject({ state: "allowed", label: AGENT_MEMORY_AUTH_LABEL.allowed });
    expect(allowed.detail).toContain("还没有用该 Bot 的身份连接");

    const readOnly = classifyAgentMemoryAuth("bot-read", capabilities({
      bots: [{ botId: "bot-read", name: "只读", level: "read", folder: "/tmp" }],
    }));
    expect(readOnly.state).toBe("allowed");

    expect(classifyAgentMemoryAuth("bot-gone", capabilities()).label).toBe(AGENT_MEMORY_AUTH_LABEL.denied);
    expect(
      classifyAgentMemoryAuth("bot-cursor", capabilities({
        bots: [{ botId: "bot-cursor", name: "纸样", level: "deny", folder: "/tmp" }],
      })).detail,
    ).toContain("无权限");

    expect(classifyAgentMemoryAuth(NORTH, null)).toMatchObject({
      state: "unknown",
      label: AGENT_MEMORY_AUTH_LABEL.unknown,
    });
    expect(classifyAgentMemoryAuth(NORTH, capabilities({ level: null })).detail).toContain("授权未知");
    expect(
      classifyAgentMemoryAuth("bot-cursor", capabilities({
        bots: [{ botId: "bot-cursor", name: "纸样", folder: "/tmp" }],
      })).state,
    ).toBe("unknown");
  });

  it("切组后丢掉旧结果，在途的另一组响应也不采用", () => {
    const issued = { projectId: "project-north", groupId: PROJECT_MEMORY_BOUND_GROUP, botId: NORTH };
    const northFact = {
      uuid: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
      fact: "只应被绑定分组读到的同名项目记忆。",
      name: "项目说明",
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      temporalLabel: "当前有效",
    };
    const kept = acceptAgentMemoryPreview(issued, issued, preview(PROJECT_MEMORY_BOUND_GROUP, NORTH, [northFact]));
    expect(kept?.facts.map((fact) => fact.uuid)).toEqual([northFact.uuid]);
    expect(kept?.reader?.botReadable).toBe(false);
    expect(kept?.connection.label).toBe(AGENT_MEMORY_UNVERIFIED_LABEL);

    const switched = { projectId: "project-south", groupId: PROJECT_MEMORY_OTHER_GROUP, botId: SOUTH };
    expect(acceptAgentMemoryPreview(issued, switched, preview(PROJECT_MEMORY_BOUND_GROUP, NORTH, [northFact]))).toBeNull();

    const mixed = preview(PROJECT_MEMORY_OTHER_GROUP, SOUTH, [
      northFact,
      { ...northFact, uuid: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2", groupId: PROJECT_MEMORY_OTHER_GROUP, fact: "另一组" },
    ]);
    const dropped = acceptAgentMemoryPreview(switched, switched, mixed);
    expect(dropped?.facts).toEqual([]);
    expect(dropped?.preview).toBe("failed");
  });
});
