import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import {
  buildAddMemoryArgs,
  normalizeGroupId,
  normalizeMcpUrl,
  SettingsError,
  stampSourceDescription,
  textCarriesSubmission,
} from "@graphiti-ui/domain";
import type { LibraryAddress, LibraryBatch, LibraryEpisode, LibraryRow } from "@graphiti-ui/domain";
import { fetchTransport, McpClient } from "./mcpClient.js";

type Item = Record<string, unknown>;
export type LibraryClient = Pick<McpClient, "info" | "listTools" | "callTool">;
type Connect = (address: LibraryAddress, token: string) => LibraryClient;
type Ledger = { version: 1; batches: LibraryBatch[] };
const PAGE = 100;
const MAX_ITEMS = 2000;
const str = (value: unknown) => (typeof value === "string" ? value : "");
const record = (value: unknown): Item =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Item) : {};
function address(value: unknown): LibraryAddress {
  const supplied = record(value);
  const url = new URL(normalizeMcpUrl(str(supplied.url)));
  if (url.search || url.hash) throw new SettingsError("请使用不含查询参数和片段的本机 MCP 地址");
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return { url: url.toString(), group: normalizeGroupId(str(supplied.group)) };
}
const connect: Connect = (addr, token) => {
  const transport = fetchTransport((input, init) => {
    const headers = new Headers(init?.headers);
    if (token) headers.set("authorization", "Bearer " + token);
    return fetch(input, { ...init, headers });
  });
  return new McpClient(transport, () => addr.url);
};

async function readGroup(client: LibraryClient, group: string) {
  const episodes = new Map<string, LibraryEpisode>();
  const cursors = new Set<string>();
  let cursor = "";
  let partial = false;
  do {
    const args: Item = { group_ids: group, max_episodes: PAGE };
    if (cursor) args.cursor = cursor;
    const out = record(await client.callTool("get_episodes", args));
    if (!Array.isArray(out.episodes)) throw new SettingsError("来源未返回可识别的 Graphiti 片段列表");
    for (const value of out.episodes) {
      const e = record(value);
      if (e.group_id !== group || !str(e.uuid)) throw new SettingsError("片段分组或标识无法核对，已停止读取");
      episodes.set(str(e.uuid), {
        uuid: str(e.uuid),
        name: str(e.name),
        content: str(e.content),
        source: str(e.source),
        description: str(e.source_description),
        createdAt: str(e.created_at),
        validAt: str(e.valid_at),
      });
    }
    cursor = str(out.next_cursor ?? out.next);
    if ((cursor && cursors.has(cursor)) || episodes.size >= MAX_ITEMS) {
      partial = true;
      break;
    }
    cursors.add(cursor);
    if (!cursor && (out.episodes.length >= PAGE || out.has_more === true)) partial = true;
  } while (cursor);
  return { episodes: [...episodes.values()].slice(0, MAX_ITEMS), partial };
}
function revision(e: LibraryEpisode) {
  return createHash("sha256")
    .update(JSON.stringify([e.name, e.content, e.source, e.description, e.validAt, e.createdAt]))
    .digest("hex");
}
function sameAddress(a: LibraryAddress, b: LibraryAddress) {
  return a.url === b.url && a.group === b.group;
}
function sameText(a: LibraryEpisode, b: LibraryEpisode) {
  return a.source === b.source && a.content === b.content && a.validAt === b.validAt;
}
function similar(a: LibraryEpisode, b: LibraryEpisode) {
  if (a.name.trim() && a.name === b.name) return true;
  const grams = (s: string) => {
    const chars = Array.from(s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).slice(0, 1200);
    return new Set(chars.slice(1).map((ch, i) => chars[i] + ch));
  };
  const x = grams(a.content),
    y = grams(b.content);
  if (Math.min(x.size, y.size) < 4) return false;
  let both = 0;
  for (const v of x) if (y.has(v)) both++;
  return (2 * both) / (x.size + y.size) >= 0.58;
}
function writeArgs(row: LibraryRow, batch: LibraryBatch) {
  const e = row.episode;
  return buildAddMemoryArgs({
    name: e.name,
    body: e.content,
    source: e.source,
    groupId: batch.target.group,
    sourceDescription: stampSourceDescription(
      `Graphiti ${batch.source.group}/${e.uuid} ${e.description}`,
      row.submission,
    ),
    referenceTime: e.validAt || undefined,
  });
}
function identity(c: LibraryClient) {
  const i = c.info();
  return [i.name, i.version].filter(Boolean).join(" ") || "未提供版本";
}

export class LibraryImports {
  constructor(
    private readonly directory: string,
    private readonly open: Connect = connect,
  ) {}
  private get file() {
    return path.join(this.directory, "library-imports.json");
  }
  private async load(): Promise<Ledger> {
    try {
      const d = JSON.parse(await readFile(this.file, "utf8")) as Ledger;
      if (d.version !== 1 || !Array.isArray(d.batches)) throw new Error("无法识别批次回执格式");
      return d;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, batches: [] };
      throw e;
    }
  }
  private async save(ledger: Ledger) {
    const temp = this.file + "." + randomUUID() + ".tmp";
    await writeFile(temp, JSON.stringify(ledger), { mode: 0o600, flush: true });
    await rename(temp, this.file);
  }
  private async edit<T>(work: (ledger: Ledger) => Promise<T>): Promise<T> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(this.directory, {
      lockfilePath: this.file + ".lock",
      stale: 30000,
      retries: { retries: 14, minTimeout: 120, maxTimeout: 800 },
    });
    try {
      const ledger = await this.load();
      const result = await work(ledger);
      await this.save(ledger);
      return result;
    } finally {
      await release();
    }
  }
  async inspect(value: unknown, token: string) {
    const addr = address(value);
    const client = this.open(addr, token);
    const tools = await client.listTools();
    if (!tools.includes("get_episodes")) throw new SettingsError("实例未授权读取 Graphiti 片段");
    const status = tools.includes("get_status") ? record(await client.callTool("get_status", {})) : {};
    const groups = status.group_ids ?? status.groups;
    return {
      identity: identity(client),
      read: true,
      write: tools.includes("add_memory"),
      trace: tools.includes("get_episode_entities"),
      groups: Array.isArray(groups) ? groups.filter((v): v is string => typeof v === "string") : [],
    };
  }
  async list() {
    return (await this.load()).batches
      .map(({ id, createdAt, source, target, confirmed }) => ({ id, createdAt, source, target, confirmed }))
      .reverse();
  }
  private find(ledger: Ledger, id: string) {
    const batch = ledger.batches.find((b) => b.id === id);
    if (!batch) throw new SettingsError("找不到这个导入批次");
    return batch;
  }
  async get(id: string) {
    return this.find(await this.load(), id);
  }
  async preview(body: Item) {
    const source = address(body.source),
      target = address(body.target);
    const src = this.open(source, str(body.sourceToken)),
      dst = this.open(target, str(body.targetToken));
    const [sTools, tTools] = await Promise.all([src.listTools(), dst.listTools()]);
    if (!sTools.includes("get_episodes")) throw new SettingsError("来源未授权读取片段");
    if (!tTools.includes("get_episodes")) throw new SettingsError("目标不允许读取片段，无法核验导入");
    const [from, to] = await Promise.all([readGroup(src, source.group), readGroup(dst, target.group)]);
    return this.edit(async (ledger) => {
      const history = ledger.batches
        .filter((b) => sameAddress(b.source, source) && sameAddress(b.target, target))
        .flatMap((b) => b.rows)
        .filter((r) => r.state === "verified" || r.state === "queued" || r.state === "checking");
      const batch: LibraryBatch = {
        id: randomUUID(),
        source,
        target,
        sourceInfo: identity(src),
        targetInfo: identity(dst),
        createdAt: new Date().toISOString(),
        confirmed: false,
        rows: [],
        window: `所选分组可读片段：来源 ${from.episodes.length} 条，目标 ${to.episodes.length} 条。仅比较接口可见范围。${from.partial || to.partial ? "读取达到窗口上限，本批为部分导入。" : ""}${!tTools.includes("add_memory") ? "目标只读，可预览。" : ""}`,
      };
      for (const episode of from.episodes) {
        const row: LibraryRow = {
          episode,
          revision: revision(episode),
          match: "new",
          reason: "可新增",
          comparison: null,
          state: "ready",
          submission: randomUUID(),
          targetUuid: null,
        };
        const previous = history
          .slice()
          .reverse()
          .find((r) => r.episode.uuid === episode.uuid);
        const exact = to.episodes.find((e) => sameText(e, episode));
        const candidate = to.episodes.find((e) => similar(e, episode));
        try {
          if ([episode.content, episode.name, episode.description].some((v) => v.includes("[已隐藏]")))
            throw new Error("含脱敏字段，无法核对完整原文");
          writeArgs(row, batch);
        } catch (e) {
          row.match = "unreadable";
          row.reason = (e as Error).message;
        }
        if (row.match !== "unreadable") {
          if (exact || previous?.revision === row.revision) {
            row.match = "duplicate";
            row.comparison = exact ?? previous?.episode ?? null;
            row.targetUuid = exact?.uuid ?? previous?.targetUuid ?? null;
            if (!exact && previous) row.submission = previous.submission;
            row.reason = exact ? "目标已有相同原文" : "此来源版本已有回执";
          } else if (previous || candidate) {
            row.match = "review";
            row.comparison = previous?.episode ?? candidate ?? null;
            row.reason = previous ? "来源版本已变更，核对旧版本后决定" : "名称相同或原文相近，请核对差异";
          }
        }
        batch.rows.push(row);
      }
      ledger.batches.push(batch);
      return batch;
    });
  }
  async confirm(id: string, selected: unknown) {
    if (!Array.isArray(selected) || !selected.every((v) => typeof v === "string"))
      throw new SettingsError("请选择要提交的片段");
    return this.edit(async (ledger) => {
      const b = this.find(ledger, id);
      if (b.confirmed) return b;
      const allowed = b.rows.filter((r) => r.match === "new" || r.match === "review");
      if (selected.some((key) => !allowed.some((r) => r.episode.uuid === key)))
        throw new SettingsError("所选片段无法写入");
      for (const row of b.rows) if (!selected.includes(row.episode.uuid)) row.state = "skipped";
      b.confirmed = true;
      return b;
    });
  }
  async step(id: string, token: string) {
    return this.edit(async (ledger) => {
      const b = this.find(ledger, id);
      if (!b.confirmed) throw new SettingsError("请先确认预览");
      const dst = this.open(b.target, token);
      const available = await dst.listTools();
      if (!available.includes("get_episodes")) throw new SettingsError("目标未授权读取，无法核对回执");
      const { episodes } = await readGroup(dst, b.target.group);
      for (const row of b.rows.filter(
        (r) =>
          r.state === "checking" ||
          r.state === "queued" ||
          (r.state === "skipped" && r.match === "duplicate" && !r.targetUuid),
      )) {
        const found = episodes.find(
          (e) => textCarriesSubmission(e.description, row.submission) && sameTextIgnoringUnknownDate(e, row.episode),
        );
        if (found) {
          row.targetUuid = found.uuid;
          if (row.state !== "skipped") row.state = "verified";
          row.reason = "已读回目标原文和提交标识";
        }
      }
      const row = b.rows.find((r) => r.state === "ready");
      if (!row) return b;
      if (!available.includes("add_memory")) throw new SettingsError("目标只读，请使用具有写入权限的目标");
      const existing = episodes.find((e) => sameText(e, row.episode));
      const known = ledger.batches
        .filter((other) => sameAddress(other.target, b.target))
        .flatMap((other) =>
          other.rows.filter(
            (r) =>
              r !== row &&
              ["checking", "queued", "verified"].includes(r.state) &&
              (sameText(r.episode, row.episode) ||
                (sameAddress(other.source, b.source) &&
                  r.episode.uuid === row.episode.uuid &&
                  r.revision === row.revision)),
          ),
        );
      if (existing || known.length) {
        row.match = "duplicate";
        row.state = "skipped";
        row.targetUuid = existing?.uuid ?? known[0]?.targetUuid ?? null;
        if (!existing && known[0]) row.submission = known[0].submission;
        row.reason = "提交前复核发现已有原文或回执";
        return b;
      }
      const args = writeArgs(row, b);
      row.state = "checking";
      row.reason = "写入结果待核对，使用原提交标识查询";
      await this.save(ledger);
      await dst.callTool("add_memory", args);
      row.state = "queued";
      row.reason = "已入队，等待目标生成片段";
      return b;
    });
  }
}
function sameTextIgnoringUnknownDate(a: LibraryEpisode, b: LibraryEpisode) {
  return a.content === b.content && a.source === b.source && (!a.validAt || !b.validAt || a.validAt === b.validAt);
}
