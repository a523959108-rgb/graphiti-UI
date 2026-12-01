import type { Hono } from "hono";
import {
  listSourceAliasRows,
  normalizeGroupId,
  presentSourceAlias,
  sourceAliasRevision,
  stripSensitive,
  type ConsoleMode,
  type MemoryEpisode,
  type SampleMemory,
  type SourceAlias,
  type SourceAliasImportResult,
} from "@graphiti-ui/domain";
import { loadWindowEpisodes } from "./activityRequest.js";
import type { LogBuffer } from "./logBuffer.js";
import type { SourceAliasStore } from "./sourceAliasStore.js";
import type { SettingsStore } from "./settingsStore.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface SourceAliasRouteDeps {
  settings: SettingsStore;
  logs: LogBuffer;
  sourceAliases: SourceAliasStore;
  sample: SampleMemory;
  callTool: ToolCaller;
}

const SUBMISSION_STAMP = /^submission:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} /i;

function catalogNote(mode: ConsoleMode): string {
  if (mode === "sample") {
    return "样例列出活动流样例里出现过的来源说明，以及这次导入到样例内存、带提交标识的片段。比较前会先去掉开头的提交标识。并加上还没出现的别名和内置映射。这些片段只在本进程内存里。活动流的入库时间仍显示为北京时间。";
  }
  return "实时列出该分组最近最多 30 条片段里的来源说明，取段方式和活动流相同，并加上还没出现的别名和内置映射。活动流的入库时间仍显示为北京时间。";
}

async function presentCatalog(
  deps: SourceAliasRouteDeps,
  groupId: string,
  alias?: SourceAlias,
  restore?: SourceAliasImportResult,
): Promise<unknown> {
  const mode = deps.settings.current.mode;
  const aliases = deps.sourceAliases.book.list().map((item) => presentSourceAlias(item));
  const episodes = [
    ...(await loadWindowEpisodes({
      mode,
      groupId,
      callTool: deps.callTool,
    })),
    ...importedSampleEpisodes(deps, groupId),
  ];
  const body = {
    mode,
    groupId,
    note: catalogNote(mode),
    ...(alias ? { alias: presentSourceAlias(alias) } : {}),
    aliases,
    revision: sourceAliasRevision(aliases),
    ...(restore
      ? {
          restore: {
            added: restore.added.length,
            overwritten: restore.overwritten.length,
            kept: restore.kept.length,
            duplicates: restore.duplicates.length,
            rejected: restore.rejected,
          },
        }
      : {}),
    rows: listSourceAliasRows({
      episodes,
      groupId,
      aliases,
    }),
  };
  return stripSensitive(body);
}

function importedSampleEpisodes(deps: SourceAliasRouteDeps, groupId: string): MemoryEpisode[] {
  if (deps.settings.current.mode !== "sample") return [];
  return deps.sample.episodesFor(groupId, 30).filter((episode) => SUBMISSION_STAMP.test(episode.source_description));
}

export function mountSourceAliasRoutes(app: Hono, deps: SourceAliasRouteDeps): void {
  app.get("/api/source-aliases", async (c) => {
    const groupId = normalizeGroupId(c.req.query("groupId") || deps.settings.current.groupId);
    return c.json(await presentCatalog(deps, groupId));
  });

  app.put("/api/source-aliases", async (c) => {
    const body = await readObject(c);
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const saved = await deps.sourceAliases.save({
      sourceDescription: body.sourceDescription,
      agentName: body.agentName,
    });
    deps.logs.push("来源别名", true, saved.agentName ? "已保存一条来源映射" : "已取消一条来源映射");
    return c.json(await presentCatalog(deps, groupId, saved));
  });

  app.post("/api/source-aliases/import", async (c) => {
    const body = await readObject(c);
    const overwrite = Array.isArray(body.overwrite) ? body.overwrite.filter((item): item is string => typeof item === "string") : [];
    const groupId = normalizeGroupId(textField(body, "groupId") || deps.settings.current.groupId);
    const restored = await deps.sourceAliases.importDocument({
      baseRevision: typeof body.baseRevision === "string" ? body.baseRevision : "",
      document: body.document,
      overwrite,
    });
    deps.logs.push(
      "来源别名",
      true,
      `已导入来源映射：新增 ${restored.added.length}，覆盖 ${restored.overwritten.length}，未写入 ${restored.rejected.length}`,
    );
    return c.json(await presentCatalog(deps, groupId, undefined, restored));
  });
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
