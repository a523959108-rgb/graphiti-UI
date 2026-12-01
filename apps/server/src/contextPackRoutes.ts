import type { Hono } from "hono";
import { SettingsError, stripSensitive, type SampleMemory } from "@graphiti-ui/domain";
import { loadCitationReport } from "./citationRequest.js";
import { buildContextPackMarkdown, draftCitations } from "./contextPack.js";
import type { LogBuffer } from "./logBuffer.js";
import type { TaskPrepStore } from "./taskPrepStore.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ContextPackRouteDeps {
  logs: LogBuffer;
  taskPrep: TaskPrepStore;
  settings: { current: { mode: "live" | "sample" } };
  sample: SampleMemory;
  callTool: (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
  now: () => Date;
}

/**
 * 用已保存草稿生成只读上下文包。
 * 只认草稿编号，项目和分组从服务端草稿读取。复核走 loadCitationReport，不派单、不写草稿。
 * 勾选哪些引用由调用方在返回的 citations 上本地决定，请求里的事实列表不会改写全文。
 */
export function mountContextPackRoutes(app: Hono, deps: ContextPackRouteDeps): void {
  app.post("/api/context-packs", async (c) => {
    const body = await readObject(c);
    const draftId = requireDraftId(body.draftId);
    const draft = deps.taskPrep.book.listDrafts().find((item) => item.id === draftId);
    if (!draft) return c.json({ error: "没有这份已保存的任务草稿" }, 404);
    const now = deps.now();
    const { mode } = deps.settings.current;
    const report = await loadCitationReport({
      mode,
      sample: deps.sample,
      callTool: deps.callTool,
      snapshots: draftCitations(draft),
      now,
    });
    const pack = buildContextPackMarkdown({
      draft,
      report,
      generatedAt: now,
      mode,
    });
    deps.logs.push(
      "上下文包",
      true,
      `草稿 ${draft.id} 分组 ${draft.groupId} 当前 ${pack.counts.current} 失效 ${pack.counts.expired} 离线 ${pack.counts.offline} 省略 ${pack.omitted.total}`,
    );
    return c.json(stripSensitive(pack));
  });
}

function requireDraftId(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value.trim())) throw new SettingsError("草稿编号格式不对");
  return value.trim();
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
