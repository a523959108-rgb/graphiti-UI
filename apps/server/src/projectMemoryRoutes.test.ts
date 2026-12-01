import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  McpCallError,
  PROJECT_MEMORY_ARCHIVED_EPISODE,
  PROJECT_MEMORY_BOUND_BODY,
  PROJECT_MEMORY_BOUND_EPISODE,
  PROJECT_MEMORY_BOUND_FACT,
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_BOUND_TEXT,
  PROJECT_MEMORY_EMPTY_QUERY,
  PROJECT_MEMORY_ENTRY_FILE,
  PROJECT_MEMORY_EXPIRED_FACT,
  PROJECT_MEMORY_EXPIRED_TEXT,
  PROJECT_MEMORY_NAME,
  PROJECT_MEMORY_OTHER_BODY,
  PROJECT_MEMORY_OTHER_EPISODE,
  PROJECT_MEMORY_OTHER_FACT,
  PROJECT_MEMORY_OTHER_GROUP,
  PROJECT_MEMORY_OTHER_TEXT,
  PROJECT_MEMORY_TOOLS,
  SampleMemory,
  type MemoryFact,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport } from "./mcpClient.js";
import { resolveProjectMemoryEntry } from "./projectMemoryEntry.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";
import { TaskPrepStore } from "./taskPrepStore.js";

const NOW = new Date("2026-12-01T03:00:00.000Z");
const ENTRY = `/opt/graphiti-UI/apps/server/dist/${PROJECT_MEMORY_ENTRY_FILE}`;

function refusingTransport(): McpTransport {
  return {
    async post() {
      throw new Error("样例测试不应连接 MCP");
    },
  };
}

function deps(partial: Partial<AppDeps> = {}): AppDeps {
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp: partial.mcp ?? new McpClient(refusingTransport(), () => settings.current.mcpUrl),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    taskPrep: partial.taskPrep,
    projectMemoryProbe: partial.projectMemoryProbe,
    now: () => NOW,
    readLogFile: async () => "",
  };
}

function fact(partial: Pick<MemoryFact, "uuid" | "fact" | "group_id">): MemoryFact {
  return {
    name: "项目说明",
    source_node_uuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
    target_node_uuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3",
    created_at: "2020-01-02T00:00:00.000Z",
    valid_at: "2020-01-02T00:00:00.000Z",
    invalid_at: null,
    expired_at: null,
    episodes: [],
    attributes: { fact_embedding: [0.2], apiKey: "sk-abcdefghij" },
    ...partial,
  };
}

function appWith(
  entryReady: boolean,
  callTool?: (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>,
) {
  return createApp(
    deps({
      projectMemoryProbe: {
        resolveEntry: () => ({ entryPoint: ENTRY, entryReady }),
        callTool,
      },
    }),
  );
}

async function post(app: ReturnType<typeof createApp>, pathName: string, body: unknown) {
  return app.request(pathName, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("项目记忆连接器设置", () => {
  it("入口固定指向构建产物，请求不能改路径或地址", async () => {
    const resolved = resolveProjectMemoryEntry();
    expect(resolved.entryPoint.endsWith(`${path.sep}dist${path.sep}${PROJECT_MEMORY_ENTRY_FILE}`)).toBe(true);

    const settings = new SettingsStore(null);
    await settings.save({ mcpUrl: "http://127.0.0.1:9999/mcp/", mode: "live" });
    const calls: string[] = [];
    const app = createApp(
      deps({
        settings,
        projectMemoryProbe: {
          resolveEntry: () => ({ entryPoint: ENTRY, entryReady: true }),
          callTool: async (name) => {
            calls.push(name);
            return { facts: [] };
          },
        },
      }),
    );
    const rejected = await post(app, "/api/project-memory/config", {
      groupId: "north-memory",
      mode: "live",
      command: "bash",
      entryPoint: "/tmp/evil.js",
      mcpUrl: "http://10.0.0.8/mcp",
      token: "sk-abcdefghij",
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: expect.stringContaining("不会接受命令") });
    expect(calls).toEqual([]);

    const saved = await post(app, "/api/project-memory/config", { groupId: "north-memory", mode: "live" });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as {
      groupId: string;
      mcpUrl: string;
      entryPoint: string;
      configText: string;
      config: { mcpServers: { "graphiti-project-memory": { command: string; args: string[]; env: Record<string, string> } } };
      steps: string[];
    };
    expect(body.groupId).toBe("north-memory");
    expect(body.mcpUrl).toBe("http://127.0.0.1:9999/mcp");
    expect(body.entryPoint).toBe(ENTRY);
    expect(body.config.mcpServers["graphiti-project-memory"]).toEqual({
      command: "node",
      args: [ENTRY],
      env: {
        GRAPHITI_MEMORY_GROUP: "north-memory",
        GRAPHITI_MEMORY_MODE: "live",
        GRAPHITI_MCP_URL: "http://127.0.0.1:9999/mcp",
      },
    });
    expect(body.configText).toContain(ENTRY);
    expect(body.steps.join("\n")).toContain("Custom connector → Config");
    expect(JSON.stringify(body)).not.toContain("sk-abcdefghij");
    expect(calls).toEqual([]);
  });

  it("选中项目时展示它绑定的分组，不选且不填分组时不会回到 main", async () => {
    const taskPrep = new TaskPrepStore(null, () => NOW);
    taskPrep.book.createProject({
      name: "北楼",
      groupId: "north-memory",
      codyncBot: "纸样",
      workdir: "/tmp/north-secret",
    });
    taskPrep.book.createProject({
      name: "南楼",
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      codyncBot: "墨线",
      workdir: "/tmp/south",
    });
    const app = createApp(deps({ taskPrep, projectMemoryProbe: { resolveEntry: () => ({ entryPoint: ENTRY, entryReady: true }) } }));
    const listed = await app.request("/api/project-memory/setup");
    const catalog = (await listed.json()) as { projects: Array<{ id: string; name: string; groupId: string }>; note: string };
    expect(catalog.projects.map((project) => project.name)).toEqual(["北楼", "南楼"]);
    expect(JSON.stringify(catalog)).not.toContain("/tmp/north-secret");
    expect(catalog.note).toContain("不会回退到 main");

    const north = catalog.projects[0];
    const configured = await post(app, "/api/project-memory/config", { projectId: north?.id, mode: "sample" });
    expect(configured.status).toBe(200);
    const configBody = (await configured.json()) as { groupId: string; projectName: string };
    expect(configBody.groupId).toBe("north-memory");
    expect(configBody.projectName).toBe("北楼");

    const overridden = await post(app, "/api/project-memory/config", {
      projectId: north?.id,
      groupId: PROJECT_MEMORY_OTHER_GROUP,
      mode: "sample",
    });
    expect(overridden.status).toBe(400);
    expect(await overridden.json()).toMatchObject({ error: expect.stringContaining("不能改成别的分组") });

    const missingGroup = await post(app, "/api/project-memory/config", { mode: "sample" });
    expect(missingGroup.status).toBe(400);
    const missingBody = (await missingGroup.json()) as { error: string };
    expect(missingBody.error).toContain("不会回退到 main");
    expect(missingBody.error).not.toContain("分组 main");

    const explicit = await post(app, "/api/project-memory/config", { groupId: "main", mode: "sample" });
    expect(explicit.status).toBe(200);
    expect(((await explicit.json()) as { groupId: string }).groupId).toBe("main");
  });

  it("只读测试区分没有构建产物、服务不可用、空结果和成功，并且不串组", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const missing = appWith(false, async (name, args) => {
      calls.push({ name, args });
      throw new Error("不应该在缺少构建产物时调用");
    });
    const missingResult = await post(missing, "/api/project-memory/test", {
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "live",
    });
    expect(missingResult.status).toBe(200);
    expect(await missingResult.json()).toMatchObject({ outcome: "missing-build", title: "还没有构建产物" });
    expect(calls).toEqual([]);

    const unavailable = appWith(true, async () => {
      throw new McpCallError("fetch failed");
    });
    const unavailableResult = await post(unavailable, "/api/project-memory/test", {
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "live",
    });
    const unavailableBody = (await unavailableResult.json()) as { outcome: string; title: string; detail: string };
    expect(unavailableBody.outcome).toBe("unavailable");
    expect(unavailableBody.title).toBe("Graphiti 服务不可用");
    expect(unavailableBody.detail).not.toContain("没有命中");

    const emptyLive = appWith(true, async (name, args) => {
      calls.push({ name, args });
      return {
        facts: [
          fact({ uuid: PROJECT_MEMORY_OTHER_FACT, fact: PROJECT_MEMORY_OTHER_TEXT, group_id: PROJECT_MEMORY_OTHER_GROUP }),
        ],
      };
    });
    const emptyResult = await post(emptyLive, "/api/project-memory/test", {
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "live",
    });
    const emptyBody = (await emptyResult.json()) as { outcome: string; title: string };
    expect(emptyBody.outcome).toBe("zero");
    expect(emptyBody.title).toBe("没有命中");
    expect(JSON.stringify(emptyBody)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(calls.at(-1)?.args.group_ids).toBe(PROJECT_MEMORY_BOUND_GROUP);

    const live = appWith(true, async (name, args) => {
      calls.push({ name, args });
      return {
        facts: [
          fact({ uuid: PROJECT_MEMORY_BOUND_FACT, fact: PROJECT_MEMORY_BOUND_TEXT, group_id: PROJECT_MEMORY_BOUND_GROUP }),
          fact({ uuid: PROJECT_MEMORY_OTHER_FACT, fact: PROJECT_MEMORY_OTHER_TEXT, group_id: PROJECT_MEMORY_OTHER_GROUP }),
          fact({ uuid: "cccccccc-cccc-4ccc-8ccc-ccccccccccc9", fact: "没有分组标记的事实", group_id: "" }),
        ],
      };
    });
    const liveResult = await post(live, "/api/project-memory/test", { groupId: PROJECT_MEMORY_BOUND_GROUP, mode: "live" });
    const liveBody = (await liveResult.json()) as {
      outcome: string;
      tools: string[];
      facts: Array<{ uuid: string; groupId: string }>;
      query: string;
    };
    expect(liveBody.outcome).toBe("success");
    expect(liveBody.query).toBe(PROJECT_MEMORY_NAME);
    expect(liveBody.tools).toEqual([...PROJECT_MEMORY_TOOLS]);
    expect(liveBody.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT]);
    expect(JSON.stringify(liveBody)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(JSON.stringify(liveBody)).not.toContain("没有分组标记");
    expect(JSON.stringify(liveBody)).not.toContain("fact_embedding");
    expect(JSON.stringify(liveBody)).not.toContain("sk-abcdefghij");

    let sampleCalls = 0;
    const sample = appWith(true, async () => {
      sampleCalls += 1;
      throw new Error("样例模式不应调用 MCP");
    });
    const sampleResult = await post(sample, "/api/project-memory/test", {
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "sample",
    });
    const sampleBody = (await sampleResult.json()) as { outcome: string; facts: Array<{ uuid: string; fact: string }> };
    expect(sampleCalls).toBe(0);
    expect(sampleBody.outcome).toBe("success");
    expect(sampleBody.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_EXPIRED_FACT]);
    expect(JSON.stringify(sampleBody)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    const otherGroup = appWith(true, async () => {
      throw new Error("样例模式不应调用 MCP");
    });
    const otherResult = await post(otherGroup, "/api/project-memory/test", { groupId: "gamma-memory", mode: "sample" });
    const otherBody = (await otherResult.json()) as { outcome: string };
    expect(otherBody.outcome).toBe("zero");
    expect(JSON.stringify(otherBody)).not.toContain(PROJECT_MEMORY_BOUND_TEXT);
    expect(JSON.stringify(otherBody)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    const beta = appWith(true);
    const betaResult = await post(beta, "/api/project-memory/test", {
      groupId: PROJECT_MEMORY_OTHER_GROUP,
      mode: "sample",
    });
    const betaBody = (await betaResult.json()) as { outcome: string; facts: Array<{ uuid: string }> };
    expect(betaBody.outcome).toBe("success");
    expect(betaBody.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_OTHER_FACT]);
    expect(JSON.stringify(betaBody)).not.toContain(PROJECT_MEMORY_BOUND_TEXT);
  });
});

describe("项目记忆只读试用", () => {
  it("两个同名项目各自只读到自己的分组，失效事实仍返回", async () => {
    const taskPrep = new TaskPrepStore(null, () => NOW);
    const alpha = taskPrep.book.createProject({
      name: PROJECT_MEMORY_NAME,
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      codyncBot: "纸样",
      workdir: "/tmp/alpha-secret",
    });
    const beta = taskPrep.book.createProject({
      name: PROJECT_MEMORY_NAME,
      groupId: PROJECT_MEMORY_OTHER_GROUP,
      codyncBot: "墨线",
      workdir: "/tmp/beta-secret",
    });
    let sampleCalls = 0;
    const app = createApp(
      deps({
        taskPrep,
        projectMemoryProbe: {
          resolveEntry: () => ({ entryPoint: ENTRY, entryReady: true }),
          callTool: async () => {
            sampleCalls += 1;
            throw new Error("样例模式不应调用 MCP");
          },
        },
      }),
    );

    const rejected = await post(app, "/api/project-memory/trial", {
      projectId: alpha.id,
      groupId: PROJECT_MEMORY_OTHER_GROUP,
      mode: "sample",
      step: "query",
      query: PROJECT_MEMORY_NAME,
      command: "bash",
    });
    expect(rejected.status).toBe(400);
    expect(sampleCalls).toBe(0);

    const alphaQuery = await trial(app, { projectId: alpha.id, mode: "sample", step: "query", query: PROJECT_MEMORY_NAME });
    expect(alphaQuery.outcome).toBe("success");
    expect(alphaQuery.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(alphaQuery.projectName).toBe(PROJECT_MEMORY_NAME);
    expect(alphaQuery.facts?.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_EXPIRED_FACT]);
    expect(alphaQuery.facts?.find((item) => item.uuid === PROJECT_MEMORY_EXPIRED_FACT)?.temporalLabel).toBe("已失效");
    expect(JSON.stringify(alphaQuery)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(JSON.stringify(alphaQuery)).not.toContain("/tmp/alpha-secret");

    const betaQuery = await trial(app, { projectId: beta.id, mode: "sample", step: "query", query: PROJECT_MEMORY_NAME });
    expect(betaQuery.groupId).toBe(PROJECT_MEMORY_OTHER_GROUP);
    expect(betaQuery.facts?.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_OTHER_FACT]);
    expect(JSON.stringify(betaQuery)).not.toContain(PROJECT_MEMORY_BOUND_TEXT);
    expect(JSON.stringify(betaQuery)).not.toContain(PROJECT_MEMORY_EXPIRED_TEXT);
    expect(sampleCalls).toBe(0);

    const expired = await trial(app, { projectId: alpha.id, mode: "sample", step: "fact", uuid: PROJECT_MEMORY_EXPIRED_FACT });
    expect(expired.outcome).toBe("success");
    expect(expired.fact?.temporalLabel).toBe("已失效");
    expect(expired.fact?.fact).toBe(PROJECT_MEMORY_EXPIRED_TEXT);

    const foreignFact = await trial(app, { projectId: alpha.id, mode: "sample", step: "fact", uuid: PROJECT_MEMORY_OTHER_FACT });
    expect(foreignFact.outcome).toBe("not-found");
    expect(foreignFact.fact).toBeNull();
    expect(JSON.stringify(foreignFact)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    const traced = await trial(app, {
      projectId: alpha.id,
      mode: "sample",
      step: "trace",
      uuids: [PROJECT_MEMORY_BOUND_EPISODE, PROJECT_MEMORY_ARCHIVED_EPISODE, PROJECT_MEMORY_OTHER_EPISODE],
    });
    expect(traced.outcome).toBe("success");
    expect(traced.episodes?.map((item) => item.content)).toEqual([PROJECT_MEMORY_BOUND_BODY]);
    expect(traced.missing?.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_ARCHIVED_EPISODE, PROJECT_MEMORY_OTHER_EPISODE]);
    expect(JSON.stringify(traced)).not.toContain(PROJECT_MEMORY_OTHER_BODY);

    const unreadable = await trial(app, {
      projectId: alpha.id,
      mode: "sample",
      step: "trace",
      uuids: [PROJECT_MEMORY_ARCHIVED_EPISODE],
    });
    expect(unreadable.outcome).toBe("unreadable");
    expect(unreadable.episodes).toEqual([]);
    expect(unreadable.missing?.[0]?.uuid).toBe(PROJECT_MEMORY_ARCHIVED_EPISODE);
    expect(unreadable.missing?.[0]?.rangeNote).toBeTruthy();

    const empty = await trial(app, { projectId: alpha.id, mode: "sample", step: "query", query: PROJECT_MEMORY_EMPTY_QUERY });
    expect(empty.outcome).toBe("zero");
    expect(empty.facts).toEqual([]);
  });

  it("连接失败不是空结果，绑定分组上的串组正文也会被丢掉", async () => {
    const calls: string[] = [];
    const unavailable = appWith(true, async (name) => {
      calls.push(name);
      throw new McpCallError("fetch failed");
    });
    const down = await trial(unavailable, { groupId: PROJECT_MEMORY_BOUND_GROUP, mode: "live", step: "query", query: PROJECT_MEMORY_NAME });
    expect(down.outcome).toBe("unavailable");
    expect(down.title).toBe("Graphiti 服务不可用");
    expect(down.detail).not.toContain("没有命中");
    expect(down.facts).toEqual([]);

    const leaked = appWith(true, async () => ({
      facts: [
        fact({ uuid: PROJECT_MEMORY_BOUND_FACT, fact: PROJECT_MEMORY_OTHER_TEXT, group_id: PROJECT_MEMORY_BOUND_GROUP }),
      ],
    }));
    const hidden = await trial(leaked, { groupId: PROJECT_MEMORY_BOUND_GROUP, mode: "live", step: "query", query: PROJECT_MEMORY_NAME });
    expect(hidden.outcome).toBe("error");
    expect(hidden.title).toBe("出现了其他分组的内容");
    expect(JSON.stringify(hidden)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(calls).toEqual(["search_memory_facts"]);
  });
});

async function trial(app: ReturnType<typeof createApp>, body: unknown) {
  const response = await post(app, "/api/project-memory/trial", body);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    outcome: string;
    title: string;
    detail: string;
    groupId: string;
    projectName: string | null;
    fact: { fact?: string; temporalLabel?: string } | null;
    facts?: Array<{ uuid: string; temporalLabel: string }>;
    episodes?: Array<{ content: string }>;
    missing?: Array<{ uuid: string; rangeNote: string }>;
  };
}
