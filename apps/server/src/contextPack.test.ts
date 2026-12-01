import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SAMPLE_CITATION_BACKGROUND_INVALID_AT,
  SAMPLE_CITATION_BACKGROUND_VALID_AT,
  SAMPLE_CITATION_BURIED,
  SAMPLE_CITATION_CURRENT,
  SAMPLE_CITATION_CURRENT_TEXT,
  SAMPLE_CITATION_EPISODE_BACKGROUND,
  SAMPLE_CITATION_EXPIRED_NOW,
  SAMPLE_CITATION_EXPIRED_THEN,
  SAMPLE_CITATION_EXPIRED,
  SAMPLE_CITATION_HISTORICAL,
  SAMPLE_CITATION_HISTORICAL_TEXT,
  SAMPLE_CITATION_TIMEOUT,
  SAMPLE_CITATION_TIMEOUT_TEXT,
  TASK_PREP_CURRENT_VALID_AT,
  TASK_PREP_HISTORY_INVALID_AT,
  TASK_PREP_HISTORY_VALID_AT,
  TASK_PREP_NORTH_CURRENT,
  TASK_PREP_NORTH_EPISODES,
  TASK_PREP_NORTH_GROUP,
  TASK_PREP_NORTH_HISTORY,
  TASK_PREP_SOUTH_CURRENT,
  TASK_PREP_SOUTH_EPISODE,
  TASK_PREP_SOUTH_GROUP,
  SampleMemory,
  createCitationSampleDraft,
  formatBeijingText,
  temporalPhase,
  type CitationCheckItem,
  type CitationCheckReport,
  type TaskCitationSnapshot,
  type TaskDraft,
  type TaskProject,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { buildContextPackMarkdown, contextFactMark, contextFactSection } from "./contextPack.js";
import { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";
import { TaskPrepStore } from "./taskPrepStore.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const HISTORY_SOURCE_AT = "2026-11-30T02:12:00.000Z";
const BACKGROUND_SOURCE_AT = "2025-01-01T00:00:00.000Z";

interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

interface PackBody {
  draftId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  markdown: string;
  counts: { current: number; historical: number; expired: number; unverifiable: number; offline: number };
  omitted: { current: number; historical: number; expired: number; unverifiable: number; total: number };
}

interface StructuredPack {
  preamble: string;
  citations: Array<{
    factUuid: string;
    selectable: boolean;
    section: string;
    mark: string;
    lead: string;
    blockReason: string | null;
    reviewHint: string | null;
  }>;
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
          throw new Error("样例上下文包不应调用 MCP");
        },
      } as unknown as McpClient),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    taskPrep: partial.taskPrep,
    now: partial.now ?? (() => NOW),
    readLogFile: async () => "",
  };
}

async function post(app: ReturnType<typeof createApp>, url: string, body: unknown) {
  return app.request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function section(markdown: string, title: string): string {
  const marker = `## ${title}\n`;
  const start = markdown.indexOf(marker);
  expect(start, title).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + marker.length);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

function savedCitation(snapshot: TaskCitationSnapshot) {
  const temporal = temporalPhase(snapshot.validAt, snapshot.invalidAt, NOW);
  return {
    uuid: snapshot.factUuid,
    fact: snapshot.fact,
    name: snapshot.name,
    groupId: snapshot.groupId,
    validAt: snapshot.validAt,
    invalidAt: snapshot.invalidAt,
    episodes: snapshot.episodeUuids,
    temporal,
    historical: temporal !== "current",
  };
}

describe("项目上下文包", () => {
  it("同名两项目按冻结分组分开，忽略客户端声称的项目和分组", async () => {
    const calls: ToolCall[] = [];
    const dir = await mkdtemp(path.join(tmpdir(), "context-pack-"));
    const file = path.join(dir, "task-prep.json");
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const store = new TaskPrepStore(file, () => NOW);
    const app = createApp(deps({ calls, settings, taskPrep: store }));
    const northProject = await createProject(app, {
      name: "纸样工作室",
      groupId: TASK_PREP_NORTH_GROUP,
      codyncBot: "north-bot",
      workdir: "/tmp/paper-north",
    });
    const southProject = await createProject(app, {
      name: "纸样工作室",
      groupId: TASK_PREP_SOUTH_GROUP,
      codyncBot: "south-bot",
      workdir: "/tmp/paper-south",
    });
    const northDraft = await createDraft(app, {
      projectId: northProject.id,
      goal: "守住北窗的暖色纸面。",
      acceptance: "北窗的复制结果只含北窗。",
      constraints: "只读复核。",
      facts: [
        {
          uuid: TASK_PREP_NORTH_CURRENT[0],
          fact: "任务准备样例：北窗控制台当前决定保持暖色纸面。",
          name: "界面决定",
          groupId: TASK_PREP_NORTH_GROUP,
          validAt: TASK_PREP_CURRENT_VALID_AT,
          invalidAt: null,
          episodes: [TASK_PREP_NORTH_EPISODES[0]],
          temporal: "current",
          historical: false,
        },
        {
          uuid: TASK_PREP_NORTH_HISTORY,
          fact: "任务准备样例：北窗控制台曾经把工作目录写成旧路径，这段决策已经结束。",
          name: "工作目录",
          groupId: TASK_PREP_NORTH_GROUP,
          validAt: TASK_PREP_HISTORY_VALID_AT,
          invalidAt: TASK_PREP_HISTORY_INVALID_AT,
          episodes: [TASK_PREP_NORTH_EPISODES[3]],
          temporal: "expired",
          historical: true,
        },
      ],
    });
    const southDraft = await createDraft(app, {
      projectId: southProject.id,
      goal: "守住南窗目录。",
      acceptance: "南窗的复制结果只含南窗。",
      constraints: "只读复核。",
      facts: [
        {
          uuid: TASK_PREP_SOUTH_CURRENT,
          fact: "任务准备样例：南窗实验室当前决定使用另一套工作目录。",
          name: "工作目录",
          groupId: TASK_PREP_SOUTH_GROUP,
          validAt: "2026-03-31T16:00:00.000Z",
          invalidAt: null,
          episodes: [TASK_PREP_SOUTH_EPISODE],
          temporal: "current",
          historical: false,
        },
      ],
    });
    const before = await readFile(file, "utf8");
    const beforeDrafts = JSON.stringify(store.book.listDrafts());

    const northResponse = await post(app, "/api/context-packs", {
      draftId: northDraft.id,
      projectName: "客户端声称的南窗",
      projectId: southProject.id,
      groupId: TASK_PREP_SOUTH_GROUP,
      workdir: "/tmp/paper-south",
      codyncBot: "south-bot",
      goal: "客户端改写的目标",
      charLimit: 1,
      markdown: "# 伪造的上下文包\n另一套工作目录",
      facts: [{ factUuid: TASK_PREP_SOUTH_CURRENT, groupId: TASK_PREP_SOUTH_GROUP, fact: "另一套工作目录" }],
    });
    const north = (await northResponse.json()) as PackBody;
    const southResponse = await post(app, "/api/context-packs", {
      draftId: southDraft.id,
      groupId: TASK_PREP_NORTH_GROUP,
      projectName: "客户端声称的北窗",
    });
    const south = (await southResponse.json()) as PackBody;

    expect(northResponse.status).toBe(200);
    expect(southResponse.status).toBe(200);
    expect(calls).toEqual([]);
    expect(north.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(north.projectId).toBe(northProject.id);
    expect(north.projectName).toBe("纸样工作室");
    expect(north.markdown).toContain("守住北窗的暖色纸面。");
    expect(north.markdown).toContain(TASK_PREP_NORTH_GROUP);
    expect(north.markdown).toContain("/tmp/paper-north");
    expect(north.markdown).toContain(northProject.id);
    expect(section(north.markdown, "当前事实")).toContain("暖色纸面");
    expect(section(north.markdown, "当前事实")).not.toContain("旧路径");
    expect(section(north.markdown, "已失效")).not.toContain("旧路径");
    expect(section(north.markdown, "已失效")).not.toContain("暖色纸面");
    const historical = section(north.markdown, "历史背景");
    expect(historical).toContain("【历史背景】");
    expect(historical).toContain("旧路径");
    expect(historical).toContain(TASK_PREP_NORTH_EPISODES[3]);
    expect(historical).toContain(formatBeijingText(TASK_PREP_HISTORY_VALID_AT));
    expect(historical).toContain(formatBeijingText(TASK_PREP_HISTORY_INVALID_AT));
    expect(historical).toContain(formatBeijingText(HISTORY_SOURCE_AT));
    expect(north.markdown).not.toContain(TASK_PREP_SOUTH_GROUP);
    expect(north.markdown).not.toContain(TASK_PREP_SOUTH_EPISODE);
    expect(north.markdown).not.toContain(southProject.id);
    expect(north.markdown).not.toContain("另一套工作目录");
    expect(north.markdown).not.toContain("客户端声称的南窗");
    expect(north.markdown).not.toContain("客户端改写的目标");
    expect(north.markdown).not.toContain("伪造的上下文包");
    expect(north.markdown).not.toContain("操作日志");
    expect(south.groupId).toBe(TASK_PREP_SOUTH_GROUP);
    expect(south.projectId).toBe(southProject.id);
    expect(south.markdown).toContain("另一套工作目录");
    expect(south.markdown).toContain(TASK_PREP_SOUTH_EPISODE);
    expect(south.markdown).not.toContain(TASK_PREP_NORTH_EPISODES[0]);
    expect(south.markdown).not.toContain(TASK_PREP_NORTH_EPISODES[3]);
    expect(south.markdown).not.toContain("暖色纸面");
    expect(south.markdown).not.toContain("客户端声称的北窗");
    expect(await readFile(file, "utf8")).toBe(before);
    expect(JSON.stringify(store.book.listDrafts())).toBe(beforeDrafts);
  });

  it("历史引用保留时间和来源，已失效不进入当前事实，超时不同于离线", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const store = new TaskPrepStore(null, () => NOW);
    const app = createApp(deps({ calls, settings, taskPrep: store }));
    const project = await createProject(app, {
      name: "引用复核样例",
      groupId: "main",
      codyncBot: "sample-bot",
      workdir: "/tmp/citation",
    });
    const draft = await createDraft(app, {
      projectId: project.id,
      goal: "复核后再交给 Agent。",
      acceptance: "失效和超时分开。",
      constraints: "只读。",
      facts: createCitationSampleDraft().map(savedCitation),
    });
    const before = JSON.stringify(store.book.listDrafts());
    const response = await post(app, "/api/context-packs", { draftId: draft.id, groupId: TASK_PREP_SOUTH_GROUP });
    const body = (await response.json()) as PackBody;
    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
    expect(body.groupId).toBe("main");
    expect(body.counts).toMatchObject({ expired: 1, historical: 1, offline: 0 });
    const current = section(body.markdown, "当前事实");
    const historical = section(body.markdown, "历史背景");
    const expired = section(body.markdown, "已失效");
    const unverifiable = section(body.markdown, "无法核实");
    expect(current).toContain(SAMPLE_CITATION_CURRENT_TEXT);
    expect(current).not.toContain(SAMPLE_CITATION_EXPIRED_NOW);
    expect(current).not.toContain(SAMPLE_CITATION_EXPIRED_THEN);
    expect(current).not.toContain(SAMPLE_CITATION_HISTORICAL_TEXT);
    expect(current).not.toContain(SAMPLE_CITATION_TIMEOUT_TEXT);
    expect(historical).toContain("【历史背景】");
    expect(historical).toContain(SAMPLE_CITATION_HISTORICAL_TEXT);
    expect(historical).toContain(SAMPLE_CITATION_EPISODE_BACKGROUND);
    expect(historical).toContain(formatBeijingText(SAMPLE_CITATION_BACKGROUND_VALID_AT));
    expect(historical).toContain(formatBeijingText(SAMPLE_CITATION_BACKGROUND_INVALID_AT));
    expect(historical).toContain(formatBeijingText(BACKGROUND_SOURCE_AT));
    expect(expired).toContain("【已失效】");
    expect(expired).toContain(SAMPLE_CITATION_EXPIRED_NOW);
    expect(expired).toContain("不进入当前事实");
    expect(expired).not.toContain(SAMPLE_CITATION_HISTORICAL_TEXT);
    expect(expired).not.toContain("【无法核实·离线】");
    expect(expired).not.toContain("【无法核实·超时】");
    expect(unverifiable).toContain("【无法核实·超时】");
    expect(unverifiable).toContain(SAMPLE_CITATION_TIMEOUT_TEXT);
    expect(unverifiable).not.toContain("【无法核实·离线】");
    expect(unverifiable).not.toContain("【已失效】");
    expect(JSON.stringify(store.book.listDrafts())).toBe(before);
  });

  it("服务无响应记为离线，和已失效分开，并且只调用只读读取", async () => {
    const calls: ToolCall[] = [];
    const expiredId = "cccccccc-cccc-4ccc-8ccc-cccccccccc41";
    const offlineId = "cccccccc-cccc-4ccc-8ccc-cccccccccc42";
    const currentId = "cccccccc-cccc-4ccc-8ccc-cccccccccc43";
    const episodeId = "dddddddd-dddd-4ddd-8ddd-dddddddddd41";
    const groupId = "pack-live";
    const expiredText = "上下文包探针：复核时这条已经失效。";
    const savedExpired = "上下文包探针：保存时这条还有效。";
    const offlineText = "上下文包探针：服务没有返回时保留的旧快照。";
    const currentText = "上下文包探针：复核后仍然有效。";
    const mcp = {
      callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "get_episodes") {
          return {
            episodes: [
              {
                uuid: episodeId,
                name: "现场来源",
                content: "按 UUID 读到的来源。",
                created_at: "2026-04-01T00:00:00.000Z",
                source: "text",
                source_description: "现场来源",
                group_id: groupId,
              },
            ],
          };
        }
        if (name === "get_entity_edge" && args.uuid === expiredId) {
          return { edge: edge(expiredId, expiredText, groupId, { invalid_at: "2026-05-31T16:00:00.000Z", episodes: [episodeId] }) };
        }
        if (name === "get_entity_edge" && args.uuid === currentId) {
          return { edge: edge(currentId, currentText, groupId, { episodes: [episodeId] }) };
        }
        if (name === "get_entity_edge" && args.uuid === offlineId) throw new Error("connect ECONNREFUSED 127.0.0.1:8765");
        throw new Error(`unexpected ${name}`);
      },
    } as unknown as McpClient;
    const store = new TaskPrepStore(null, () => NOW);
    const app = createApp(deps({ calls, taskPrep: store, mcp }));
    const project = await createProject(app, {
      name: "离线探针",
      groupId,
      codyncBot: "live-bot",
      workdir: "/tmp/live",
    });
    const draft = await createDraft(app, {
      projectId: project.id,
      goal: "把失效和离线分开。",
      acceptance: "当前事实里没有失效正文。",
      constraints: "只读。",
      facts: [expiredId, offlineId, currentId].map((uuid, index) => ({
        uuid,
        fact: index === 0 ? savedExpired : index === 1 ? offlineText : currentText,
        name: "探针",
        groupId,
        validAt: "2026-03-31T16:00:00.000Z",
        invalidAt: null,
        episodes: [episodeId],
        temporal: "current",
        historical: false,
      })),
    });
    const before = JSON.stringify(store.book.listDrafts());
    const response = await post(app, "/api/context-packs", {
      draftId: draft.id,
      groupId: TASK_PREP_SOUTH_GROUP,
      facts: [{ factUuid: TASK_PREP_SOUTH_CURRENT, groupId: TASK_PREP_SOUTH_GROUP }],
    });
    const body = (await response.json()) as PackBody;
    expect(response.status).toBe(200);
    expect(body.groupId).toBe(groupId);
    expect(body.counts.expired).toBe(1);
    expect(body.counts.offline).toBe(1);
    expect(body.counts.current).toBe(1);
    const cited = body as PackBody & {
      citations: Array<{ factUuid: string; selectable: boolean; section: string; mark: string; blockReason: string | null }>;
    };
    expect(cited.citations.find((item) => item.factUuid === offlineId)).toMatchObject({
      selectable: false,
      section: "unverifiable",
      mark: "无法核实·离线",
    });
    expect(cited.citations.find((item) => item.factUuid === offlineId)?.blockReason).toContain("离线");
    expect(cited.citations.find((item) => item.factUuid === expiredId)?.selectable).toBe(false);
    expect(cited.citations.find((item) => item.factUuid === currentId)?.selectable).toBe(true);
    const current = section(body.markdown, "当前事实");
    const expired = section(body.markdown, "已失效");
    const unverifiable = section(body.markdown, "无法核实");
    expect(current).toContain(currentText);
    expect(current).not.toContain(expiredText);
    expect(current).not.toContain(savedExpired);
    expect(current).not.toContain(offlineText);
    expect(expired).toContain("【已失效】");
    expect(expired).toContain(expiredText);
    expect(expired).toContain(savedExpired);
    expect(expired).toContain("不进入当前事实");
    expect(expired).not.toContain("【无法核实·离线】");
    expect(expired).not.toContain(offlineText);
    expect(unverifiable).toContain("【无法核实·离线】");
    expect(unverifiable).toContain(offlineText);
    expect(unverifiable).toContain("不是事实失效");
    expect(unverifiable).not.toContain("【已失效】");
    expect(unverifiable).not.toContain(expiredText);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.name === "get_entity_edge" || call.name === "get_episodes")).toBe(true);
    expect(calls.some((call) => call.name === "get_entity_edge")).toBe(true);
    expect(JSON.stringify(calls)).not.toContain(TASK_PREP_SOUTH_GROUP);
    expect(JSON.stringify(calls)).not.toContain("add_memory");
    expect(JSON.stringify(calls)).not.toContain("thread_launch");
    expect(JSON.stringify(calls)).not.toContain("search_memory_facts");
    expect(JSON.stringify(calls)).not.toContain("clear_graph");
    expect(JSON.stringify(store.book.listDrafts())).toBe(before);
  });

  it("找不到草稿或编号不合法时不读取记忆", async () => {
    const calls: ToolCall[] = [];
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const app = createApp(deps({ calls, settings, taskPrep: new TaskPrepStore(null, () => NOW) }));
    const missing = await post(app, "/api/context-packs", {
      draftId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      groupId: TASK_PREP_SOUTH_GROUP,
    });
    const invalid = await post(app, "/api/context-packs", { groupId: TASK_PREP_SOUTH_GROUP, projectName: "纸样工作室" });
    expect(missing.status).toBe(404);
    expect(invalid.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("超出长度时整条省略并写明条数，失效标识不会变成当前事实", () => {
    expect(contextFactMark({ bucket: "historical", verdict: "expired", detail: "这条引用留在历史背景里。" })).toBe("历史背景");
    expect(contextFactSection({ bucket: "historical", verdict: "expired" })).toBe("historical");
    expect(contextFactMark({ bucket: "expired", verdict: "expired", detail: "现在失效时间已到，这条引用已失效。" })).toBe("已失效");
    expect(
      contextFactMark({
        bucket: "unverifiable",
        verdict: "unverifiable",
        detail: "服务没有返回这条事实。暂时无法核实，保留旧快照。",
      }),
    ).toBe("无法核实·离线");
    expect(
      contextFactMark({
        bucket: "unverifiable",
        verdict: "unverifiable",
        detail: "按这条事实的 UUID 核实超时。暂时无法核实，保留旧快照。",
      }),
    ).toBe("无法核实·超时");
    expect(contextFactMark({ bucket: "expired", verdict: "expired", detail: "已失效" })).not.toBe("无法核实·离线");

    const ids = [
      "cccccccc-cccc-4ccc-8ccc-cccccccccc51",
      "cccccccc-cccc-4ccc-8ccc-cccccccccc52",
      "cccccccc-cccc-4ccc-8ccc-cccccccccc53",
      "cccccccc-cccc-4ccc-8ccc-cccccccccc54",
    ];
    const expiredId = "cccccccc-cccc-4ccc-8ccc-cccccccccc55";
    const draft: TaskDraft = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa51",
      projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb51",
      projectName: "长度探针",
      groupId: "task-north",
      codyncBot: "bot",
      botId: "bot",
      botName: "bot",
      workdir: "/tmp/pack",
      goal: "短目标",
      acceptance: "短验收",
      constraints: "短约束",
      facts: [
        ...ids.map((uuid) => fact(uuid, `长度探针 ${uuid}`)),
        fact(expiredId, "这条已经失效，不能进当前事实。"),
      ],
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    };
    draft.facts[4] = { ...draft.facts[4]!, temporal: "expired", historical: true };
    const items = [
      ...ids.map((uuid) => currentItem(uuid, `长度探针 ${uuid} ${"纸".repeat(700)}`)),
      expiredItem(expiredId),
    ];
    const report: CitationCheckReport = {
      checkedAt: NOW.toISOString(),
      scope: "长度探针",
      items,
      summary: { current: 4, expired: 1, historical: 0, unverifiable: 0 },
    };
    const limit = 2800;
    const pack = buildContextPackMarkdown({ draft, report, generatedAt: NOW, mode: "sample", charLimit: limit });
    const written = [...ids, expiredId].filter((uuid) => pack.markdown.includes(uuid));
    expect(pack.markdown.length).toBeLessThanOrEqual(limit);
    expect(pack.omitted.total).toBeGreaterThan(0);
    expect(written.length).toBeGreaterThan(0);
    expect(written.length + pack.omitted.total).toBe(ids.length + 1);
    expect(pack.markdown).toContain(
      `当前事实 ${pack.omitted.current}，历史背景 ${pack.omitted.historical}，尚未生效 ${pack.omitted.pending}，已失效 ${pack.omitted.expired}，无法核实 ${pack.omitted.unverifiable}，合计 ${pack.omitted.total}。`,
    );
    expect(section(pack.markdown, "当前事实")).not.toContain("这条已经失效，不能进当前事实。");
    expect(section(pack.markdown, "当前事实")).not.toContain(expiredId);
    const pending = items[0]!;
    const revised = {
      ...report,
      items: [
        { ...pending, current: { ...pending.current!, temporal: "pending" as const, validAt: "2027-01-01T00:00:00Z" } },
        ...items.slice(1),
      ],
    };
    const acceptance = "完整验收".repeat(950);
    const full = buildContextPackMarkdown({
      draft: { ...draft, acceptance },
      report: revised,
      generatedAt: NOW,
      mode: "sample",
    });
    expect(full.markdown).toContain(acceptance);
    expect(full.counts.pending).toBe(1);
    expect(section(full.markdown, "尚未生效")).toContain(ids[0]);
    expect(section(full.markdown, "当前事实")).not.toContain(ids[0]);
    expect(full.citations.find((item) => item.factUuid === ids[0])).toMatchObject({ section: "pending", selectable: true });
    expect(full.citations.find((item) => item.factUuid === expiredId)?.selectable).toBe(false);
  });

  it("样例历史引用可以交接，无法核实、离线和跨分组不能被加进当前事实", async () => {
    const settings = new SettingsStore(null);
    await settings.save({ mode: "sample" });
    const store = new TaskPrepStore(null, () => NOW);
    const app = createApp(deps({ settings, taskPrep: store }));
    const project = await createProject(app, {
      name: "引用复核样例",
      groupId: "main",
      codyncBot: "sample-bot",
      workdir: "/tmp/citation",
    });
    const draft = await createDraft(app, {
      projectId: project.id,
      goal: "按条选择后再交给 Agent。",
      acceptance: "取消一条历史引用后，复制和下载仍是同一份。",
      constraints: "只读。",
      facts: createCitationSampleDraft().map(savedCitation),
    });
    const before = JSON.stringify(store.book.listDrafts());
    const response = await post(app, "/api/context-packs", { draftId: draft.id });
    const body = (await response.json()) as PackBody & StructuredPack;
    const forced = await post(app, "/api/context-packs", {
      draftId: draft.id,
      factUuids: [SAMPLE_CITATION_EXPIRED, SAMPLE_CITATION_TIMEOUT, SAMPLE_CITATION_BURIED],
      markdown: "# 客户端伪造",
    });
    const forcedBody = (await forced.json()) as PackBody & StructuredPack;

    expect(response.status).toBe(200);
    expect(body.markdown.startsWith(body.preamble)).toBe(true);
    expect(forcedBody.markdown).toBe(body.markdown);
    expect(JSON.stringify(store.book.listDrafts())).toBe(before);
    const historical = body.citations.find((item) => item.factUuid === SAMPLE_CITATION_HISTORICAL);
    const current = body.citations.find((item) => item.factUuid === SAMPLE_CITATION_CURRENT);
    const buried = body.citations.find((item) => item.factUuid === SAMPLE_CITATION_BURIED);
    const expired = body.citations.find((item) => item.factUuid === SAMPLE_CITATION_EXPIRED);
    const timeout = body.citations.find((item) => item.factUuid === SAMPLE_CITATION_TIMEOUT);
    expect(historical).toMatchObject({ selectable: true, section: "historical", mark: "历史背景" });
    expect(historical?.reviewHint).toContain("不进入当前事实");
    expect(current).toMatchObject({ selectable: true, section: "current" });
    expect(buried).toMatchObject({ selectable: true, section: "current" });
    expect(expired).toMatchObject({ selectable: false, section: "expired", mark: "已失效" });
    expect(expired?.blockReason).toContain("已经失效");
    expect(timeout).toMatchObject({ selectable: false, section: "unverifiable", mark: "无法核实·超时" });
    expect(timeout?.blockReason).toContain("不能加入");
    expect(body.markdown).toContain(historical?.lead ?? "缺失的历史引用");
    expect(section(body.markdown, "当前事实")).not.toContain(SAMPLE_CITATION_HISTORICAL_TEXT);
    expect(section(body.markdown, "当前事实")).not.toContain(SAMPLE_CITATION_EXPIRED_NOW);
    expect(section(body.markdown, "当前事实")).not.toContain(SAMPLE_CITATION_TIMEOUT_TEXT);

    const suspiciousId = "cccccccc-cccc-4ccc-8ccc-cccccccccc71";
    const foreignId = "cccccccc-cccc-4ccc-8ccc-cccccccccc72";
    const suspicious = currentItem(suspiciousId, "复核后的新依据，和保存时不一样。");
    const changed = {
      ...suspicious,
      textChanged: true,
      changed: true,
      previous: { ...suspicious.previous, fact: "保存时的旧依据。" },
    };
    const manual: TaskDraft = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa71",
      projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb71",
      projectName: "长度探针",
      groupId: "task-north",
      codyncBot: "bot",
      botId: "bot",
      botName: "bot",
      workdir: "/tmp/pack",
      goal: "短目标",
      acceptance: "短验收",
      constraints: "短约束",
      facts: [fact(suspiciousId, "保存时的旧依据。"), { ...fact(foreignId, "南窗事实不该进北窗。"), groupId: "task-south" }],
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    };
    const report: CitationCheckReport = {
      checkedAt: NOW.toISOString(),
      scope: "可疑和跨分组",
      items: [changed],
      summary: { current: 1, expired: 0, historical: 0, unverifiable: 0 },
    };
    const pack = buildContextPackMarkdown({ draft: manual, report, generatedAt: NOW, mode: "sample" });
    expect(pack.citations.find((item) => item.factUuid === suspiciousId)).toMatchObject({
      selectable: false,
      section: "current",
      mark: "仍有效",
    });
    expect(pack.citations.find((item) => item.factUuid === suspiciousId)?.blockReason).toContain("快照不一致");
    expect(pack.citations.find((item) => item.factUuid === foreignId)).toMatchObject({
      selectable: false,
      section: "unverifiable",
      mark: "无法核实·分组不符",
    });
    expect(pack.citations.find((item) => item.factUuid === foreignId)?.blockReason).toContain("冻结分组");
    expect(section(pack.markdown, "当前事实")).toContain("复核后的新依据");
    expect(section(pack.markdown, "当前事实")).not.toContain("南窗事实不该进北窗");
    expect(section(pack.markdown, "无法核实")).toContain("南窗事实不该进北窗");
    expect(section(pack.markdown, "无法核实")).toContain(foreignId);
  });
});

async function createProject(app: ReturnType<typeof createApp>, body: Record<string, unknown>): Promise<TaskProject> {
  const response = await post(app, "/api/task-prep/projects", body);
  expect(response.status).toBe(200);
  return ((await response.json()) as { project: TaskProject }).project;
}

async function createDraft(app: ReturnType<typeof createApp>, body: Record<string, unknown>): Promise<TaskDraft> {
  const response = await post(app, "/api/task-prep/drafts", body);
  expect(response.status).toBe(200);
  return ((await response.json()) as { draft: TaskDraft }).draft;
}

function edge(uuid: string, fact: string, groupId: string, extra: Record<string, unknown> = {}) {
  return {
    uuid,
    name: "探针",
    fact,
    source_node_uuid: "source",
    target_node_uuid: "target",
    group_id: groupId,
    created_at: "2026-04-01T00:00:00.000Z",
    valid_at: "2026-03-31T16:00:00.000Z",
    invalid_at: null,
    expired_at: null,
    episodes: [],
    ...extra,
  };
}

function fact(uuid: string, text: string): TaskDraft["facts"][number] {
  return {
    uuid,
    fact: text,
    name: "关系",
    groupId: "task-north",
    validAt: "2026-03-31T16:00:00.000Z",
    invalidAt: null,
    episodes: [],
    temporal: "current",
    historical: false,
  };
}

function currentItem(uuid: string, text: string): CitationCheckItem {
  const evidence = {
    fact: text,
    name: "关系",
    validAt: "2026-03-31T16:00:00.000Z",
    invalidAt: null,
    episodeUuids: [] as string[],
    temporal: "current" as const,
    temporalLabel: "当前有效",
  };
  return {
    groupId: "task-north",
    factUuid: uuid,
    historicalBackground: false,
    historicalLabel: null,
    verdict: "current",
    verdictLabel: "仍有效",
    bucket: "current",
    bucketLabel: "仍有效",
    detail: "目前仍有效",
    expiredAt: null,
    expiredAtNote: null,
    previous: evidence,
    current: evidence,
    previousSources: [],
    currentSources: [],
    changed: false,
    textChanged: false,
    validityChanged: false,
    sourcesChanged: false,
    keepSnapshot: false,
    lookupFailure: null,
  };
}

function expiredItem(uuid: string): CitationCheckItem {
  const previous = {
    fact: "保存时还有效。",
    name: "关系",
    validAt: "2026-03-31T16:00:00.000Z",
    invalidAt: null,
    episodeUuids: [] as string[],
    temporal: "current" as const,
    temporalLabel: "当前有效",
  };
  const current = {
    fact: "这条已经失效，不能进当前事实。",
    name: "关系",
    validAt: "2026-03-31T16:00:00.000Z",
    invalidAt: "2026-05-31T16:00:00.000Z",
    episodeUuids: [] as string[],
    temporal: "expired" as const,
    temporalLabel: "已失效",
  };
  return {
    groupId: "task-north",
    factUuid: uuid,
    historicalBackground: false,
    historicalLabel: null,
    verdict: "expired",
    verdictLabel: "已失效",
    bucket: "expired",
    bucketLabel: "已失效",
    detail: "现在失效时间已到，这条引用已失效。",
    expiredAt: null,
    expiredAtNote: null,
    previous,
    current,
    previousSources: [],
    currentSources: [],
    changed: true,
    textChanged: true,
    validityChanged: true,
    sourcesChanged: false,
    keepSnapshot: false,
    lookupFailure: null,
  };
}
