import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  TASK_HISTORICAL_MARK,
  TASK_PREP_NORTH_CURRENT,
  TASK_PREP_NORTH_EPISODES,
  TASK_PREP_NORTH_GROUP,
  TASK_PREP_NORTH_HISTORY,
  TASK_PREP_NORTH_UNSELECTED,
  TASK_PREP_QUERY,
  TASK_PREP_SOUTH_CURRENT,
  TASK_PREP_SOUTH_EPISODE,
  TASK_PREP_SOUTH_GROUP,
  SampleMemory,
  buildTaskBrief,
  type MemoryFact,
  type TaskDraft,
  type TaskProject,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient, type McpTransport } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { createRuntime } from "./runtime.js";
import { SettingsStore } from "./settingsStore.js";
import { TaskPrepStore } from "./taskPrepStore.js";

const SECRET = "sk-abcdefghij";
const NOW = new Date("2026-11-30T04:00:00.000Z");

function refusingTransport(calls: string[]): McpTransport {
  return {
    async post(_url, body) {
      const message = body as { method?: string; params?: { name?: string } };
      calls.push(message.method === "tools/call" ? (message.params?.name ?? "tools/call") : (message.method ?? "unknown"));
      throw new Error("样例测试不应连接 MCP");
    },
  };
}

function deps(partial: Partial<AppDeps> & { calls?: string[] } = {}): AppDeps {
  const calls = partial.calls ?? [];
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp: partial.mcp ?? new McpClient(refusingTransport(calls), () => settings.current.mcpUrl),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    taskPrep: partial.taskPrep,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

async function sampleSettings(): Promise<SettingsStore> {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample" });
  return settings;
}

function selectedPayload(fact: MemoryFact & { temporal?: string }) {
  const temporal = fact.temporal ?? "current";
  return {
    uuid: fact.uuid,
    fact: fact.fact,
    name: fact.name,
    groupId: fact.group_id,
    validAt: fact.valid_at,
    invalidAt: fact.invalid_at,
    episodes: fact.episodes,
    temporal,
    historical: temporal !== "current",
    apiKey: SECRET,
    fact_embedding: [1, 2, 3],
  };
}

describe("项目任务准备", () => {
  it("样例里只把勾选的三条写进草稿，重启后仍能打开", async () => {
    const calls: string[] = [];
    const dir = await mkdtemp(path.join(tmpdir(), "task-prep-"));
    const file = path.join(dir, "task-prep.json");
    const settings = await sampleSettings();
    const store = new TaskPrepStore(file, () => NOW);
    const app = createApp(deps({ calls, settings, taskPrep: store }));

    const queried = await app.request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: TASK_PREP_QUERY, groupId: TASK_PREP_NORTH_GROUP, limit: 20 }),
    });
    expect(queried.status).toBe(200);
    const queryBody = (await queried.json()) as { facts: Array<MemoryFact & { temporal: string }> };
    expect(queryBody.facts.map((fact) => fact.uuid)).toEqual([
      ...TASK_PREP_NORTH_CURRENT,
      TASK_PREP_NORTH_UNSELECTED,
      TASK_PREP_NORTH_HISTORY,
    ]);
    expect(queryBody.facts.find((fact) => fact.uuid === TASK_PREP_NORTH_CURRENT[0])?.temporal).toBe("current");
    expect(queryBody.facts.find((fact) => fact.uuid === TASK_PREP_NORTH_HISTORY)?.temporal).toBe("expired");
    expect(queryBody.facts.some((fact) => fact.uuid === TASK_PREP_SOUTH_CURRENT)).toBe(false);

    const traced = await app.request("/api/episodes/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: TASK_PREP_NORTH_GROUP, uuids: [TASK_PREP_NORTH_EPISODES[3]] }),
    });
    expect(traced.status).toBe(200);
    const traceBody = (await traced.json()) as { episodes: Array<{ content: string }> };
    expect(traceBody.episodes[0]?.content).toContain("旧路径");

    const north = await app.request("/api/task-prep/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "北窗控制台",
        groupId: TASK_PREP_NORTH_GROUP,
        codyncBot: "north-bot",
        workdir: "/tmp/north",
        apiKey: SECRET,
      }),
    });
    expect(north.status).toBe(200);
    const northBody = (await north.json()) as { project: TaskProject };
    const south = await app.request("/api/task-prep/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "南窗实验室",
        groupId: TASK_PREP_SOUTH_GROUP,
        codyncBot: "south-bot",
        workdir: "/tmp/south",
      }),
    });
    expect(south.status).toBe(200);

    const chosen = queryBody.facts.filter((fact) => fact.uuid !== TASK_PREP_NORTH_UNSELECTED);
    const saved = await app.request("/api/task-prep/drafts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: northBody.project.id,
        goal: "守住北窗已经生效的决定。",
        acceptance: "复制出来的任务只包含勾选的三条。",
        constraints: "不派单，也不改工作台导航。",
        facts: chosen.map((fact) => selectedPayload(fact)),
        token: SECRET,
      }),
    });
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as { draft: TaskDraft; brief: string };
    expect(savedBody.brief).toBe(buildTaskBrief(savedBody.draft));
    expect(savedBody.brief).toContain("选中的事实（3 条）");
    expect(savedBody.brief.match(/【当前有效】/g)).toHaveLength(2);
    expect(savedBody.brief.match(new RegExp(`【${TASK_HISTORICAL_MARK}】`, "g"))).toHaveLength(1);
    expect(savedBody.brief).not.toContain("操作日志");
    expect(savedBody.brief).not.toContain("南窗实验室");
    expect(savedBody.brief).not.toContain(TASK_PREP_SOUTH_EPISODE);
    expect(savedBody.brief).not.toContain(SECRET);
    expect(JSON.stringify(savedBody.draft)).not.toContain("apiKey");
    expect(JSON.stringify(savedBody.draft)).not.toContain("fact_embedding");

    const mixed = await app.request("/api/task-prep/drafts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: northBody.project.id,
        goal: "不该混进来。",
        acceptance: "失败。",
        constraints: "失败。",
        facts: [
          selectedPayload({
            ...(queryBody.facts[0] as MemoryFact),
            uuid: TASK_PREP_SOUTH_CURRENT,
            fact: "任务准备样例：南窗实验室当前决定使用另一套工作目录。",
            group_id: TASK_PREP_SOUTH_GROUP,
            episodes: [TASK_PREP_SOUTH_EPISODE],
            temporal: "current",
          }),
        ],
      }),
    });
    expect(mixed.status).toBe(400);

    const renamed = await app.request(`/api/task-prep/projects/${northBody.project.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "北窗改名",
        groupId: TASK_PREP_SOUTH_GROUP,
        codyncBot: "south-bot",
        workdir: "/tmp/south",
      }),
    });
    expect(renamed.status).toBe(200);
    const kept = await app.request("/api/task-prep");
    const keptBody = (await kept.json()) as { projects: TaskProject[]; drafts: TaskDraft[] };
    expect(keptBody.projects).toHaveLength(2);
    expect(keptBody.drafts).toHaveLength(1);
    expect(keptBody.drafts[0]?.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(keptBody.drafts[0]?.codyncBot).toBe("north-bot");
    expect(keptBody.drafts[0]?.workdir).toBe("/tmp/north");
    expect(keptBody.drafts[0]?.projectName).toBe("北窗控制台");
    expect(buildTaskBrief(keptBody.drafts[0]!).includes("south-bot")).toBe(false);

    const rejected = await app.request("/api/task-prep/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `泄漏 ${SECRET}`, groupId: "main", codyncBot: "bot", workdir: "/tmp" }),
    });
    expect(rejected.status).toBe(400);
    expect(await readFile(file, "utf8")).not.toContain(SECRET);

    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    const raw = JSON.parse(await readFile(file, "utf8")) as { drafts: Array<{ facts: unknown[] }> };
    raw.drafts[0]?.facts.unshift({ ...(raw.drafts[0]?.facts[0] as object), fact_embedding: [9], apiKey: SECRET });
    await writeFile(file, `${JSON.stringify({ ...raw, password: SECRET, startCommand: ["npm"] }, null, 2)}\n`);
    const reloaded = new TaskPrepStore(file, () => NOW);
    await reloaded.load();
    expect(JSON.stringify(reloaded.book.listDrafts())).not.toContain("apiKey");
    expect(JSON.stringify(reloaded.book.listDrafts())).not.toContain("fact_embedding");
    expect(JSON.stringify(reloaded.book.listDrafts())).not.toContain(SECRET);
    await reloaded.updateProject(northBody.project.id, {
      name: "北窗控制台",
      groupId: TASK_PREP_NORTH_GROUP,
      codyncBot: "north-bot",
      workdir: "/tmp/north",
    });
    const rewritten = await readFile(file, "utf8");
    expect(rewritten).not.toContain(SECRET);
    expect(rewritten).not.toContain("apiKey");
    expect(rewritten).not.toContain("startCommand");
    expect(calls).toEqual([]);
  });

  it("createRuntime 把项目和草稿放在 settings.json 旁边", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "task-prep-runtime-"));
    const settingsFile = path.join(dir, "settings.json");
    const settings = new SettingsStore(settingsFile);
    await settings.save({ mode: "sample" });
    const first = await createRuntime(settingsFile);
    const created = await first.app.request("/api/task-prep/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "北窗控制台",
        groupId: TASK_PREP_NORTH_GROUP,
        codyncBot: "north-bot",
        workdir: "/tmp/north",
      }),
    });
    const project = ((await created.json()) as { project: TaskProject }).project;
    const queried = await first.app.request("/api/query/facts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: TASK_PREP_QUERY, groupId: TASK_PREP_NORTH_GROUP, limit: 20 }),
    });
    const facts = ((await queried.json()) as { facts: Array<MemoryFact & { temporal: string }> }).facts.filter(
      (fact) => fact.uuid !== TASK_PREP_NORTH_UNSELECTED,
    );
    const drafted = await first.app.request("/api/task-prep/drafts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: project.id,
        goal: "重启后还能打开。",
        acceptance: "草稿还在。",
        constraints: "不派单。",
        facts: facts.map((fact) => selectedPayload(fact)),
      }),
    });
    expect(drafted.status).toBe(200);
    const second = await createRuntime(settingsFile);
    const listed = await second.app.request("/api/task-prep");
    const body = (await listed.json()) as { projects: TaskProject[]; drafts: TaskDraft[] };
    expect(body.projects.map((item) => item.name)).toEqual(["北窗控制台"]);
    expect(body.drafts[0]?.goal).toBe("重启后还能打开。");
    expect(body.drafts[0]?.facts).toHaveLength(3);
    expect(body.drafts[0]?.facts.filter((fact) => fact.historical)).toHaveLength(1);
    const info = await stat(path.join(dir, "task-prep.json"));
    expect(info.mode & 0o777).toBe(0o600);
  });
});
