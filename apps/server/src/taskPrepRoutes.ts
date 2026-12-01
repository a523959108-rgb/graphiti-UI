import type { Hono } from "hono";
import { buildTaskBrief, redact, SettingsError, stripSensitive } from "@graphiti-ui/domain";
import type { LogBuffer } from "./logBuffer.js";
import type { TaskPrepStore } from "./taskPrepStore.js";

export interface TaskPrepRouteDeps {
  logs: LogBuffer;
  taskPrep: TaskPrepStore;
}

export function mountTaskPrepRoutes(app: Hono, deps: TaskPrepRouteDeps): void {
  app.get("/api/task-prep", (c) => c.json(present(deps)));

  app.post("/api/task-prep/projects", async (c) => {
    const saved = await deps.taskPrep.createProject(await readObject(c));
    deps.logs.push("任务准备", true, `保存项目 ${redact(saved.name)}，分组 ${saved.groupId}`);
    return c.json(present(deps, { project: saved }));
  });

  app.put("/api/task-prep/projects/:id", async (c) => {
    try {
      const saved = await deps.taskPrep.updateProject(c.req.param("id"), await readObject(c));
      deps.logs.push("任务准备", true, `更新项目 ${redact(saved.name)}，分组 ${saved.groupId}`);
      return c.json(present(deps, { project: saved }));
    } catch (error) {
      if (isMissing(error)) return c.json({ error: error.message }, 404);
      throw error;
    }
  });

  app.post("/api/task-prep/drafts", async (c) => {
    const saved = await deps.taskPrep.createDraft(await readObject(c));
    deps.logs.push("任务准备", true, `保存草稿 ${saved.facts.length} 条，分组 ${saved.groupId}`);
    return c.json(present(deps, { draft: saved, brief: buildTaskBrief(saved) }));
  });

  app.put("/api/task-prep/drafts/:id", async (c) => {
    try {
      const saved = await deps.taskPrep.updateDraft(c.req.param("id"), await readObject(c));
      deps.logs.push("任务准备", true, `更新草稿 ${saved.facts.length} 条，分组 ${saved.groupId}`);
      return c.json(present(deps, { draft: saved, brief: buildTaskBrief(saved) }));
    } catch (error) {
      if (isMissing(error)) return c.json({ error: error.message }, 404);
      throw error;
    }
  });
}

function present(deps: TaskPrepRouteDeps, extra?: { project?: unknown; draft?: unknown; brief?: string }): unknown {
  return stripSensitive({
    projects: deps.taskPrep.book.listProjects(),
    drafts: deps.taskPrep.book.listDrafts(),
    ...extra,
  });
}

function isMissing(error: unknown): error is SettingsError {
  return error instanceof SettingsError && (error.message === "没有这个项目" || error.message === "没有这份任务草稿");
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
