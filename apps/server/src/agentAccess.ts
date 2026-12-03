import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeGroupId, normalizeMcpUrl, SettingsError } from "@graphiti-ui/domain";

export type AgentClient = "codex" | "claude-code" | "claude-desktop";
export type AgentEvent = { at: string; tool: string; result: "ok" | "denied" | "failed"; detail: string };
type WriteClaim = { fingerprint: string; submissionId: string; queued: boolean };
export interface AgentGrant {
  id: string; name: string; client: AgentClient; group: string; endpoint: string;
  access: "read" | "write"; digest: string; created: string; revoked: string | null;
  verified: string | null; events: AgentEvent[]; writes: Record<string, WriteClaim>;
}
type GrantBook = Record<string, AgentGrant>;
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");

export function publicGrant({ digest: _digest, writes: _writes, ...visible }: AgentGrant) { return visible; }

export class AgentAccess {
  private book: GrantBook = {};
  private chain: Promise<unknown> = Promise.resolve();
  constructor(readonly dir: string) {}

  async bind(gateway: string) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, randomUUID() + ".tmp");
    try {
      await writeFile(tmp, gateway, { mode: 0o600, flag: "wx" });
      await rename(tmp, path.join(this.dir, "gateway"));
    } finally { await rm(tmp, { force: true }); }
  }

  async load() {
    try { this.book = JSON.parse(await readFile(path.join(this.dir, "grants.json"), "utf8")); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
  }
  list() { return Object.values(this.book).reverse().map(publicGrant); }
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
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const tmp = path.join(this.dir, randomUUID() + ".tmp");
      try {
        await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
        await rename(tmp, path.join(this.dir, "grants.json"));
      } finally { await rm(tmp, { force: true }); }
      this.book = next;
      return result;
    });
    this.chain = operation.catch(() => {});
    return operation;
  }

  async create(input: Record<string, unknown>, endpoint: string) {
    const { client, access } = input;
    if (client !== "codex" && client !== "claude-code" && client !== "claude-desktop") throw new SettingsError("请选择客户端");
    if (access !== "read" && access !== "write") throw new SettingsError("请选择读写权限");
    const group = normalizeGroupId(String(input.group ?? ""));
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 60 || /[\x00-\x1f]/.test(name)) throw new SettingsError("名称须为 1 到 60 个可见字符");
    const id = randomUUID();
    const token = "ga_" + randomBytes(32).toString("hex");
    const grant: AgentGrant = { id, name, group, access, client, endpoint: normalizeMcpUrl(endpoint),
      digest: digest(token), created: new Date().toISOString(), revoked: null, verified: null, events: [], writes: {} };
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(this.ticket(id), JSON.stringify({ token }), { mode: 0o600, flag: "wx" });
    try { await this.change(book => { book[id] = grant; }); }
    catch (error) { await rm(this.ticket(id), { force: true }); throw error; }
    return publicGrant(grant);
  }
  async revoke(id: string) {
    await this.change(book => {
      const g = Object.hasOwn(book, id) && book[id];
      if (!g) throw new SettingsError("找不到授权");
      g.revoked ??= new Date().toISOString();
    });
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
