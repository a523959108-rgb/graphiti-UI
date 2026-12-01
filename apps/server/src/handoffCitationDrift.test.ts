import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DISPATCH_SAMPLE_DRAFT,
  HANDOFF_CITATION_DRIFT_EMPTY,
  SampleMemory,
  type MemoryEpisode,
  type MemoryFact,
  type TaskDraftSnapshot,
} from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { DispatchStore } from "./dispatchStore.js";
import { HandoffStore } from "./handoffStore.js";
import { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";

const SECRET = "sk-abcdefghij";
const NOW = new Date("2026-11-30T08:30:00.000Z");
const SOUTH_TEXT = "南窗不该被读到";

interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

function deps(partial: Partial<AppDeps> = {}): AppDeps {
  const settings = partial.settings ?? new SettingsStore(null);
  return {
    settings,
    logs: partial.logs ?? new LogBuffer(() => NOW),
    mcp:
      partial.mcp ??
      ({
        callTool: async () => {
          throw new Error("live mcp should not be called");
        },
      } as unknown as McpClient),
    probe: partial.probe ?? (async () => ({ listening: false, pid: null, command: null })),
    fetchHealth: partial.fetchHealth ?? (async () => ({ ok: true, detail: "healthy" })),
    processes: partial.processes ?? new ProcessControl(),
    sample: partial.sample ?? new SampleMemory(NOW),
    handoffs: partial.handoffs,
    dispatch: partial.dispatch,
    now: partial.now ?? (() => NOW),
    readLogFile: partial.readLogFile ?? (async () => ""),
  };
}

function factOf(uuid: string, groupId: string, fact: string, extra: Partial<MemoryFact> = {}): MemoryFact {
  return {
    uuid,
    name: "摆放",
    fact,
    source_node_uuid: "source",
    target_node_uuid: "target",
    group_id: groupId,
    created_at: "2026-11-01T00:00:00.000Z",
    valid_at: "2026-11-01T00:00:00.000Z",
    invalid_at: null,
    expired_at: null,
    episodes: ["ep-winter-place"],
    attributes: {},
    ...extra,
  };
}

function episodeOf(uuid: string, groupId: string, content: string): MemoryEpisode {
  return {
    uuid,
    name: "来源",
    content,
    created_at: "2026-11-20T00:00:00.000Z",
    source: "text",
    source_description: "来源",
    group_id: groupId,
  };
}

function taskDraft(groupId: string, fact: string): TaskDraftSnapshot {
  const current = DISPATCH_SAMPLE_DRAFT.facts[0];
  const history = DISPATCH_SAMPLE_DRAFT.facts[2];
  if (!current || !history) throw new Error("样例草稿缺事实");
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${groupId}`,
    projectId: `project-${groupId}`,
    projectName: "北窗纸样",
    groupId,
    goal: `${groupId} 的摆放决定`,
    acceptance: `写回分组 ${groupId}。`,
    facts: [
      { ...current, fact, groupId },
      { ...history, fact: `${groupId} 的旧决定`, groupId },
      { ...current, uuid: "fact-foreign", fact: "南窗不该出现", groupId: "task-other" },
    ],
  };
}

function finishImplement(dispatch: DispatchStore, groupId: string, fact: string, requestId: string, conclusion: string) {
  const draft = taskDraft(groupId, fact);
  const opened = dispatch.book.openImplement({
    draft,
    target: { botId: draft.botId, botName: draft.botName, folder: draft.folder, approval: "ask" },
    clientRequestId: requestId,
  });
  dispatch.book.markLaunched(opened.run.id, {
    botId: draft.botId,
    taskId: `task-${groupId}`,
    status: "working",
    replayed: false,
  });
  dispatch.book.applyWait(opened.run.id, {
    status: "done",
    activity: "已经写完",
    needsApproval: false,
    result: conclusion,
    cursor: null,
    timedOut: false,
  });
  dispatch.book.applyRead(opened.run.id, {
    status: "done",
    title: "实现",
    result: conclusion,
    lastReply: conclusion,
    conclusion,
    completedAt: NOW.toISOString(),
  });
  return opened.run.id;
}

async function sampleSettings(): Promise<SettingsStore> {
  const settings = new SettingsStore(null);
  await settings.save({ mode: "sample" });
  return settings;
}

function postDrift(app: ReturnType<typeof createApp>, runId: string, body: Record<string, unknown> = {}) {
  return app.request(`/api/handoffs/runs/${runId}/citation-drift`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("交接前引用变化", () => {
  it("分组和事实以派单冻结快照为准，忽略客户端声明的分组，并且不改派单或交接单", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoff-drift-group-"));
    const dispatchFile = path.join(dir, "dispatch-runs.json");
    const handoffFile = path.join(dir, "agent-handoffs.json");
    const dispatch = new DispatchStore(dispatchFile, () => NOW);
    const handoffs = new HandoffStore(handoffFile, () => NOW);
    const northFact = "北窗冻结原文。";
    const north = finishImplement(dispatch, "task-north", northFact, "11111111-1111-4111-8111-111111111111", "北窗已经写完。");
    finishImplement(dispatch, "task-south", "南窗目录。", "22222222-2222-4222-8222-222222222222", "南窗已经写完。");
    await dispatch.save();
    const before = await readFile(dispatchFile, "utf8");
    const stored = dispatch.book.getRun(north);
    const collaboration = stored ? dispatch.book.getHandoff(stored.handoffId) : null;
    const frozen = collaboration?.draft.facts[0];
    const history = collaboration?.draft.facts[1];
    if (!frozen || !history) throw new Error("没有冻结事实");
    const sample = new SampleMemory(NOW);
    sample.facts.push(
      factOf(frozen.uuid, "task-north", northFact),
      factOf(frozen.uuid, "task-south", SOUTH_TEXT),
      factOf(history.uuid, "task-north", history.fact, {
        name: history.name,
        valid_at: history.validAt,
        invalid_at: history.invalidAt,
        episodes: [...history.episodes],
      }),
    );
    const calls: string[] = [];
    const app = createApp(
      deps({
        settings: await sampleSettings(),
        sample,
        dispatch,
        handoffs,
        mcp: {
          callTool: async (name: string) => {
            calls.push(name);
            throw new Error("样例模式不应调用 MCP");
          },
        } as unknown as McpClient,
      }),
    );
    const forged = {
      groupId: "task-south",
      citations: [{ groupId: "task-south", factUuid: "fact-foreign", fact: "伪造正文" }],
      apiKey: SECRET,
    };
    const response = await postDrift(app, north, forged);
    const body = (await response.json()) as {
      queryOnly: boolean;
      groupId: string;
      implementationConclusion: string;
      items: Array<{ factUuid: string; bucket: string; current: { fact: string } | null; changed: boolean }>;
    };
    expect(response.status).toBe(200);
    expect(body.queryOnly).toBe(true);
    expect(body.groupId).toBe("task-north");
    expect(body.implementationConclusion).toBe("北窗已经写完。");
    expect(body.items.map((item) => item.factUuid).sort()).toEqual([frozen.uuid, history.uuid].sort());
    expect(body.items.find((item) => item.factUuid === frozen.uuid)).toMatchObject({
      bucket: "current",
      changed: false,
      current: { fact: northFact },
    });
    expect(body.items.find((item) => item.factUuid === history.uuid)?.bucket).toBe("historical");
    const text = JSON.stringify(body);
    expect(text).not.toContain(SOUTH_TEXT);
    expect(text).not.toContain("南窗不该出现");
    expect(text).not.toContain("伪造正文");
    expect(text).not.toContain("南窗目录");
    expect(text).not.toContain(SECRET);
    expect(calls).toEqual([]);
    expect(await readFile(dispatchFile, "utf8")).toBe(before);
    expect(dispatch.book.getHandoff(stored?.handoffId ?? "")?.draft.facts[0]?.fact).toBe(northFact);
    expect(handoffs.book.list()).toEqual([]);
    await expect(stat(handoffFile)).rejects.toMatchObject({ code: "ENOENT" });

    const again = await postDrift(app, north, forged);
    expect(again.status).toBe(200);
    expect(await readFile(dispatchFile, "utf8")).toBe(before);
  });

  it("按 UUID 看出正文、有效期和来源变化，重开后仍可再查", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoff-drift-change-"));
    const dispatchFile = path.join(dir, "dispatch-runs.json");
    const dispatch = new DispatchStore(dispatchFile, () => NOW);
    const frozenText = "冬季样衣放在最上层。";
    const runId = finishImplement(
      dispatch,
      "task-north",
      frozenText,
      "33333333-3333-4333-8333-333333333333",
      "实现结论：样衣仍在最上层。",
    );
    await dispatch.save();
    const before = await readFile(dispatchFile, "utf8");
    const stored = dispatch.book.getRun(runId);
    const collaboration = stored ? dispatch.book.getHandoff(stored.handoffId) : null;
    const place = collaboration?.draft.facts[0];
    const history = collaboration?.draft.facts[1];
    if (!place || !history) throw new Error("没有冻结事实");
    const sample = new SampleMemory(NOW);
    const episodeCount = sample.episodes.length;
    sample.facts.push(
      factOf(place.uuid, "task-north", "冬季样衣改放到中层。", {
        invalid_at: "2026-11-15T00:00:00.000Z",
        episodes: ["ep-moved"],
      }),
      factOf(history.uuid, "task-north", history.fact, {
        name: history.name,
        valid_at: history.validAt,
        invalid_at: history.invalidAt,
        episodes: [...history.episodes],
      }),
    );
    sample.episodes.push(episodeOf("ep-moved", "task-north", "改放之后的来源。"));
    const app = createApp(deps({ settings: await sampleSettings(), sample, dispatch, handoffs: new HandoffStore(null, () => NOW) }));
    const response = await postDrift(app, runId, { groupId: "task-south" });
    const body = (await response.json()) as {
      implementationConclusion: string;
      items: Array<{
        factUuid: string;
        bucket: string;
        verdict: string;
        textChanged: boolean;
        validityChanged: boolean;
        sourcesChanged: boolean;
        previous: { fact: string; episodeUuids: string[] };
        current: { fact: string; invalidAt: string | null; episodeUuids: string[] } | null;
        previousSources: Array<{ uuid: string }>;
        currentSources: Array<{ uuid: string; content: string | null }>;
        lookupFailure: string | null;
      }>;
    };
    expect(response.status).toBe(200);
    const changed = body.items.find((item) => item.factUuid === place.uuid);
    expect(changed).toMatchObject({
      bucket: "expired",
      verdict: "expired",
      lookupFailure: null,
      textChanged: true,
      validityChanged: true,
      sourcesChanged: true,
      previous: { fact: frozenText, episodeUuids: ["ep-winter-place"] },
      current: {
        fact: "冬季样衣改放到中层。",
        invalidAt: "2026-11-15T00:00:00.000Z",
        episodeUuids: ["ep-moved"],
      },
    });
    expect(changed?.previousSources.map((source) => source.uuid)).toEqual(["ep-winter-place"]);
    expect(changed?.currentSources).toEqual([expect.objectContaining({ uuid: "ep-moved", content: "改放之后的来源。" })]);
    const background = body.items.find((item) => item.factUuid === history.uuid);
    expect(background?.bucket).toBe("historical");
    expect(background?.sourcesChanged).toBe(false);
    expect(body.implementationConclusion).toBe("实现结论：样衣仍在最上层。");
    expect(JSON.stringify(body)).not.toContain("南窗不该出现");
    expect(sample.episodes).toHaveLength(episodeCount + 1);
    expect(await readFile(dispatchFile, "utf8")).toBe(before);

    const reopened = await postDrift(app, runId, {});
    expect(reopened.status).toBe(200);
    const reopenedBody = (await reopened.json()) as { items: Array<{ factUuid: string; textChanged: boolean }> };
    expect(reopenedBody.items.find((item) => item.factUuid === place.uuid)?.textChanged).toBe(true);
    expect(await readFile(dispatchFile, "utf8")).toBe(before);
  });

  it("离线时区分超时和无法核实，恢复后可以再查；空快照和未知派单不会写坏状态", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "handoff-drift-offline-"));
    const dispatchFile = path.join(dir, "dispatch-runs.json");
    const dispatch = new DispatchStore(dispatchFile, () => NOW);
    const place = DISPATCH_SAMPLE_DRAFT.facts[0];
    const label = DISPATCH_SAMPLE_DRAFT.facts[1];
    if (!place || !label) throw new Error("样例草稿缺事实");
    const draft: TaskDraftSnapshot = {
      ...DISPATCH_SAMPLE_DRAFT,
      id: "draft-task-live",
      projectId: "project-task-live",
      groupId: "task-live",
      facts: [
        { ...place, fact: "离线前的摆放。", groupId: "task-live" },
        { ...label, fact: "离线前的标签。", groupId: "task-live" },
      ],
    };
    const opened = dispatch.book.openImplement({
      draft,
      target: { botId: draft.botId, botName: draft.botName, folder: draft.folder, approval: "ask" },
      clientRequestId: "44444444-4444-4444-8444-444444444444",
    });
    dispatch.book.markLaunched(opened.run.id, { botId: draft.botId, taskId: "task-live", status: "working", replayed: false });
    dispatch.book.applyWait(opened.run.id, {
      status: "done",
      activity: "已经写完",
      needsApproval: false,
      result: "离线前写完。",
      cursor: null,
      timedOut: false,
    });
    dispatch.book.applyRead(opened.run.id, {
      status: "done",
      title: "实现",
      result: "离线前写完。",
      lastReply: "离线前写完。",
      conclusion: "离线前写完。",
      completedAt: NOW.toISOString(),
    });
    const empty = dispatch.book.openImplement({
      draft: { ...draft, id: "draft-empty", projectId: "project-empty", facts: [] },
      target: { botId: draft.botId, botName: draft.botName, folder: draft.folder, approval: "ask" },
      clientRequestId: "55555555-5555-4555-8555-555555555555",
    });
    await dispatch.save();
    const before = await readFile(dispatchFile, "utf8");
    const calls: ToolCall[] = [];
    let online = false;
    const mcp = {
      callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "add_memory" || name === "search_memory_facts") throw new Error(`不该调用 ${name}`);
        if (!online) {
          if (name === "get_entity_edge" && args.uuid === place.uuid) {
            const error = new Error("The operation was aborted due to timeout");
            error.name = "TimeoutError";
            throw error;
          }
          throw new Error("connect ECONNREFUSED 127.0.0.1:8765");
        }
        if (name === "get_episodes") {
          return {
            episodes: [episodeOf("ep-back", "task-live", "恢复后来源。")],
          };
        }
        if (name === "get_entity_edge" && args.uuid === place.uuid) {
          return {
            edge: factOf(place.uuid, "task-live", "恢复后改到中层。", { episodes: ["ep-back"] }),
          };
        }
        if (name === "get_entity_edge" && args.uuid === label.uuid) {
          return { edge: factOf(label.uuid, "task-live", "离线前的标签。", { episodes: ["ep-winter-label"] }) };
        }
        throw new Error(`unexpected ${name}`);
      },
    } as unknown as McpClient;
    const app = createApp(deps({ dispatch, mcp, handoffs: new HandoffStore(null, () => NOW) }));

    const offline = await postDrift(app, opened.run.id, { groupId: "main" });
    const offlineBody = (await offline.json()) as {
      groupId: string;
      items: Array<{ factUuid: string; lookupFailure: string | null; bucket: string; current: unknown; previous: { fact: string } }>;
    };
    expect(offline.status).toBe(200);
    expect(offlineBody.groupId).toBe("task-live");
    expect(offlineBody.items.find((item) => item.factUuid === place.uuid)).toMatchObject({
      lookupFailure: "timeout",
      bucket: "unverifiable",
      current: null,
      previous: { fact: "离线前的摆放。" },
    });
    expect(offlineBody.items.find((item) => item.factUuid === label.uuid)).toMatchObject({
      lookupFailure: "unavailable",
      bucket: "unverifiable",
      current: null,
      previous: { fact: "离线前的标签。" },
    });
    expect(calls.map((call) => call.name)).not.toContain("add_memory");
    expect(calls.map((call) => call.name)).not.toContain("search_memory_facts");
    expect(calls.filter((call) => call.name === "get_entity_edge").map((call) => call.args.group_id)).toEqual([
      "task-live",
      "task-live",
    ]);
    expect(await readFile(dispatchFile, "utf8")).toBe(before);

    online = true;
    const restored = await postDrift(app, opened.run.id, { groupId: "task-south" });
    const restoredBody = (await restored.json()) as {
      items: Array<{ factUuid: string; lookupFailure: string | null; textChanged: boolean; bucket: string; current: { fact: string } | null }>;
    };
    expect(restored.status).toBe(200);
    expect(restoredBody.items.find((item) => item.factUuid === place.uuid)).toMatchObject({
      lookupFailure: null,
      textChanged: true,
      bucket: "current",
      current: { fact: "恢复后改到中层。" },
    });
    expect(restoredBody.items.find((item) => item.factUuid === label.uuid)?.bucket).toBe("current");
    expect(await readFile(dispatchFile, "utf8")).toBe(before);

    const emptyResponse = await postDrift(app, empty.run.id, { groupId: "task-live" });
    const emptyBody = (await emptyResponse.json()) as { emptyReason: string; items: unknown[]; groupId: string };
    expect(emptyResponse.status).toBe(200);
    expect(emptyBody.groupId).toBe("task-live");
    expect(emptyBody.items).toEqual([]);
    expect(emptyBody.emptyReason).toBe(HANDOFF_CITATION_DRIFT_EMPTY);

    const missing = await postDrift(app, "missing-run");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "没有这条派单" });
    expect(await readFile(dispatchFile, "utf8")).toBe(before);
  });
});
