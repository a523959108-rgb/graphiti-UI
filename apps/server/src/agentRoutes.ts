import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { buildAddMemoryArgs, buildEpisodeQuery, buildFactQuery, normalizeMcpUrl, SettingsError } from "@graphiti-ui/domain";
import { AgentAccess, PersonalConnectionExists, agentServerName, digest, type AgentGrant } from "./agentAccess.js";
import { clientCatalog, clientConfig, installClient, removeLauncher, terminalCommand } from "./agentInstall.js";
import { submitMemory, type MemoryReceiptDeps } from "./memoryReceipt.js";
import { fetchTransport, McpClient } from "./mcpClient.js";

const string = { type: "string" };
const limit = { type: "integer", minimum: 1, maximum: 30 };
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}
const reads = [
  tool("search_memory_facts", "搜索获准分组的事实。结果中的 episodes 为原文片段标识。", { query: string, limit }, ["query"]),
  tool("get_episodes", "读取获准分组的最近记忆原文和来源，可按 episode_uuid 在最近 30 条中核对。", { limit, episode_uuid: string }, []),
];
const write = tool("add_memory", "向获准分组写入记忆。每条新记忆提供唯一 request_id，重试时沿用。入队后后台抽取。",
  { name: string, episode_body: string, request_id: string }, ["name", "episode_body", "request_id"]);
function object(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new SettingsError("需要 JSON 对象");
  return v as Record<string, unknown>;
}
function scopedRows(payload: unknown, key: string, group: string): Record<string, unknown>[] {
  const rows = object(payload)[key];
  if (!Array.isArray(rows)) throw Error("记忆服务返回格式异常");
  return rows.filter(row => row && typeof row === "object" && row.group_id === group);
}

export function mountAgentRoutes(app: Hono, store: AgentAccess, deps: Omit<MemoryReceiptDeps, "mcp">,
  upstream = (endpoint: string) => new McpClient(fetchTransport(fetch), () => endpoint)) {
  let cached: { endpoint: string; client: McpClient } | undefined;
  app.use("/api/*", async (c, next) => {
    if (c.req.path !== "/api/agent-mcp" && /^Bearer ga_/i.test(c.req.header("authorization") ?? "")) return c.json({ error: "此授权仅用于 Agent MCP" }, 403);
    await next();
  });
  app.use("/api/agent*", async (c, next) => {
    const url = new URL(c.req.url);
    const origin = c.req.header("origin");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || (origin && origin !== url.origin)) return c.json({ error: "需要本机同源访问" }, 403);
    c.header("Cache-Control", "no-store");
    if (c.req.path !== "/api/agent-mcp" && c.req.header("authorization")) return c.json({ error: "需要工作台管理此授权" }, 403);
    if (c.req.method === "POST" && !c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "需要 JSON 请求" }, 415);
    await next();
  });
  app.use("/api/agent*", bodyLimit({ maxSize: 512 * 1024 }));
  app.get("/api/agents/clients", async c => c.json({ clients: await clientCatalog(),
    terminal: terminalCommand(new URL(c.req.url).port || "80") }));
  app.get("/api/agents", c => c.json({ grants: store.list().map(g => ({
    ...g, paused: deps.settings.current.mode !== "live" || g.endpoint !== deps.settings.current.mcpUrl,
  })), rolesEnabled: store.rolesEnabled }));
  app.post("/api/agents/preferences", async c => {
    const { rolesEnabled } = object(await c.req.json());
    if (typeof rolesEnabled !== "boolean") return c.json({ error: "请选择是否启用多角色管理" }, 400);
    await store.setRolesEnabled(rolesEnabled);
    return c.json({ rolesEnabled });
  });
  app.post("/api/agents", async c => {
    const input = object(await c.req.json());
    const current = deps.settings.current;
    if (current.mode !== "live" || input.endpoint !== current.mcpUrl) return c.json({ error: "当前库已切换，请重新选择实时记忆库" }, 409);
    if (input.personal === true && input.group !== current.groupId) return c.json({ error: "默认分组已变更，请刷新后重试" }, 409);
    try { return c.json(await store.create(input, current.mcpUrl), 201); }
    catch (error) {
      if (error instanceof PersonalConnectionExists) return c.json({ error: error.message }, 409);
      throw error;
    }
  });
  app.post("/api/agents/:id/revoke", async c => {
    const id = c.req.param("id");
    await store.revoke(id);
    await removeLauncher(store.get(id)!, store.ticket(id));
    return c.json({ ok: true });
  });
  app.get("/api/agents/:id/config", c => {
    const g = store.get(c.req.param("id"));
    if (!g || g.revoked) return c.json({ error: "授权不可用" }, 404);
    return c.json(clientConfig(g, store.ticket(g.id)));
  });
  app.post("/api/agents/:id/install", async c => {
    const g = store.get(c.req.param("id"));
    if (!g || g.revoked) return c.json({ error: "授权不可用" }, 404);
    await installClient(g, store.ticket(g.id));
    try { await store.markInstalled(g.id); }
    catch (error) { await removeLauncher(g, store.ticket(g.id)); throw error; }
    return c.json({ ok: true });
  });
  app.post("/api/agent-mcp", async c => {
    const g = store.authorize(c.req.header("authorization") ?? "");
    if (!g) return c.json({ error: "授权无效或已撤销" }, 401);
    const rpc = object(await c.req.json());
    const id = rpc.id ?? null;
    const result = (value: unknown) => c.json({ jsonrpc: "2.0", id, result: value });
    const fail = (code: number, message: string) => c.json({ jsonrpc: "2.0", id, error: { code, message } });
    if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") return fail(-32600, "请求无效");
    const header = c.req.header("X-Graphiti-Session") ?? "";
    const session = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(header) ? header : undefined;
    if (rpc.id === undefined && rpc.method.startsWith("notifications/")) {
      if (session && rpc.method === "notifications/graphiti/closed") store.disconnect(g.id, session);
      return c.body(null, 202);
    }
    const tools = g.access === "write" ? [...reads, write] : reads;
    if (rpc.method === "initialize") {
      await store.handshake(g.id, session);
      return result({ protocolVersion: "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: agentServerName(g), title: g.name, version: "1.0.0" },
      instructions: "「" + g.name + "」可使用记忆分组 " + g.group + "，权限为" + (g.access === "read" ? "只读" : "读写") });
    }
    if (rpc.method === "ping") {
      if (session && !store.heartbeat(g.id, session)) c.header("X-Graphiti-Reinitialize", "1");
      return result({});
    }
    if (rpc.method === "tools/list") return result({ tools });
    if (rpc.method !== "tools/call") return fail(-32601, "方法不可用");
    const params = object(rpc.params);
    const spec = tools.find(t => t.name === params.name);
    if (!spec) {
      await store.record(g.id, params.name === write.name ? write.name : "其他工具", "denied", "未授权该操作");
      return fail(-32602, "未授权该操作");
    }
    try {
      const args = object(params.arguments ?? {});
      if (Object.keys(args).some(k => !Object.hasOwn(spec.inputSchema.properties, k))) throw new SettingsError("参数超出授权接口范围，分组由授权固定");
      for (const k of spec.inputSchema.required) if (typeof args[k] !== "string" || !(args[k] as string).trim()) throw new SettingsError("缺少必填参数 " + k);
      if (args.limit !== undefined && (!Number.isInteger(args.limit) || Number(args.limit) < 1 || Number(args.limit) > 30)) throw new SettingsError("limit 范围为 1 到 30");
      if (args.episode_uuid !== undefined && typeof args.episode_uuid !== "string") throw new SettingsError("片段标识无效");
      const settings = deps.settings.current;
      if (settings.mode !== "live" || normalizeMcpUrl(settings.mcpUrl) !== g.endpoint) throw new SettingsError("工作台已切换记忆库或工作模式，请检查授权目标");
      if (cached?.endpoint !== g.endpoint) cached = { endpoint: g.endpoint, client: upstream(g.endpoint) };
      const client = cached.client;
      const value = await invoke(g, spec.name, args, client);
      await store.record(g.id, spec.name, "ok", spec.name === write.name ? "记忆已入队" : "读取成功");
      return result({ content: [{ type: "text", text: JSON.stringify(value) }] });
    } catch (error) {
      const message = error instanceof SettingsError ? error.message : "记忆服务调用失败，请检查服务状态和索引";
      await store.record(g.id, spec.name, "failed", message);
      return result({ isError: true, content: [{ type: "text", text: message }] });
    }
  });
  async function invoke(g: AgentGrant, name: string, args: Record<string, unknown>, mcp: McpClient) {
    if (name === "search_memory_facts") {
      const payload = await mcp.callTool(name, buildFactQuery({ query: String(args.query), groupId: g.group, limit: Number(args.limit ?? 10) }));
      return { facts: scopedRows(payload, "facts", g.group) };
    }
    if (name === "get_episodes") {
      const payload = await mcp.callTool(name, buildEpisodeQuery({ groupId: g.group, limit: Number(args.limit ?? (args.episode_uuid ? 30 : 10)) }));
      const episodes = scopedRows(payload, "episodes", g.group);
      return { episodes: args.episode_uuid ? episodes.filter(e => e.uuid === args.episode_uuid) : episodes };
    }
    const key = String(args.request_id);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(key)) throw new SettingsError("request_id 仅支持 1 到 128 个字母、数字、点、下划线或连字符");
    const body = { name: String(args.name), body: String(args.episode_body), source: "text",
      sourceDescription: "Agent " + g.name + " (" + g.id + ")", groupId: g.group };
    buildAddMemoryArgs(body);
    const request = digest(key);
    const claim = await store.claim(g.id, request, digest(JSON.stringify(body)));
    if (!claim.fresh) {
      if (!claim.queued) throw new SettingsError("之前的提交尚待核对，请按提交标识检查回执：" + claim.submissionId);
      return { submission_id: claim.submissionId, group_id: g.group, queued: true, replay: true };
    }
    // An in-flight operation holds its verified live endpoint and cannot follow a settings change.
    const submitted = await submitMemory({ ...deps, mcp, settings: { current: { ...deps.settings.current, mode: "live", mcpUrl: g.endpoint } } }, body, claim.submissionId);
    if (submitted.status !== 200) throw new SettingsError("写入尚待核对，提交标识 " + claim.submissionId);
    await store.queued(g.id, request);
    return { submission_id: claim.submissionId, group_id: g.group, queued: true };
  }
}
