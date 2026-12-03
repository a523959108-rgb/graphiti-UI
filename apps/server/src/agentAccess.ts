import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { usesAcp, supportsAcp, isAgentClient, type AgentClient, normalizeGroupId, normalizeMcpUrl, SettingsError } from "@graphiti-ui/domain";

export type { AgentClient } from "@graphiti-ui/domain";
export type AgentEvent = { at: string; tool: string; result: "ok" | "denied" | "failed"; detail: string };
type WriteClaim = { fingerprint: string; submissionId: string; queued: boolean };
export interface AgentGrant {
  id: string; name: string; client: AgentClient; group: string; endpoint: string;
  access: "read" | "write"; digest: string; created: string; revoked: string | null;
  via?: "acp" | "native"; lastHandshake?: string; monitored?: boolean; serverName?: string; installedAt?: string | null; verified: string | null; events: AgentEvent[]; writes: Record<string, WriteClaim>;
}
type GrantBook = Record<string, AgentGrant>;
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");

export function agentServerName(grant: Pick<AgentGrant, "id" | "serverName">) {
  return grant.serverName ?? "graphiti_" + grant.id.replaceAll("-", "").slice(0, 16);
}

function newServerName(name: string, client: AgentClient, group: string, id: string) {
  const ascii = (value: string) => value.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const label = (ascii(name) || ascii(client + "_" + group)).slice(0, 15).replace(/_+$/, "");
  return "graphiti_" + label + "_" + id.replaceAll("-", "").slice(0, 12);
}

export function publicGrant({ digest: _digest, writes: _writes, ...visible }: AgentGrant) {
  return { ...visible, installedAt: visible.installedAt ?? null, serverName: agentServerName(visible) };
}

export class PersonalConnectionExists extends SettingsError {}

export class AgentAccess {
  private roles = false;
  get rolesEnabled() { return this.roles; }
  private book: GrantBook = {};
  private chain: Promise<unknown> = Promise.resolve();
  constructor(readonly dir: string) {}

  private async writeFile(name: string, content: string) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, randomUUID() + ".tmp");
    try {
      await writeFile(tmp, content, { mode: 0o600, flag: "wx" });
      await rename(tmp, path.join(this.dir, name));
    } finally { await rm(tmp, { force: true }); }
  }

  bind(gateway: string) { return this.writeFile("gateway", gateway); }

  setRolesEnabled(enabled: boolean) {
    const operation = this.chain.then(async () => {
      await this.writeFile("preferences.json", JSON.stringify({ rolesEnabled: enabled }));
      this.roles = enabled;
    });
    this.chain = operation.catch(() => {});
    return operation;
  }

  async load() {
    try {
      const prefs = JSON.parse(await readFile(path.join(this.dir, "preferences.json"), "utf8"));
      this.roles = prefs.rolesEnabled === true;
    } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    try { this.book = JSON.parse(await readFile(path.join(this.dir, "grants.json"), "utf8")); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
  }
  private sessions = new Map<string, Map<string, number>>();
  private activeSessions(id: string) {
    const sessions = this.sessions.get(id);
    if (sessions) {
      const cutoff = Date.now() - 45_000;
      for (const [key, at] of sessions) if (at <= cutoff) sessions.delete(key);
      if (!sessions.size) this.sessions.delete(id);
    }
    return sessions;
  }
  heartbeat(id: string, session: string, opened = false) {
    const sessions = this.activeSessions(id) ?? new Map<string, number>();
    if (!opened && !sessions.has(session)) return false;
    sessions.set(session, Date.now());
    this.sessions.set(id, sessions);
    return true;
  }
  async handshake(id: string, session?: string) {
    await this.change(book => {
      if (book[id].revoked) throw new SettingsError("授权已撤销");
      if (session) book[id].monitored = true;
      book[id].lastHandshake = new Date().toISOString();
    });
    if (session) this.heartbeat(id, session, true);
  }
  disconnect(id: string, session: string) {
    this.sessions.get(id)?.delete(session);
    this.activeSessions(id);
  }
  list() {
    return Object.values(this.book).reverse().map(g => ({
      ...publicGrant(g), online: !g.revoked && Boolean(this.activeSessions(g.id)?.size),
    }));
  }
  ticket(id: string) { return path.join(this.dir, id + ".json"); }
  get(id: string) { return Object.hasOwn(this.book, id) ? this.book[id] : undefined; }
  authorize(header: string) {
    const match = /^Bearer (ga_[a-f0-9]{64})$/.exec(header);
    if (!match) return;
    const hash = digest(match[1]);
    return Object.values(this.book).find(g => !g.revoked && g.digest === hash);
  }

  private change<T>(fn: (book: GrantBook) => T): Promise<T> {
    const operation = this.chain.then(async () => {
      const next: GrantBook = structuredClone(this.book);
      const result = fn(next);
      await this.writeFile("grants.json", JSON.stringify(next));
      this.book = next;
      return result;
    });
    this.chain = operation.catch(() => {});
    return operation;
  }

  async create(input: Record<string, unknown>, endpoint: string) {
    const { client, access } = input;
    if (!isAgentClient(client)) throw new SettingsError("请选择客户端");
    if (access !== "read" && access !== "write") throw new SettingsError("请选择读写权限");
    if (input.via !== undefined && input.via !== "native" && input.via !== "acp") throw new SettingsError("接入方式无效");
    if (input.via === "acp" && !supportsAcp(client) || input.via === "native" && usesAcp(client))
      throw new SettingsError("此 Agent 不支持所选接入方式");
    const via = usesAcp(client, input.via) ? "acp" : "native";
    const group = normalizeGroupId(String(input.group ?? ""));
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 60 || /[\x00-\x1f]/.test(name)) throw new SettingsError("名称须为 1 到 60 个可见字符");
    const id = randomUUID();
    const token = "ga_" + randomBytes(32).toString("hex");
    const grant: AgentGrant = { id, name, group, access, client, via, endpoint: normalizeMcpUrl(endpoint),
      serverName: newServerName(name, client, group, id),
      digest: digest(token), created: new Date().toISOString(), revoked: null, installedAt: null, verified: null, events: [], writes: {} };
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(this.ticket(id), JSON.stringify({ token }), { mode: 0o600, flag: "wx" });
    try {
      await this.change(book => {
        if (input.personal === true && Object.values(book).some(g => !g.revoked &&
          g.endpoint === grant.endpoint && g.group === group && g.client === client && (g.via ?? "native") === via &&
          ((client !== "custom" && via !== "acp") || g.name === name))) {
          throw new PersonalConnectionExists("此客户端已有连接，请返回连接列表查看。");
        }
        book[id] = grant;
      });
    }
    catch (error) { await rm(this.ticket(id), { force: true }); throw error; }
    return publicGrant(grant);
  }
  async markInstalled(id: string) {
    await this.change(book => {
      const grant = book[id];
      if (!grant || grant.revoked) throw new SettingsError("授权已失效");
      grant.installedAt = new Date().toISOString();
    });
  }
  async revoke(id: string) {
    await this.change(book => {
      const g = Object.hasOwn(book, id) && book[id];
      if (!g) throw new SettingsError("找不到授权");
      g.revoked ??= new Date().toISOString();
    });
    this.sessions.delete(id);
    await rm(this.ticket(id), { force: true });
  }
  async record(id: string, tool: string, result: AgentEvent["result"], detail: string) {
    await this.change(book => {
      const grant = book[id];
      const at = new Date().toISOString();
      if (result === "ok") grant.verified ??= at;
      grant.events = [{ at, tool, result, detail }, ...grant.events].slice(0, 10);
    });
  }
  claim(id: string, key: string, fingerprint: string) {
    return this.change(book => {
      const grant = book[id];
      if (grant.revoked) throw new SettingsError("授权已撤销");
      const existing = grant.writes[key];
      if (existing && existing.fingerprint !== fingerprint) throw new SettingsError("同一 request_id 已用于另一条记忆");
      if (existing) return { ...existing, fresh: false };
      const entry = { fingerprint, submissionId: randomUUID(), queued: false };
      grant.writes[key] = entry;
      return { ...entry, fresh: true };
    });
  }
  queued(id: string, key: string) { return this.change(book => { book[id].writes[key].queued = true; }); }
}
