import type { Hono } from "hono";
import { SettingsError, stripSensitive } from "@graphiti-ui/domain";
import { presentCandidate, resolveCandidateSource, type CandidateClaim } from "@graphiti-ui/domain";
import type { LogBuffer } from "./logBuffer.js";
import type { CandidatesStore } from "./candidatesStore.js";
import type { DispatchStore } from "./dispatchStore.js";

export interface CandidatesRouteDeps {
  logs: LogBuffer;
  candidates: CandidatesStore;
  /** 有派单存储时，才能按 run 解析来源。浏览器只提交 run 编号。 */
  dispatch?: DispatchStore;
}

export function mountCandidatesRoutes(app: Hono, deps: CandidatesRouteDeps): void {
  app.get("/api/candidates", (c) => {
    const projectId = c.req.query("projectId")?.trim();
    const groupId = c.req.query("groupId")?.trim();
    if (!projectId || !groupId) return c.json({ error: "请选择候选结论的项目和分组" }, 400);
    const candidates = deps.candidates.book.list()
      .filter((item) => item.source.projectId === projectId && item.source.groupId === groupId)
      .map(presentCandidate);
    return c.json(stripSensitive({ candidates }));
  });

  app.get("/api/candidates/runs/:runId", (c) => {
    const resolved = resolveRun(deps, c.req.param("runId"), {});
    if ("status" in resolved) return c.json({ error: resolved.error }, resolved.status);
    return c.json(stripSensitive({ source: resolved }));
  });

  app.post("/api/candidates/runs/:runId", async (c) => {
    const resolved = resolveRun(deps, c.req.param("runId"), claimFrom(await readObject(c)));
    if ("status" in resolved) return c.json({ error: resolved.error }, resolved.status);
    try {
      const saved = await deps.candidates.confirm(resolved);
      const candidate = presentCandidate(saved.record);
      deps.logs.push("待采纳队列", true, `${saved.duplicate ? "沿用" : "加入"} ${candidate.source.groupId} ${candidate.source.runId}`);
      return c.json(stripSensitive({ candidate, duplicate: saved.duplicate }));
    } catch (error) {
      if (error instanceof SettingsError) return c.json({ error: error.message }, failureStatus(error));
      throw error;
    }
  });

  app.get("/api/candidates/:id", (c) => {
    const found = deps.candidates.book.get(c.req.param("id"));
    if (!found) return c.json({ error: "没有这条待采纳结论" }, 404);
    return c.json(stripSensitive({ candidate: presentCandidate(found) }));
  });

  app.put("/api/candidates/:id", async (c) => {
    const id = c.req.param("id");
    const body = await readObject(c);
    try {
      const saved = await deps.candidates.setStatus(id, body.status);
      const candidate = presentCandidate(saved);
      deps.logs.push("待采纳队列", true, `${id} ${candidate.statusLabel}`);
      return c.json(stripSensitive({ candidate }));
    } catch (error) {
      if (error instanceof SettingsError) return c.json({ error: error.message }, failureStatus(error));
      throw error;
    }
  });
}

function resolveRun(
  deps: CandidatesRouteDeps,
  runId: string,
  claim: CandidateClaim,
): ReturnType<typeof resolveCandidateSource> | { status: 400 | 404; error: string } {
  if (!deps.dispatch) return { status: 400, error: "派单还没有接上，不能从任务加入队列。" };
  const run = deps.dispatch.book.getRun(runId);
  if (!run) return { status: 404, error: "没有这条派单" };
  const handoff = deps.dispatch.book.getHandoff(run.handoffId);
  if (!handoff) return { status: 400, error: "没有这份交接" };
  try {
    return resolveCandidateSource(run, handoff, claim);
  } catch (error) {
    if (error instanceof SettingsError) return { status: 400, error: error.message };
    throw error;
  }
}

function claimFrom(body: Record<string, unknown>): CandidateClaim {
  return {
    groupId: textField(body, "groupId"),
    botId: textField(body, "botId"),
    taskId: textField(body, "taskId"),
    conclusion: textField(body, "conclusion") || textField(body, "summary"),
  };
}

function failureStatus(error: SettingsError): 400 | 404 {
  return error.message.startsWith("没有这条") ? 404 : 400;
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
