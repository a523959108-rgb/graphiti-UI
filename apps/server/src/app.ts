import { Hono } from "hono";
import {
  applyCitationUpdates,
  buildActivityFeed,
  buildEpisodeQuery,
  buildNodeQuery,
  createActivitySample,
  McpCallError,
  normalizeEpisodeUuids,
  normalizeGroupId,
  parseCitationSnapshots,
  parseCitationUpdate,
  parseGraphFocus,
  redact,
  temporalPhase,
  SettingsError,
  SourceAliasRevisionError,
  stripSensitive,
  textCarriesSubmission,
  ToolDeniedError,
  assertAllowedTool,
  type IntegrationProbe,
  type ListenerInfo,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryNode,
  type TaskDraftSnapshot,
} from "@graphiti-ui/domain";
import type { SampleMemory } from "@graphiti-ui/domain";
import { loadActivity, loadActivityTrace } from "./activityRequest.js";
import { loadCitationReport } from "./citationRequest.js";
import type { CodyncCaller, CodyncImportCaller } from "./codyncClient.js";
import { attachCodyncMarks } from "./codyncProvenance.js";
import { mountCodyncRoutes } from "./codyncRoutes.js";
import type { CodyncStore } from "./codyncStore.js";
import { collectStatus } from "./collectStatus.js";
import { loadSubgraph, traceEpisodes } from "./graphRequest.js";
import { queryFacts } from "./factQuery.js";
import { mountDecisionLogRoutes } from "./decisionLogRoutes.js";
import { mountHandoffRoutes } from "./handoffRoutes.js";
import { HandoffStore } from "./handoffStore.js";
import { mountReceiptRoutes, submitMemory } from "./memoryReceipt.js";
import type { LogBuffer } from "./logBuffer.js";
import { ReceiptStore } from "./receiptStore.js";
import { mountMemoryReviewRoutes } from "./memoryReviewRoutes.js";
import { MemoryReviewStore } from "./memoryReviewStore.js";
import { mountCandidatesRoutes } from "./candidatesRoutes.js";
import { CandidatesStore } from "./candidatesStore.js";
import { mountDispatchRoutes } from "./dispatchRoutes.js";
import type { DispatchStore } from "./dispatchStore.js";
import { mountContextPackRoutes } from "./contextPackRoutes.js";
import { mountProjectInboxRoutes } from "./projectInboxRoutes.js";
import { mountProjectMemoryRoutes, type ProjectMemoryRouteDeps } from "./projectMemoryRoutes.js";
import { mountTaskPrepRoutes } from "./taskPrepRoutes.js";
import { TaskPrepStore } from "./taskPrepStore.js";
import { RetrievalBaselineStore } from "./retrievalBaselineStore.js";
import { mountRetrievalRoutes } from "./retrievalRoutes.js";
import { RetrievalStore } from "./retrievalStore.js";
import { mountSourceAliasRoutes } from "./sourceAliasRoutes.js";
import { SourceAliasStore } from "./sourceAliasStore.js";
import { mountAcceptanceRoutes } from "./acceptanceRoutes.js";
import { mountIntegrationRoutes } from "./integrationRoutes.js";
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
  receipts?: ReceiptStore;
  handoffs?: HandoffStore;
  retrievalTests?: RetrievalStore;
  retrievalBaselines?: RetrievalBaselineStore;
  sourceAliases?: SourceAliasStore;
  memoryReviews?: MemoryReviewStore;
  /** 两者都传入时才挂上 Codync 路由。验收测试会自己再 mount 一次。导入假客户端不必实现派单。 */
  codync?: CodyncImportCaller;
  codyncImports?: CodyncStore;
  taskPrep?: TaskPrepStore;
  dispatch?: DispatchStore;
  candidates?: CandidatesStore;
  /** 和导入页同一个 CodyncCaller。样例或实时由调用方按当前模式选择。 */
  codyncFor?: (mode: "sample" | "live") => CodyncCaller;
  readTaskDrafts?: () => Promise<{ drafts: TaskDraftSnapshot[] | null; gap: string | null }>;
  /** 未传入时，本机诊断返回「尚未接线」。样例诊断不使用它。 */
  integrationProbe?: IntegrationProbe | null;
  /** 测试注入。生产环境不传，项目记忆连接器自己解析入口。 */
  projectMemoryProbe?: Pick<ProjectMemoryRouteDeps, "resolveEntry" | "callTool">;
  /** 测试注入。未传时，可见记忆用当前模式的 Codync worker_capabilities。 */
  readWorkerCapabilities?: () => Promise<unknown>;
  now: () => Date;
  readLogFile: (filePath: string) => Promise<string>;
  staticRoot?: string | null;
}

function failureStatus(error: unknown): 400 | 403 | 409 | 502 | 500 {
  if (error instanceof ToolDeniedError) return 403;
  if (error instanceof SourceAliasRevisionError) return 409;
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
  const receipts = deps.receipts ?? new ReceiptStore(null, deps.now);
  const handoffs = deps.handoffs ?? new HandoffStore(null, deps.now);
  const retrievalTests = deps.retrievalTests ?? new RetrievalStore(null, deps.now);
  const retrievalBaselines = deps.retrievalBaselines ?? new RetrievalBaselineStore(null);
  const sourceAliases = deps.sourceAliases ?? new SourceAliasStore(null);
  const memoryReviews = deps.memoryReviews ?? new MemoryReviewStore(null, deps.now);
  const taskPrep = deps.taskPrep ?? new TaskPrepStore(null, deps.now);
  const candidates = deps.candidates ?? new CandidatesStore(null, deps.now);
  const memoryDeps = { ...deps, receipts };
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
    const facts = await queryFacts({
      mode: deps.settings.current.mode,
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      query,
      groupId,
      limit,
    });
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

  app.post("/api/activity", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const sourceId = textField(body, "sourceId");
    const limit = Number(body.limit ?? 30);
    const aliases = sourceAliases.book.list();
    const feed = await loadActivity({
      mode: deps.settings.current.mode,
      groupId,
      sourceId,
      limit,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      aliases,
    });
    const imports = deps.codyncImports?.list() ?? [];
    let items = feed.items;
    let sources = feed.sources;
    let windowNote = feed.windowNote;
    if (imports.length > 0 && deps.settings.current.mode === "sample") {
      const written = deps.sample.episodesFor(groupId, 30).filter((episode) =>
        imports.some(
          (record) => record.groupId === groupId && textCarriesSubmission(episode.source_description, record.submissionId),
        ),
      );
      if (written.length > 0) {
        const merged = buildActivityFeed({
          episodes: [...createActivitySample().episodes, ...written],
          groupId,
          sourceId,
          limit,
          aliases,
        });
        items = merged.items;
        sources = merged.sources;
        windowNote = `${feed.windowNote} 另含这次导入到样例内存、并能对上提交标识的片段。`;
      }
    }
    if (imports.length > 0) items = attachCodyncMarks(items, imports);
    deps.logs.push("活动流", true, `${groupId} ${items.length} 条`);
    return c.json(stripSensitive({ mode: deps.settings.current.mode, ...feed, items, sources, windowNote }));
  });

  app.post("/api/activity/trace", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const trace = await loadActivityTrace({
      mode: deps.settings.current.mode,
      groupId,
      episodeUuid: textField(body, "episodeUuid"),
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      now: deps.now(),
      aliases: sourceAliases.book.list(),
    });
    deps.logs.push("活动流溯源", true, trace.episodeUuid);
    return c.json(stripSensitive({ mode: deps.settings.current.mode, ...trace }));
  });

  app.post("/api/memory", async (c) => {
    const result = await submitMemory(memoryDeps, await readObject(c));
    return c.json(result.payload, result.status);
  });

  mountReceiptRoutes(app, memoryDeps);
  mountHandoffRoutes(app, { ...memoryDeps, handoffs, dispatch: deps.dispatch });
  mountDecisionLogRoutes(app, { handoffs, receipts, dispatch: deps.dispatch });
  mountSourceAliasRoutes(app, {
    settings: deps.settings,
    logs: deps.logs,
    sourceAliases,
    sample: deps.sample,
    callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
  });
  mountRetrievalRoutes(app, {
    settings: deps.settings,
    logs: deps.logs,
    sample: deps.sample,
    retrievalTests,
    baselines: retrievalBaselines,
    callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
  });
  mountMemoryReviewRoutes(app, { logs: deps.logs, memoryReviews });
  if (deps.codync && deps.codyncImports) {
    mountCodyncRoutes(app, {
      settings: deps.settings,
      logs: deps.logs,
      mcp: deps.mcp,
      sample: deps.sample,
      now: deps.now,
      receipts,
      codync: deps.codync,
      codyncImports: deps.codyncImports,
    });
  }

  app.post("/api/task-citations/check", async (c) => {
    const body = await readObject(c);
    const citations = parseCitationSnapshots(body.citations);
    const report = await loadCitationReport({
      mode: deps.settings.current.mode,
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      snapshots: citations,
      now: deps.now(),
    });
    deps.logs.push("引用检查", true, `${report.items.length} 条，无法核实 ${report.summary.unverifiable} 条`);
    return c.json(stripSensitive({ mode: deps.settings.current.mode, ...report }));
  });

  app.post("/api/task-citations/apply", async (c) => {
    const body = await readObject(c);
    const citations = parseCitationSnapshots(body.citations);
    const update = parseCitationUpdate(body.update);
    const report = await loadCitationReport({
      mode: deps.settings.current.mode,
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      snapshots: citations,
      now: deps.now(),
    });
    const applied = applyCitationUpdates(citations, report, update);
    deps.logs.push("引用检查", true, `更新 ${applied.updated.length} 条，保留 ${applied.kept.length} 条`);
    return c.json(stripSensitive({ mode: deps.settings.current.mode, report, ...applied }));
  });

  mountTaskPrepRoutes(app, { logs: deps.logs, taskPrep });
  mountProjectMemoryRoutes(app, {
    logs: deps.logs,
    settings: deps.settings,
    taskPrep,
    now: deps.now,
    resolveEntry: deps.projectMemoryProbe?.resolveEntry,
    callTool: deps.projectMemoryProbe?.callTool,
    readCapabilities:
      deps.readWorkerCapabilities ??
      (deps.codyncFor ? () => deps.codyncFor!(deps.settings.current.mode).capabilities() : undefined),
  });
  mountContextPackRoutes(app, {
    logs: deps.logs,
    taskPrep,
    settings: deps.settings,
    sample: deps.sample,
    callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
    now: deps.now,
  });
  if (deps.dispatch && deps.codyncFor && deps.readTaskDrafts) {
    mountDispatchRoutes(app, {
      ...memoryDeps,
      dispatch: deps.dispatch,
      codyncFor: deps.codyncFor,
      readTaskDrafts: deps.readTaskDrafts,
      retrievalTests,
    });
  }
  if (deps.dispatch) {
    mountProjectInboxRoutes(app, {
      dispatch: deps.dispatch,
      candidates,
      readDrafts: () => taskPrep.book.listDrafts(),
      readReceipts: () => receipts.book.list(),
    });
  }
  mountCandidatesRoutes(app, { logs: deps.logs, candidates, dispatch: deps.dispatch });
  mountIntegrationRoutes(app, {
    logs: deps.logs,
    probe: deps.integrationProbe ?? null,
    now: deps.now,
  });
  mountAcceptanceRoutes(app, { logs: deps.logs, now: deps.now });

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
