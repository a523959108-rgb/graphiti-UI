import type { Hono } from "hono";
import {
  SettingsError,
  buildHandoffMemoryDraft,
  handoffRunContext,
  listHandoffSamples,
  presentHandoff,
  stampSourceDescription,
  stripSensitive,
  type RunHandoffSource,
} from "@graphiti-ui/domain";
import type { HandoffSheet, PublicReceipt } from "@graphiti-ui/domain";
import type { DispatchStore } from "./dispatchStore.js";
import type { LogBuffer } from "./logBuffer.js";
import { submitMemory, type MemoryReceiptDeps } from "./memoryReceipt.js";
import type { HandoffStore } from "./handoffStore.js";

export interface HandoffRouteDeps extends MemoryReceiptDeps {
  logs: LogBuffer;
  handoffs: HandoffStore;
  /** 有派单存储时，才能按 run 打开交接单。浏览器只提交 run 编号。 */
  dispatch?: DispatchStore;
}

export function mountHandoffRoutes(app: Hono, deps: HandoffRouteDeps): void {
  app.get("/api/handoffs", (c) => {
    const handoffs = deps.handoffs.book.list();
    const samples = listHandoffSamples().map((sample) => ({
      ...sample,
      saved: handoffs.some((sheet) => sheet.id === sample.id),
    }));
    return c.json(stripSensitive({ handoffs, samples }));
  });

  app.get("/api/handoffs/runs/:runId", (c) => {
    const resolved = resolveRun(deps, c.req.param("runId"));
    if ("status" in resolved) return c.json({ error: resolved.error }, resolved.status);
    return c.json(stripSensitive(deps.handoffs.previewFromDispatch(resolved)));
  });

  app.post("/api/handoffs/runs/:runId", async (c) => {
    await readObject(c);
    const resolved = resolveRun(deps, c.req.param("runId"));
    if ("status" in resolved) return c.json({ error: resolved.error }, resolved.status);
    try {
      const opened = await deps.handoffs.openFromDispatch(resolved);
      deps.logs.push("交接单", true, `${opened.created ? "建立" : "打开"} ${opened.handoff?.id ?? ""} ${resolved.run.id}`);
      return c.json(stripSensitive(opened));
    } catch (error) {
      if (error instanceof SettingsError) {
        return c.json({ error: error.message, context: handoffRunContext(resolved) }, 400);
      }
      throw error;
    }
  });

  app.get("/api/handoffs/:id", (c) => {
    const sheet = deps.handoffs.book.get(c.req.param("id"));
    if (!sheet) return c.json({ error: "没有这张交接单" }, 404);
    return c.json(stripSensitive({ handoff: sheet }));
  });

  app.post("/api/handoffs/samples", async (c) => {
    const body = await readObject(c);
    const scenario = textField(body, "scenario");
    const handoff = await deps.handoffs.materialize(scenario);
    deps.logs.push("交接单", true, `载入样例 ${handoff.scenario}`);
    return c.json(stripSensitive({ handoff }));
  });

  app.put("/api/handoffs/:id", async (c) => {
    const id = c.req.param("id");
    if (!deps.handoffs.book.get(id)) return c.json({ error: "没有这张交接单" }, 404);
    const handoff = await deps.handoffs.updateImplementation(id, await readObject(c));
    deps.logs.push("交接单", true, `已保存 ${id}`);
    return c.json(stripSensitive({ handoff }));
  });

  app.put("/api/handoffs/:id/review", async (c) => {
    const id = c.req.param("id");
    if (!deps.handoffs.book.get(id)) return c.json({ error: "没有这张交接单" }, 404);
    const handoff = await deps.handoffs.recordReview(id, await readObject(c));
    deps.logs.push("交接单", true, `记下评审 ${id} ${handoff.review?.status ?? ""}`);
    return c.json(stripSensitive({ handoff }));
  });

  app.put("/api/handoffs/:id/opinions/:questionId", async (c) => {
    const id = c.req.param("id");
    const questionId = c.req.param("questionId");
    if (!deps.handoffs.book.get(id)) return c.json({ error: "没有这张交接单" }, 404);
    const handoff = await deps.handoffs.setDisposition(id, questionId, await readObject(c));
    deps.logs.push("交接单", true, `标记 ${id} ${questionId}`);
    return c.json(stripSensitive({ handoff }));
  });

  app.post("/api/handoffs/:id/memories", async (c) => {
    const id = c.req.param("id");
    const current = deps.handoffs.book.get(id);
    if (!current) return c.json({ error: "没有这张交接单" }, 404);
    const draft = buildHandoffMemoryDraft(current, await readObject(c));
    const result = await submitMemory(deps, {
      name: draft.name,
      body: draft.body,
      groupId: current.origin?.groupId || deps.settings.current.groupId,
      source: "text",
      sourceDescription: draft.sourceDescription,
    });
    const receipt = asReceipt(result.payload.receipt);
    let handoff: HandoffSheet = current;
    if (receipt) {
      handoff = await deps.handoffs.remember(id, draft.questionId, receipt.submissionId);
      result.payload.stampedSourceDescription = stampSourceDescription(draft.sourceDescription, receipt.submissionId);
    }
    result.payload.handoff = presentHandoff(handoff);
    deps.logs.push("交接单", result.status === 200, `确认 ${id} ${draft.questionId}`);
    return c.json(stripSensitive(result.payload), result.status);
  });
}

function asReceipt(value: unknown): PublicReceipt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const submissionId = (value as { submissionId?: unknown }).submissionId;
  if (typeof submissionId !== "string") return null;
  return value as PublicReceipt;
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

function resolveRun(deps: HandoffRouteDeps, runId: string): RunHandoffSource | { status: 400 | 404; error: string } {
  if (!deps.dispatch) return { status: 400, error: "派单还没有接上，不能从任务打开交接单。" };
  const run = deps.dispatch.book.getRun(runId);
  if (!run) return { status: 404, error: "没有这条派单" };
  const collaboration = deps.dispatch.book.getHandoff(run.handoffId);
  if (!collaboration) return { status: 400, error: "没有这份交接" };
  return {
    run,
    collaboration,
    implementRun: collaboration.implementationRunId ? deps.dispatch.book.getRun(collaboration.implementationRunId) : null,
    reviewRun: collaboration.reviewRunId ? deps.dispatch.book.getRun(collaboration.reviewRunId) : null,
  };
}
