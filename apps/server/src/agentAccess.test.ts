import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { agentClients, jsonAgentFiles, supportsAcp, DEFAULT_SETTINGS, SampleMemory } from "@graphiti-ui/domain";
import { AgentAccess } from "./agentAccess.js";
import { clientCatalog, clientConfig } from "./agentInstall.js";
import { mountAgentRoutes } from "./agentRoutes.js";
import { McpClient } from "./mcpClient.js";
import { LogBuffer } from "./logBuffer.js";
import { ReceiptStore } from "./receiptStore.js";

describe("Agent access", () => {
  let dir: string, store: AgentAccess, app: Hono;
  const args: Record<string,unknown>[] = [];
  const settings = { current: { ...DEFAULT_SETTINGS } };
  const endpoint = DEFAULT_SETTINGS.mcpUrl;
  async function load() {
    store = new AgentAccess(dir); await store.load();
    app = new Hono();
    mountAgentRoutes(app, store, { settings, now: () => new Date(), receipts: new ReceiptStore(null),
      logs: new LogBuffer(), sample: new SampleMemory() }, url => new McpClient({ post: async (_u, raw) => {
      expect(url).toBe(endpoint);
      const req = raw as { method: string; params?: { name: string; arguments: Record<string,unknown> } };
      let result: unknown = {};
      if (req.method === "tools/call") {
        args.push(req.params!.arguments);
        result = { structuredContent: { episodes: [{ uuid: "a", group_id: "scope" }, { uuid: "b", group_id: "elsewhere" }], message: "ok" } };
      }
      return { status: 200, contentType: "application/json", sessionId: null, body: JSON.stringify({ result }) };
    } }, () => url));
  }
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "graphiti-agents-")); settings.current = { ...DEFAULT_SETTINGS }; args.length=0; await load(); });
  afterEach(async () => { await rm(dir, { recursive:true, force:true }); });
  async function grant(access: "read"|"write") {
    const g = await store.create({ name: "test", client:"codex", group:"scope", access }, endpoint);
    const token = JSON.parse(await readFile(store.ticket(g.id), "utf8")).token;
    return {g, token};
  }
  function request(route: string, body: unknown, token?: string) {
    return app.request("http://127.0.0.1:4177" + route, { method:"POST", headers: { "content-type":"application/json",
      ...(token ? { authorization:"Bearer " + token } : {}) }, body:JSON.stringify(body) });
  }
  type RpcReply = { error?: unknown; result: { tools: { name: string }[]; isError?: boolean; content: {text: string}[] } };
  const rpc = async (token: string, method: string, params: unknown) =>
    (await request("/api/agent-mcp", { jsonrpc:"2.0", id:1, method, params }, token)).json() as Promise<RpcReply>;
  const call = (token: string, name: string, params={}) => rpc(token,"tools/call",{name, arguments:params});
  it("defaults existing grants to personal view and preserves authorization when toggling roles and restarting", async () => {
    const { g, token } = await grant("read");
    const url = "http://127.0.0.1:4177/api/agents";
    const roster = async () => (await app.request(url)).json();
    await load();
    expect(await roster()).toMatchObject({ rolesEnabled: false, grants: [{ id: g.id, access: "read" }] });
    expect((await request("/api/agents/preferences", { rolesEnabled: "true" })).status).toBe(400);
    expect((await request("/api/agents/preferences", { rolesEnabled: true }, token)).status).toBe(403);
    for (const enabled of [true, false]) {
      expect((await request("/api/agents/preferences", { rolesEnabled: enabled })).status).toBe(200);
      await load();
      expect(await roster()).toMatchObject({ rolesEnabled: enabled, grants: [{ id: g.id, serverName: g.serverName, group: g.group }] });
      expect((await call(token, "get_episodes")).result.isError).toBeUndefined();
      expect((await call(token, "add_memory")).error).toBeTruthy();
    }
  });
  it("keeps personal connections unique per client and shared default group while allowing independent roles", async () => {
    const body = { client: "codex", name: "Codex", group: settings.current.groupId, endpoint, access: "read", personal: true };
    const statuses = await Promise.all([request("/api/agents", body), request("/api/agents", { ...body, access: "write" })]);
    expect(statuses.map(r => r.status).sort()).toEqual([201, 409]);
    expect((await request("/api/agents", { ...body, group: "obsolete" })).status).toBe(409);
    expect((await request("/api/agents", { ...body, client: "claude-code" })).status).toBe(201);
    expect((await request("/api/agents", { ...body, name: "Reviewer", personal: false })).status).toBe(201);
    expect(store.list()).toHaveLength(3);
    for (const g of store.list().filter(g => g.client === "codex")) await store.revoke(g.id);
    expect((await request("/api/agents", body)).status).toBe(201);
  });
  it("offers terminal presets and independent custom MCP agents with roles off", async () => {
    const catalog = await (await app.request("http://127.0.0.1:4177/api/agents/clients")).json() as { terminal: string; clients: Awaited<ReturnType<typeof clientCatalog>> };
    expect(catalog.terminal).toContain("--port 4177");
    for (const id of ["cursor", "copilot", "gemini", "opencode", "custom"]) expect(catalog.clients).toContainEqual(expect.objectContaining({ id }));
    for (const [client, name] of [["custom","Writer"], ["custom","Reviewer"], ["opencode","OpenCode"], ["copilot","Copilot"]]) {
      const response = await request("/api/agents", { client, name, group: settings.current.groupId, endpoint, access: "read", personal: true });
      expect(response.status).toBe(201);
      const g = await response.json() as { id: string; serverName: string };
      const config = await (await app.request("http://127.0.0.1:4177/api/agents/" + g.id + "/config")).json() as ReturnType<typeof clientConfig>;
      const json = JSON.parse(config.text);
      if (client === "opencode") {
        expect(json.mcp.servers[g.serverName]).toMatchObject({ type: "local", command: [config.config.command, ...config.config.args] });
      } else expect(json.mcpServers[g.serverName]).toMatchObject({ command: config.config.command, args: config.config.args });
    }
    expect((await request("/api/agents", { client: "custom", name: "Reviewer", group: settings.current.groupId, endpoint, access: "read", personal: true })).status).toBe(409);
    expect(store.rolesEnabled).toBe(false);
  });
  it("installs Cursor beside existing MCP servers and preserves its other settings", async () => {
    const home = vi.spyOn(os, "homedir").mockReturnValue(dir);
    try {
      const folder = path.join(dir, ".cursor");
      await mkdir(folder);
      const file = path.join(folder, "mcp.json");
      await writeFile(file, JSON.stringify({ mcpServers: { local: { command: "existing" } }, other: true }));
      const g = await store.create({ client: "cursor", name: "Cursor", group: "scope", access: "read" }, endpoint);
      expect((await request("/api/agents/" + g.id + "/install", {})).status).toBe(200);
      const config = JSON.parse(await readFile(file, "utf8"));
      expect(config).toMatchObject({ other: true, mcpServers: { local: { command: "existing" }, [g.serverName]: { args: expect.arrayContaining([store.ticket(g.id)]) } } });
    } finally { home.mockRestore(); }
  });
  it("tracks the authenticated MCP sessions independently of installation and tool activity", async () => {
    const a = await grant("read"), b = await grant("read");
    const send = (token: string, session: string, method: string) => app.request("http://127.0.0.1:4177/api/agent-mcp", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json", "x-graphiti-session": session },
      body: JSON.stringify({ jsonrpc: "2.0", ...(method.startsWith("notifications/") ? {} : { id: 1 }), method }),
    });
    const first = randomUUID(), second = randomUUID();
    const row = (id: string) => store.list().find(g => g.id === id)!;
    await send(a.token, first, "ping");
    expect(row(a.g.id).online).toBe(false);
    await send(a.token, first, "initialize");
    await send(a.token, second, "initialize");
    expect(row(a.g.id)).toMatchObject({ online: true, installedAt: null, verified: null, events: [] });
    expect(row(b.g.id).online).toBe(false);
    await send(a.token, first, "notifications/graphiti/closed");
    expect(row(a.g.id).online).toBe(true);
    await send(a.token, second, "notifications/graphiti/closed");
    expect(row(a.g.id)).toMatchObject({ online: false, lastHandshake: expect.any(String) });
    await load();
    expect(row(a.g.id).online).toBe(false);
    expect((await send(a.token, second, "ping")).headers.get("X-Graphiti-Reinitialize")).toBe("1");
    await send(a.token, second, "initialize");
    expect(row(a.g.id).online).toBe(true);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 46_000);
    try { expect(row(a.g.id).online).toBe(false); } finally { now.mockRestore(); }
    await store.revoke(a.g.id);
    expect((await send(a.token, first, "initialize")).status).toBe(401);
  });
  it("installs a selected native preset without touching any other client's configuration", async () => {
    const home = vi.spyOn(os, "homedir").mockReturnValue(dir);
    try {
      const g = await store.create({ client: "factory-droid", name: "Droid", group: "scope", access: "read" }, endpoint);
      await mkdir(path.join(dir, ".factory"));
      const file = path.join(dir, jsonAgentFiles["factory-droid"]!);
      await writeFile(file, JSON.stringify({ mcpServers: { keep: { command: "keep" } }, preference: 1 }));
      expect((await request("/api/agents/" + g.id + "/install", {})).status).toBe(200);
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ preference: 1,
        mcpServers: { keep: { command: "keep" }, [g.serverName]: { type: "stdio", args: expect.arrayContaining([store.ticket(g.id)]) } } });
      await expect(stat(path.join(dir, jsonAgentFiles["qwen-code"]!))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { home.mockRestore(); }
  });
  it("launches a scoped ACP peer, preserves other MCPs, handles reloads and revokes one bot", async () => {
    const home = vi.spyOn(os, "homedir").mockReturnValue(dir);
    try {
      const make = (name: string) => store.create({ name, client: "goose", via: "acp", group: "scope", access: "read", personal: true }, endpoint);
      const a = await make("Research"), b = await make("Review");
      await expect(make("Research")).rejects.toThrow();
      await expect(store.create({ name:"bad", client:"claude-desktop", via:"acp", access:"read", group:"scope" }, endpoint)).rejects.toThrow();
      for (const g of [a,b]) expect((await request("/api/agents/" + g.id + "/install", {})).status).toBe(200);
      const launcher = clientConfig(store.get(a.id)!, store.ticket(a.id)).text;
      expect(launcher).toBe(path.join(dir, ".local/bin/graphiti-agent-" + a.id));
      const bin = path.join(dir, "goose");
      await writeFile(bin, "#!/bin/sh\nexec cat\n", {mode: 0o700});
      const requests = ["initialize", "session/new", "session/load"].map((method, id) => ({
        jsonrpc: "2.0", id, method, params: { mcpServers: [{ name: "keep" }] },
      }));
      const child = execFile(launcher, [], {env: {...process.env, PATH: dir + path.delimiter + process.env.PATH}});
      const output = new Promise<string>((resolve,reject) => {
        let text = "";
        child.stdout!.on("data", data => { text += data; });
        child.once("error", reject);
        child.once("close", code => code === 0 ? resolve(text) : reject(Error("ACP launcher failed " + code)));
      });
      child.stdin!.end(requests.map(v => JSON.stringify(v)).join("\n") + "\n");
      const messages = (await output).trim().split("\n").map(line => JSON.parse(line));
      expect(messages[0]).toEqual(requests[0]);
      for (const m of messages.slice(1)) {
        expect(m.params.mcpServers).toEqual([{name:"keep"}, {name:a.serverName, command:process.execPath,
          args:[expect.stringContaining("agent-bridge.cjs"),store.ticket(a.id)], env:[]}]);
        expect(JSON.stringify(m)).not.toContain(b.id);
      }
      expect((await request("/api/agents/" + a.id + "/revoke", {})).status).toBe(200);
      await expect(stat(launcher)).rejects.toMatchObject({code:"ENOENT"});
      expect(await stat(clientConfig(store.get(b.id)!, store.ticket(b.id)).text)).toBeTruthy();
      for (const client of Object.keys(agentClients) as (keyof typeof agentClients)[]) if (supportsAcp(client)) {
        expect(clientConfig({...store.get(b.id)!,client,via:"acp",installedAt:null}, store.ticket(b.id)).text).toContain("acp-memory.cjs");
      }
    } finally { home.mockRestore(); }
  });
  it("binds identities to a library and group, filters returned records and independently revokes", async () => {
    const a = await grant("write"), b = await grant("read");
    expect((await rpc(b.token,"tools/list",{})).result.tools.map((t: {name:string})=>t.name)).not.toContain("add_memory");
    expect(store.get(b.g.id)?.verified).toBeNull();
    expect((await request("/api/settings", {}, b.token)).status).toBe(403);
    expect((await call(b.token,"add_memory")).error).toBeTruthy();
    expect((await call(b.token,"get_episodes",{group_ids:["elsewhere"]})).result.isError).toBe(true);
    expect(args).toHaveLength(0);
    const read = await call(b.token,"get_episodes");
    expect(JSON.parse(read.result.content[0].text).episodes).toEqual([{uuid:"a",group_id:"scope"}]);
    expect(args.at(-1)?.group_ids).toBe("scope");
    expect(store.get(b.g.id)?.verified).toBeTruthy();
    await store.revoke(a.g.id);
    expect((await request("/api/agent-mcp",{},a.token)).status).toBe(401);
    await load();
    expect((await call(b.token,"get_episodes")).result.isError).toBeUndefined();
    settings.current.mcpUrl = "http://127.0.0.1:8775/mcp";
    expect((await call(b.token,"get_episodes")).result.isError).toBe(true);
    expect(args).toHaveLength(2);
  });
  it("deduplicates concurrent and restarted submissions, preserves attribution and never exports the ticket secret", async () => {
    const {g,token} = await grant("write");
    const input = {name:"test",episode_body:"a test memory",request_id:"item-1"};
    await Promise.all([call(token,"add_memory",input),call(token,"add_memory",input)]);
    expect(args).toHaveLength(1);
    expect(args[0].source_description).toContain(g.id);
    expect(args[0].group_id).toBe("scope");
    await load();
    expect(JSON.parse((await call(token,"add_memory",input)).result.content[0].text).replay).toBe(true);
    expect((await call(token,"add_memory",{...input,episode_body:"changed"})).result.isError).toBe(true);
    expect(args).toHaveLength(1);
    const config = await app.request("http://127.0.0.1:4177/api/agents/"+g.id+"/config");
    expect((await config.text())).not.toContain(token);
    expect(await readFile(path.join(dir,"grants.json"),"utf8")).not.toContain(token);
    expect((await stat(store.ticket(g.id))).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(store.list())).not.toContain("a test memory");
  });
  it("gives distinct compatible service names to roles sharing a client and exposes their display names at handshake", async () => {
    for (const [name, prefix] of [["资料研究员", "codex_scope"], ["Review Helper", "review_helper"]]) {
      const member = await store.create({ name, client: "codex", group: "scope", access: "read" }, endpoint);
      const config = clientConfig(store.get(member.id)!, store.ticket(member.id));
      expect(config.name).toBe(member.serverName);
      expect(config.name).toMatch(new RegExp("^graphiti_" + prefix + "_[a-f0-9]{12}$"));
      const ticket = JSON.parse(await readFile(store.ticket(member.id), "utf8"));
      const reply = await rpc(ticket.token, "initialize", {});
      expect(reply.result).toMatchObject({serverInfo: {name: config.name, title: name}});
    }
  });
  it("loads older members and distinguishes an installation from a verified call", async () => {
    const {g} = await grant("read");
    const file = path.join(dir, "grants.json");
    const old = JSON.parse(await readFile(file, "utf8"));
    delete old[g.id].installedAt;
    delete old[g.id].serverName;
    await writeFile(file, JSON.stringify(old));
    await load();
    const name = clientConfig(store.get(g.id)!, store.ticket(g.id)).name;
    expect(name).toBe("graphiti_" + g.id.replaceAll("-", "").slice(0, 16));
    expect(store.list()[0]).toMatchObject({ installedAt: null, verified: null, serverName: name });
    await store.markInstalled(g.id);
    await load();
    expect(store.list()[0]).toMatchObject({ installedAt: expect.any(String), verified: null, serverName: name });
    await store.revoke(g.id);
    await expect(store.markInstalled(g.id)).rejects.toThrow();
  });
  it.skipIf(process.platform !== "darwin")("merges independent Claude Desktop registrations without replacing another server or user settings", async () => {
    const mockHome = vi.spyOn(os, "homedir").mockReturnValue(dir);
    try {
      const folder = path.join(dir, "Library/Application Support/Claude");
      await mkdir(folder, { recursive: true });
      const file = path.join(folder, "claude_desktop_config.json");
      const original = { preferences: { theme: "dark" }, mcpServers: { existing: { command: "other" } } };
      await writeFile(file, JSON.stringify(original));
      const inputs = await Promise.all(["alpha", "beta"].map(name =>
        store.create({ name, client: "claude-desktop", group: "scope", access: "read" }, endpoint)));
      const responses = await Promise.all(inputs.map(({ id }) => request("/api/agents/" + id + "/install", {})));
      expect(responses.map(r => r.status)).toEqual([200, 200]);
      expect(store.list().every(g => g.installedAt && !g.verified)).toBe(true);
      const merged = JSON.parse(await readFile(file, "utf8"));
      expect(merged.preferences).toEqual(original.preferences);
      expect(merged.mcpServers.existing).toEqual(original.mcpServers.existing);
      expect(Object.keys(merged.mcpServers)).toHaveLength(3);
      for (const { id } of inputs) {
        const serialized = JSON.stringify(merged);
        expect(serialized).toContain(store.ticket(id));
        expect(serialized).not.toContain(JSON.parse(await readFile(store.ticket(id), "utf8")).token);
      }
    } finally { mockHome.mockRestore(); }
  });
  it("rejects stale selections, demo mode and foreign workbench origins", async () => {
    const body = { name:"test", client:"codex", group:"scope", access:"read", endpoint };
    expect((await request("/api/agents",{...body,endpoint:"old"})).status).toBe(409);
    settings.current.mode="sample"; expect((await request("/api/agents",body)).status).toBe(409);
    expect((await app.request("http://127.0.0.1:4177/api/agents",{headers:{origin:"https://example.test"}})).status).toBe(403);
    expect(store.list()).toEqual([]);
  });
});
