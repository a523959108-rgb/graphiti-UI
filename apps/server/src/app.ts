import { Hono } from "hono";
import {
  buildAddMemoryArgs,
  buildEpisodeQuery,
  buildFactQuery,
  buildNodeQuery,
  McpCallError,
  normalizeEpisodeUuids,
  normalizeGroupId,
  parseGraphFocus,
  redact,
  temporalPhase,
  SettingsError,
  stripSensitive,
  ToolDeniedError,
  assertAllowedTool,
  type ListenerInfo,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryNode,
} from "@graphiti-ui/domain";
import type { SampleMemory } from "@graphiti-ui/domain";
import { collectStatus } from "./collectStatus.js";
import { loadSubgraph, traceEpisodes } from "./graphRequest.js";
import type { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import type { ProcessControl } from "./processControl.js";
import { mountStatic } from "./static.js";
import type { SettingsStore } from "./settingsStore.js";

export interface AppDeps {
  settings: SettingsStore;
  logs: LogBuffer;
  mcp: McpClient;
  probe: (port: number) => Promise<ListenerInfo>;
  fetchHealth: (url: string) => Promise<{ ok: boolean; detail: string }>;
  processes: ProcessControl;
  sample: SampleMemory;
  now: () => Date;
  readLogFile: (filePath: string) => Promise<string>;
  staticRoot?: string | null;
}

function failureStatus(error: unknown): 400 | 403 | 502 | 500 {
  if (error instanceof ToolDeniedError) return 403;
  if (error instanceof SettingsError) return 400;
  if (error instanceof McpCallError) return 502;
  return 500;
}

async function readObject(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}

function textField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    const message = redact(error instanceof Error ? error.message : "请求失败");
    deps.logs.push("错误", false, message);
    return c.json({ error: message }, failureStatus(error));
  });

  app.get("/api/health", (c) => c.json({ ok: true, service: "graphiti-ui", bind: "loopback-only" }));

  app.get("/api/settings", (c) => c.json(deps.settings.current));

  app.put("/api/settings", async (c) => {
    const saved = await deps.settings.save(await c.req.json());
    deps.mcp.reset();
    deps.logs.push("设置", true, `模式 ${saved.mode}，分组 ${saved.groupId}`);
    return c.json(saved);
  });

  app.get("/api/status", async (c) => {
    const report = await collectStatus({
      settings: deps.settings.current,
      probe: deps.probe,
      fetchHealth: deps.fetchHealth,
      mcp: deps.mcp,
      ownedPid: () => deps.processes.ownedPid(),
      readLogFile: deps.readLogFile,
      now: deps.now,
    });
    return c.json(report);
  });

  app.post("/api/query/facts", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const query = textField(body, "query");
    const limit = Number(body.limit ?? 10);
    const args = buildFactQuery({ query, groupId, limit });
    const facts =
      deps.settings.current.mode === "sample"
        ? deps.sample.searchFacts(query, groupId, limit)
        : factsFrom(await deps.mcp.callTool("search_memory_facts", args));
    deps.logs.push("查询事实", true, `「${query}」${facts.length} 条`);
    return c.json({ mode: deps.settings.current.mode, facts: annotateFacts(facts, deps.now()) });
  });

  app.post("/api/query/nodes", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const query = textField(body, "query");
    const limit = Number(body.limit ?? 10);
    const args = buildNodeQuery({ query, groupId, limit });
    const nodes =
      deps.settings.current.mode === "sample"
        ? deps.sample.searchNodes(query, groupId, limit)
        : nodesFrom(await deps.mcp.callTool("search_nodes", args));
    deps.logs.push("查询节点", true, `「${query}」${nodes.length} 个`);
    return c.json({ mode: deps.settings.current.mode, nodes: stripSensitive(nodes) });
  });

  app.post("/api/query/episodes", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const limit = Number(body.limit ?? 10);
    const args = buildEpisodeQuery({ groupId, limit });
    const episodes =
      deps.settings.current.mode === "sample"
        ? deps.sample.episodesFor(groupId, limit)
        : episodesFrom(await deps.mcp.callTool("get_episodes", args));
    deps.logs.push("查询片段", true, `${episodes.length} 条`);
    return c.json({ mode: deps.settings.current.mode, episodes: stripSensitive(episodes) });
  });

  app.post("/api/graph", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const query = textField(body, "query");
    const centerNodeUuid = textField(body, "centerNodeUuid");
    const limit = Number(body.limit ?? 30);
    const loaded = await loadSubgraph({
      mode: deps.settings.current.mode,
      query,
      groupId,
      centerNodeUuid,
      limit,
      focus: parseGraphFocus(body.focus),
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      now: deps.now(),
    });
    deps.logs.push("图谱", true, query.trim() ? `「${query.trim()}」${loaded.subgraph.nodes.length} 个节点` : "最近片段");
    return c.json({ mode: deps.settings.current.mode, ...loaded });
  });

  app.post("/api/episodes/trace", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const uuids = normalizeEpisodeUuids(body.uuids);
    if (uuids.length === 0) throw new SettingsError("至少提供一个片段 UUID");
    const traced = await traceEpisodes({
      mode: deps.settings.current.mode,
      groupId,
      uuids,
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      now: deps.now(),
    });
    deps.logs.push("溯源", true, `${uuids.length} 个片段，读到 ${traced.episodes.length} 条`);
    const safe = stripSensitive(traced);
    const payload =
      safe && typeof safe === "object" && !Array.isArray(safe) ? (safe as Record<string, unknown>) : {};
    return c.json({ mode: deps.settings.current.mode, ...payload });
  });

  app.post("/api/memory", async (c) => {
    const body = await readObject(c);
    const input = {
      name: textField(body, "name"),
      body: textField(body, "body"),
      groupId: textField(body, "groupId") || deps.settings.current.groupId,
      source: textField(body, "source") || "text",
      sourceDescription: textField(body, "sourceDescription"),
      referenceTime: textField(body, "referenceTime"),
    };
    const args = buildAddMemoryArgs(input);
    if (deps.settings.current.mode === "sample") {
      deps.sample.add({ ...input, now: deps.now() });
      const message = "已写入样例内存，没有发送到 Graphiti。";
      deps.logs.push("写入", true, `${args.name}（样例，${String(args.episode_body).length} 字）`);
      return c.json({ mode: "sample", queued: false, message });
    }
    await deps.mcp.callTool("add_memory", args);
    const message = `已入队，分组 ${String(args.group_id)}。抽取在后台进行，现在还搜不到。`;
    deps.logs.push("写入", true, `${args.name}（${String(args.episode_body).length} 字）已入队`);
    return c.json({ mode: "live", queued: true, message });
  });

  app.get("/api/logs", async (c) => {
    const filePath = deps.settings.current.logFilePath;
    let text = "";
    let error: string | null = null;
    if (filePath) {
      try {
        text = redact(await deps.readLogFile(filePath));
      } catch (caught) {
        error = redact(caught instanceof Error ? caught.message : "读日志失败");
      }
    }
    return c.json({ entries: deps.logs.list(), file: { path: redact(filePath), text, error } });
  });

  app.post("/api/service/start", async (c) => {
    try {
      const { startCommand, mcpUrl } = deps.settings.current;
      const listener = await deps.probe(mcpPortOf(mcpUrl));
      const pid = deps.processes.start(startCommand, listener.listening);
      deps.logs.push("启动", true, `pid ${pid}`);
      return c.json({ ok: true, pid });
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : "启动失败");
      deps.logs.push("启动", false, message);
      return c.json({ error: message }, 409);
    }
  });

  app.post("/api/service/stop", (c) => {
    try {
      deps.processes.stop();
      deps.logs.push("停止", true, "已向本控制台启动的进程发送 SIGTERM");
      return c.json({ ok: true });
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : "停止失败");
      deps.logs.push("停止", false, message);
      return c.json({ error: message }, 409);
    }
  });

  app.post("/api/tools/call", async (c) => {
    const body = await readObject(c);
    const name = textField(body, "name");
    assertAllowedTool(name);
    if (deps.settings.current.mode === "sample") {
      return c.json({ error: "样例模式不会把工具调用发到 MCP" }, 409);
    }
    const args =
      body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
        ? (body.arguments as Record<string, unknown>)
        : {};
    const result = await deps.mcp.callTool(name, args);
    deps.logs.push("工具", true, name);
    return c.json({ result: stripSensitive(result) });
  });

  if (deps.staticRoot) mountStatic(app, deps.staticRoot);

  return app;
}

function mcpPortOf(mcpUrl: string): number {
  const url = new URL(mcpUrl);
  return url.port ? Number(url.port) : 80;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function factsFrom(value: unknown): MemoryFact[] {
  const facts = asRecord(value).facts;
  return Array.isArray(facts) ? (facts as MemoryFact[]) : [];
}

function annotateFacts(facts: MemoryFact[], now: Date): Array<MemoryFact & { temporal: string }> {
  const safe = stripSensitive(facts);
  const list = Array.isArray(safe) ? (safe as MemoryFact[]) : [];
  return list.map((fact) => ({
    ...fact,
    temporal: temporalPhase(fact.valid_at, fact.invalid_at, now),
  }));
}

function nodesFrom(value: unknown): MemoryNode[] {
  const nodes = asRecord(value).nodes;
  return Array.isArray(nodes) ? (nodes as MemoryNode[]) : [];
}

function episodesFrom(value: unknown): MemoryEpisode[] {
  const episodes = asRecord(value).episodes;
  return Array.isArray(episodes) ? (episodes as MemoryEpisode[]) : [];
}
