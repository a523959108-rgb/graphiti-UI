import type { Hono } from "hono";
import {
  baselineFromRun,
  buildRegressionReports,
  presentRegressionReport,
  presentRetrievalBaseline,
  presentRetrievalCase,
  presentRetrievalSuite,
  redact,
  retrievalConnectionIdentity,
  selectRetrievalSuite,
  SettingsError,
  type RetrievalCase,
  type SampleMemory,
} from "@graphiti-ui/domain";
import { queryFacts } from "./factQuery.js";
import type { LogBuffer } from "./logBuffer.js";
import type { RetrievalBaselineStore } from "./retrievalBaselineStore.js";
import type { RetrievalStore } from "./retrievalStore.js";
import type { SettingsStore } from "./settingsStore.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface RetrievalRouteDeps {
  settings: SettingsStore;
  logs: LogBuffer;
  sample: SampleMemory;
  retrievalTests: RetrievalStore;
  baselines: RetrievalBaselineStore;
  callTool: ToolCaller;
}

export function mountRetrievalRoutes(app: Hono, deps: RetrievalRouteDeps): void {
  app.get("/api/retrieval-tests", (c) => {
    return c.json({ cases: deps.retrievalTests.book.list().map((item) => presentRetrievalCase(item)) });
  });

  app.post("/api/retrieval-tests/cases", async (c) => {
    const body = await readObject(c);
    const saved = await deps.retrievalTests.createCase({
      title: textField(body, "title"),
      query: textField(body, "query"),
      groupId: textField(body, "groupId") || deps.settings.current.groupId,
      topK: Number(body.topK ?? body.limit ?? 10),
      checkedAt: checkedAtField(body.checkedAt),
      includes: seedsOf(body.includes),
      excludes: seedsOf(body.excludes),
    });
    deps.logs.push("检索测试", true, `保存验收用例，分组 ${saved.groupId}，Top ${saved.topK}`);
    return c.json({ case: saved });
  });

  app.post("/api/retrieval-tests/samples", async (c) => {
    const cases = await deps.retrievalTests.installSamples();
    deps.logs.push("检索测试", true, "载入项目记忆验收样例");
    return c.json({ cases });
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
    const body = await readObject(c);
    const scope = selectRetrievalSuite(deps.retrievalTests.book.list(), body);
    if (scope.mode === "all") {
      const cases = await runRetrievalCases(deps);
      return c.json({ cases });
    }
    const cases = await runRetrievalCases(deps, scope.caseIds);
    const connection = retrievalConnectionIdentity(deps.settings.current);
    const scopedCases = scope.caseIds.flatMap((id) => {
      const item = deps.retrievalTests.book.get(id);
      return item ? [item] : [];
    });
    const built = buildRegressionReports({
      cases: scopedCases,
      baselines: deps.baselines.list(),
      connection,
    });
    await deps.baselines.remember(built.remembered);
    const view = presentRetrievalSuite({
      scope,
      cases: scopedCases,
      reports: built.reports,
      summary: built.summary,
      exportedAt: new Date().toISOString(),
    });
    return c.json({ cases, ...view });
  });

  app.get("/api/retrieval-tests/regression", async (c) => {
    const connection = retrievalConnectionIdentity(deps.settings.current);
    const built = buildRegressionReports({
      cases: deps.retrievalTests.book.list(),
      baselines: deps.baselines.list(),
      connection,
    });
    await deps.baselines.remember(built.remembered);
    return c.json({
      connection,
      reports: built.reports.map((item) => presentRegressionReport(item)),
      summary: built.summary,
    });
  });

  app.post("/api/retrieval-tests/:id/baseline", async (c) => {
    const item = deps.retrievalTests.book.get(c.req.param("id"));
    if (!item) return c.json({ error: "没有这条检索用例" }, 404);
    const connection = retrievalConnectionIdentity(deps.settings.current);
    const baseline = baselineFromRun({
      item,
      connection,
      savedAt: new Date().toISOString(),
      id: crypto.randomUUID(),
    });
    const saved = presentRetrievalBaseline(await deps.baselines.save(baseline));
    deps.logs.push("检索测试", true, `保存检索基线，项目 ${saved.scope.project}，分组 ${saved.scope.groupId}`);
    return c.json({ baseline: saved });
  });

  app.patch("/api/retrieval-tests/:id", async (c) => {
    const body = await readObject(c);
    const id = c.req.param("id");
    if (deps.retrievalTests.book.get(id) == null) {
      return c.json({ error: "没有这条检索用例" }, 404);
    }
    let saved: RetrievalCase | null = null;
    if ("topK" in body) saved = await deps.retrievalTests.setTopK(id, Number(body.topK));
    if ("checkedAt" in body) saved = await deps.retrievalTests.setCheckedAt(id, checkedAtField(body.checkedAt));
    if (!saved) return c.json({ error: "没有要修改的字段" }, 400);
    deps.logs.push("检索测试", true, "更新了验收用例");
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

export async function runRetrievalCases(deps: RetrievalRouteDeps, ids?: readonly string[]) {
  const target = ids ?? deps.retrievalTests.book.list().map((item) => item.id);
  let failed = 0;
  for (const id of target) {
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
  const prefix = ids ? `分组内重跑 ${target.length} 条` : `重跑 ${target.length} 条`;
  deps.logs.push("检索测试", failed === 0, `${prefix}${failed ? `，${failed} 条请求失败` : ""}`);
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

function checkedAtField(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new SettingsError("核对时间无法解析");
  return value;
}

function seedsOf(value: unknown): Array<{ uuid: string; fact?: string; name?: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [{ uuid: item }];
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    return [
      {
        uuid: typeof record.uuid === "string" ? record.uuid : "",
        fact: typeof record.fact === "string" ? record.fact : undefined,
        name: typeof record.name === "string" ? record.name : undefined,
      },
    ];
  });
}
