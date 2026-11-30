import type { Hono } from "hono";
import { presentRetrievalCase, redact, SettingsError, type SampleMemory } from "@graphiti-ui/domain";
import { queryFacts } from "./factQuery.js";
import type { LogBuffer } from "./logBuffer.js";
import type { RetrievalStore } from "./retrievalStore.js";
import type { SettingsStore } from "./settingsStore.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface RetrievalRouteDeps {
  settings: SettingsStore;
  logs: LogBuffer;
  sample: SampleMemory;
  retrievalTests: RetrievalStore;
  callTool: ToolCaller;
}

export function mountRetrievalRoutes(app: Hono, deps: RetrievalRouteDeps): void {
  app.get("/api/retrieval-tests", (c) => {
    return c.json({ cases: deps.retrievalTests.book.list().map((item) => presentRetrievalCase(item)) });
  });

  app.post("/api/retrieval-tests/expectations", async (c) => {
    const body = await readObject(c);
    const saved = await deps.retrievalTests.expectFact({
      query: textField(body, "query"),
      groupId: textField(body, "groupId") || deps.settings.current.groupId,
      topK: Number(body.topK ?? body.limit ?? 10),
      uuid: textField(body, "uuid"),
      fact: textField(body, "fact"),
      name: textField(body, "name"),
    });
    deps.logs.push("检索测试", true, `记入预期，分组 ${saved.groupId}，Top ${saved.topK}`);
    return c.json({ case: saved });
  });

  app.post("/api/retrieval-tests/run", async (c) => {
    const cases = await runRetrievalCases(deps);
    return c.json({ cases });
  });

  app.patch("/api/retrieval-tests/:id", async (c) => {
    const body = await readObject(c);
    if (deps.retrievalTests.book.get(c.req.param("id")) == null) {
      return c.json({ error: "没有这条检索用例" }, 404);
    }
    const saved = await deps.retrievalTests.setTopK(c.req.param("id"), Number(body.topK));
    deps.logs.push("检索测试", true, `Top K 改为 ${saved.topK}`);
    return c.json({ case: saved });
  });

  app.delete("/api/retrieval-tests/:id/expectations/:uuid", async (c) => {
    const caseId = c.req.param("id");
    if (deps.retrievalTests.book.get(caseId) == null) return c.json({ error: "没有这条检索用例" }, 404);
    try {
      const saved = await deps.retrievalTests.cancel(caseId, decodeURIComponent(c.req.param("uuid")));
      return c.json({ case: saved });
    } catch (error) {
      if (error instanceof SettingsError) return c.json({ error: error.message }, 404);
      throw error;
    }
  });

  app.delete("/api/retrieval-tests/:id", async (c) => {
    const removed = await deps.retrievalTests.remove(c.req.param("id"));
    if (!removed) return c.json({ error: "没有这条检索用例" }, 404);
    return c.json({ ok: true });
  });
}

export async function runRetrievalCases(deps: RetrievalRouteDeps) {
  const ids = deps.retrievalTests.book.list().map((item) => item.id);
  let failed = 0;
  for (const id of ids) {
    const item = deps.retrievalTests.book.get(id);
    if (!item) continue;
    try {
      const facts = await queryFacts({
        mode: deps.settings.current.mode,
        sample: deps.sample,
        callTool: deps.callTool,
        query: item.query,
        groupId: item.groupId,
        limit: item.topK,
      });
      await deps.retrievalTests.succeed(id, facts);
    } catch (error) {
      failed += 1;
      const message = redact(error instanceof Error ? error.message : "查询失败");
      await deps.retrievalTests.fail(id, message);
    }
  }
  deps.logs.push("检索测试", failed === 0, `重跑 ${ids.length} 条${failed ? `，${failed} 条请求失败` : ""}`);
  return deps.retrievalTests.book.list().map((item) => presentRetrievalCase(item));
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
