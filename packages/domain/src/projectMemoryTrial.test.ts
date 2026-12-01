import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import { hasGroupOverride } from "./projectMemory.js";
import {
  PROJECT_MEMORY_BOUND_FACT,
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_BOUND_TEXT,
  PROJECT_MEMORY_EXPIRED_FACT,
  PROJECT_MEMORY_EXPIRED_TEXT,
  PROJECT_MEMORY_NAME,
  PROJECT_MEMORY_OTHER_BODY,
  PROJECT_MEMORY_OTHER_EPISODE,
  PROJECT_MEMORY_OTHER_FACT,
  PROJECT_MEMORY_OTHER_GROUP,
  PROJECT_MEMORY_OTHER_TEXT,
} from "./projectMemory.js";
import {
  adaptProjectMemoryTrial,
  parseProjectMemoryTrialRequest,
  projectMemoryTrialTool,
  projectMemoryVisibleGroup,
} from "./projectMemoryTrial.js";

const NOW = new Date("2026-12-01T03:00:00.000Z");
const ALPHA = {
  projectId: "11111111-1111-4111-8111-111111111111",
  projectName: "同名项目",
  groupId: PROJECT_MEMORY_BOUND_GROUP,
};
const BETA = {
  projectId: "22222222-2222-4222-8222-222222222222",
  projectName: "同名项目",
  groupId: PROJECT_MEMORY_OTHER_GROUP,
};
const PROJECTS = [
  { id: ALPHA.projectId, name: ALPHA.projectName, groupId: ALPHA.groupId },
  { id: BETA.projectId, name: BETA.projectName, groupId: BETA.groupId },
];

describe("项目记忆试用的请求", () => {
  it("每一跳只接受自己的参数，工具参数里没有分组", () => {
    const query = parseProjectMemoryTrialRequest({
      projectId: ALPHA.projectId,
      mode: "sample",
      step: "query",
      query: PROJECT_MEMORY_NAME,
    });
    expect(projectMemoryTrialTool(query).arguments).toEqual({ project: PROJECT_MEMORY_NAME, limit: 10 });
    expect(hasGroupOverride(projectMemoryTrialTool(query).arguments)).toBe(false);

    const fact = parseProjectMemoryTrialRequest({ groupId: "north-memory", mode: "live", step: "fact", uuid: PROJECT_MEMORY_BOUND_FACT });
    expect(projectMemoryTrialTool(fact)).toEqual({
      name: "get_project_fact",
      arguments: { uuid: PROJECT_MEMORY_BOUND_FACT },
    });

    const trace = parseProjectMemoryTrialRequest({
      groupId: "north-memory",
      mode: "sample",
      step: "trace",
      uuids: [PROJECT_MEMORY_OTHER_EPISODE, PROJECT_MEMORY_OTHER_EPISODE],
    });
    expect(projectMemoryTrialTool(trace).arguments).toEqual({ uuids: [PROJECT_MEMORY_OTHER_EPISODE] });

    for (const extra of [
      { command: "bash" },
      { mcpUrl: "http://10.0.0.8/mcp" },
      { token: "sk-abcdefghij" },
      { group_id: PROJECT_MEMORY_OTHER_GROUP },
      { step: "query", query: "甲", uuid: PROJECT_MEMORY_BOUND_FACT },
    ]) {
      expect(() => parseProjectMemoryTrialRequest({ mode: "sample", ...extra })).toThrow(SettingsError);
    }
  });

  it("同名项目按项目编号显示各自的分组，空白不会变成 main", () => {
    expect(projectMemoryVisibleGroup({ projectId: ALPHA.projectId, groupId: "main" }, PROJECTS)).toEqual({
      projectId: ALPHA.projectId,
      projectName: "同名项目",
      groupId: PROJECT_MEMORY_BOUND_GROUP,
    });
    expect(projectMemoryVisibleGroup({ projectId: BETA.projectId, groupId: PROJECT_MEMORY_BOUND_GROUP }, PROJECTS)?.groupId).toBe(
      PROJECT_MEMORY_OTHER_GROUP,
    );
    expect(projectMemoryVisibleGroup({ projectId: "", groupId: "  " }, PROJECTS)).toBeNull();
    expect(projectMemoryVisibleGroup({ projectId: "", groupId: "north-memory" }, PROJECTS)).toEqual({
      projectId: null,
      projectName: null,
      groupId: "north-memory",
    });
  });
});

describe("项目记忆试用的只读适配", () => {
  it("丢掉其他分组，并把被标成有效的过期事实改回已失效", () => {
    const view = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "live",
      step: "query",
      query: PROJECT_MEMORY_NAME,
      now: NOW,
      rpc: ok({
        ok: true,
        groupId: PROJECT_MEMORY_BOUND_GROUP,
        empty: false,
        facts: [
          fact({
            uuid: PROJECT_MEMORY_EXPIRED_FACT,
            fact: PROJECT_MEMORY_EXPIRED_TEXT,
            groupId: PROJECT_MEMORY_BOUND_GROUP,
            invalidAt: "2020-06-01T00:00:00.000Z",
            temporal: "current",
            temporalLabel: "当前有效",
          }),
          fact({
            uuid: "cccccccc-cccc-4ccc-8ccc-ccccccccccc9",
            fact: "另一套账本里的说明",
            groupId: PROJECT_MEMORY_OTHER_GROUP,
          }),
        ],
      }),
    });
    expect(view.outcome).toBe("success");
    expect(view.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_EXPIRED_FACT]);
    expect(view.facts[0]?.temporalLabel).toBe("已失效");
    expect(JSON.stringify(view)).not.toContain("另一套账本");
  });

  it("正文里出现其他分组的样例句时整段丢掉", () => {
    const view = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "live",
      step: "query",
      query: PROJECT_MEMORY_NAME,
      now: NOW,
      rpc: ok({
        ok: true,
        groupId: PROJECT_MEMORY_BOUND_GROUP,
        facts: [
          fact({ uuid: PROJECT_MEMORY_BOUND_FACT, fact: PROJECT_MEMORY_BOUND_TEXT, groupId: PROJECT_MEMORY_BOUND_GROUP }),
          fact({ uuid: PROJECT_MEMORY_OTHER_FACT, fact: PROJECT_MEMORY_OTHER_TEXT, groupId: PROJECT_MEMORY_BOUND_GROUP }),
        ],
      }),
    });
    expect(view.outcome).toBe("error");
    expect(view.title).toBe("出现了其他分组的内容");
    expect(view.facts).toEqual([]);
    expect(JSON.stringify(view)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(JSON.stringify(view)).not.toContain(PROJECT_MEMORY_BOUND_TEXT);
  });

  it("返回信封上的分组和绑定不一致时丢掉正文", () => {
    const view = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "sample",
      step: "query",
      query: PROJECT_MEMORY_NAME,
      now: NOW,
      rpc: ok({
        ok: true,
        groupId: PROJECT_MEMORY_OTHER_GROUP,
        facts: [fact({ uuid: PROJECT_MEMORY_BOUND_FACT, fact: "信封分组不对", groupId: PROJECT_MEMORY_BOUND_GROUP })],
      }),
    });
    expect(view.outcome).toBe("error");
    expect(view.title).toBe("分组和当前绑定不一致");
    expect(view.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(view.facts).toEqual([]);
    expect(JSON.stringify(view)).not.toContain("信封分组不对");
  });

  it("空结果、连接失败和失败说明里的串组正文彼此分开", () => {
    const empty = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "sample",
      step: "query",
      query: "不会命中的项目代号-空结果",
      now: NOW,
      rpc: ok({ ok: true, groupId: PROJECT_MEMORY_BOUND_GROUP, empty: true, facts: [] }),
    });
    expect(empty.outcome).toBe("zero");
    expect(empty.title).toBe("没有命中");

    const down = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "live",
      step: "query",
      query: PROJECT_MEMORY_NAME,
      now: NOW,
      rpc: fail("fetch failed"),
    });
    expect(down.outcome).toBe("unavailable");
    expect(down.detail).not.toContain("没有命中");
    expect(down.facts).toEqual([]);

    const leaked = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "live",
      step: "fact",
      query: "",
      now: NOW,
      rpc: fail(PROJECT_MEMORY_OTHER_TEXT),
    });
    expect(leaked.outcome).toBe("error");
    expect(leaked.detail).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(leaked.fact).toBeNull();
  });

  it("查看事实和追踪来源都按这一跳的绑定丢掉读不到的正文", () => {
    const missingFact = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "sample",
      step: "fact",
      query: "",
      now: NOW,
      rpc: ok({ ok: true, groupId: PROJECT_MEMORY_BOUND_GROUP, found: true, uuid: PROJECT_MEMORY_OTHER_FACT, fact: fact({
        uuid: PROJECT_MEMORY_OTHER_FACT,
        fact: "不该出现的另一条",
        groupId: PROJECT_MEMORY_OTHER_GROUP,
      }) }),
    });
    expect(missingFact.outcome).toBe("not-found");
    expect(missingFact.fact).toBeNull();
    expect(JSON.stringify(missingFact)).not.toContain("不该出现的另一条");

    const trace = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "sample",
      step: "trace",
      query: "",
      now: NOW,
      rpc: ok({
        ok: true,
        groupId: PROJECT_MEMORY_BOUND_GROUP,
        episodes: [
          {
            uuid: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
            name: "同名项目来源",
            content: "alpha 分组里同名项目的来源正文。",
            createdAt: "2026-11-30T02:00:00.000Z",
            sourceDescription: "连接器样例",
            groupId: PROJECT_MEMORY_BOUND_GROUP,
          },
          {
            uuid: PROJECT_MEMORY_OTHER_EPISODE,
            name: "另一分组来源",
            content: "不该显示的另一段",
            createdAt: "2026-11-30T02:00:00.000Z",
            sourceDescription: "连接器样例",
            groupId: PROJECT_MEMORY_OTHER_GROUP,
          },
        ],
        missing: [{ uuid: "dddddddd-dddd-4ddd-8ddd-dddddddddd99", rangeNote: "只保留 UUID" }],
        rangeNote: "只保留 UUID",
        facts: [],
      }),
    });
    expect(trace.outcome).toBe("success");
    expect(trace.episodes.map((item) => item.uuid)).toEqual(["dddddddd-dddd-4ddd-8ddd-ddddddddddd1"]);
    expect(trace.missing.map((item) => item.uuid)).toEqual([
      PROJECT_MEMORY_OTHER_EPISODE,
      "dddddddd-dddd-4ddd-8ddd-dddddddddd99",
    ]);
    expect(JSON.stringify(trace)).not.toContain("不该显示的另一段");

    const unreadable = adaptProjectMemoryTrial({
      binding: ALPHA,
      mode: "sample",
      step: "trace",
      query: "",
      now: NOW,
      rpc: ok({
        ok: true,
        groupId: PROJECT_MEMORY_BOUND_GROUP,
        episodes: [],
        missing: [{ uuid: PROJECT_MEMORY_OTHER_EPISODE, rangeNote: "窗口之外" }],
        rangeNote: "窗口之外",
        facts: [fact({ uuid: PROJECT_MEMORY_OTHER_FACT, fact: "关联事实也不该出现", groupId: PROJECT_MEMORY_OTHER_GROUP })],
      }),
    });
    expect(unreadable.outcome).toBe("unreadable");
    expect(unreadable.episodes).toEqual([]);
    expect(unreadable.facts).toEqual([]);
    expect(JSON.stringify(unreadable)).not.toContain("关联事实也不该出现");
    expect(JSON.stringify(unreadable)).not.toContain(PROJECT_MEMORY_OTHER_BODY);
  });
});

function ok(content: unknown) {
  return { jsonrpc: "2.0", id: 1, result: { isError: false, structuredContent: content } };
}

function fail(error: string) {
  return { jsonrpc: "2.0", id: 1, result: { isError: true, structuredContent: { ok: false, error } } };
}

function fact(partial: {
  uuid: string;
  fact: string;
  groupId: string;
  invalidAt?: string | null;
  temporal?: string;
  temporalLabel?: string;
}) {
  return {
    name: "项目说明",
    validAt: "2020-01-02T00:00:00.000Z",
    invalidAt: null,
    expiredAt: null,
    temporal: "current",
    temporalLabel: "当前有效",
    sourceUuids: [],
    ...partial,
  };
}
