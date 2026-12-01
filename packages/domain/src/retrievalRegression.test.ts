import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import { RetrievalBook } from "./retrieval.js";
import {
  baselineFromRun,
  buildRegressionReports,
  compareRetrievalBaseline,
  foreignFactOwners,
  parseRetrievalBaselines,
  presentRetrievalBaseline,
  retrievalConnectionIdentity,
  retrievalProjectName,
  type RetrievalBaseline,
  type RetrievalConnectionIdentity,
} from "./retrievalRegression.js";
import type { RetrievalCase, RetrievalReturnedFact } from "./retrieval.js";

const CONNECTION: RetrievalConnectionIdentity = {
  mode: "sample",
  endpoint: "http://127.0.0.1:8765/mcp",
};
const AT = "2026-03-15T04:00:00.000Z";

function fact(uuid: string, valid: string | null, invalid: string | null): RetrievalReturnedFact {
  return {
    uuid,
    fact: "不应保存的事实正文",
    name: "不应保存的关系名",
    valid_at: valid,
    invalid_at: invalid,
    episodes: ["来源原文不该进基线"],
  };
}

function runCase(
  facts: RetrievalReturnedFact[],
  patch?: { query?: string; title?: string; groupId?: string; topK?: number; checkedAt?: string | null; excludes?: string[] },
): RetrievalCase {
  const book = new RetrievalBook(() => new Date(AT));
  const created = book.createCase({
    title: patch?.title ?? "北窗项目",
    query: patch?.query ?? "北窗的负责人",
    groupId: patch?.groupId ?? "main",
    topK: patch?.topK ?? 5,
    checkedAt: patch && "checkedAt" in patch ? patch.checkedAt : AT,
    includes: [{ uuid: "former" }],
    excludes: (patch?.excludes ?? ["later"]).map((uuid) => ({ uuid })),
  });
  return book.applySuccess(created.id, facts);
}

function saved(item: RetrievalCase, id = "baseline-1"): RetrievalBaseline {
  return baselineFromRun({ item, connection: CONNECTION, savedAt: AT, id });
}

describe("检索回归基线", () => {
  it("验收样例沿用项目名，连接标识去掉查询串和用户信息", () => {
    expect(retrievalProjectName({ title: "随便", query: "验收同名项目" })).toBe("同名项目");
    expect(retrievalProjectName({ title: "交接项目 · 3 月", query: "别的查询" })).toBe("交接项目");
    expect(retrievalProjectName({ title: "", query: "实验室" })).toBe("未命名项目");
    expect(retrievalConnectionIdentity({ mode: "sample", mcpUrl: "http://127.0.0.1:8765/mcp/?token=sk-abcdef123456" })).toEqual(CONNECTION);
    expect(() => retrievalConnectionIdentity({ mode: "live", mcpUrl: "http://user:secret@127.0.0.1:8765/mcp" })).toThrow(SettingsError);
  });

  it("只保存结果元数据，读回时丢掉正文、来源和密钥字段", () => {
    const item = runCase([
      fact("former", "2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z"),
      fact("later", "2026-06-01T00:00:00.000Z", null),
    ]);
    const baseline = saved(item);
    expect(baseline.requiredEvidence).toEqual(["former"]);
    expect(baseline.requiredAbsences).toEqual(["later"]);
    expect(baseline.raw.map((factMeta) => factMeta.phase)).toEqual(["current", "pending"]);
    const dumped = JSON.stringify(baseline);
    expect(dumped).not.toContain("不应保存");
    expect(dumped).not.toContain("来源原文");

    const parsed = parseRetrievalBaselines({
      version: 1,
      baselines: [
        {
          ...baseline,
          token: "sk-abcdef123456",
          password: "hidden",
          raw: [{ ...baseline.raw[0], fact: "不应保存的事实正文", episodes: ["来源原文"], token: "sk-abcdef123456" }],
        },
      ],
    });
    const safe = JSON.stringify(parsed.map(presentRetrievalBaseline));
    expect(safe).not.toContain("不应保存");
    expect(safe).not.toContain("来源原文");
    expect(safe).not.toContain("sk-abcdef");
    expect(safe).not.toContain("password");
    expect(parsed[0]?.raw[0]).toEqual(baseline.raw[0]);
  });

  it("必要证据丢失、决策层事实失效或排名下降算回退，下一次对齐则恢复", () => {
    const item = runCase([
      fact("former", "2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z"),
      fact("later", "2026-06-01T00:00:00.000Z", null),
    ]);
    const baseline = saved(item);
    const expired = runCase([
      fact("former", "2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"),
      fact("later", "2026-06-01T00:00:00.000Z", null),
    ]);
    expired.id = item.id;
    const report = compareRetrievalBaseline({
      baseline,
      item: expired,
      connection: CONNECTION,
      foreign: new Map(),
    });
    expect(report.status).toBe("regression");
    expect(report.regressed).toBe(true);
    expect(report.requiredEvidence.lost).toEqual(["former"]);
    expect(report.activity.changed).toEqual([{ uuid: "former", from: "current", to: "expired" }]);
    expect(report.activity.baseline.current).toBe(1);
    expect(report.activity.current.expired).toBe(1);

    const dropped = runCase([fact("later", "2026-06-01T00:00:00.000Z", null)]);
    dropped.id = item.id;
    const missing = compareRetrievalBaseline({
      baseline,
      item: dropped,
      connection: CONNECTION,
      foreign: new Map(),
    });
    expect(missing.ranking.find((row) => row.uuid === "former")?.direction).toBe("dropped");
    expect(missing.status).toBe("regression");

    const again = runCase([
      fact("former", "2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z"),
      fact("later", "2026-06-01T00:00:00.000Z", null),
    ]);
    again.id = item.id;
    const recovered = compareRetrievalBaseline({
      baseline: { ...baseline, priorStatus: "regression" },
      item: again,
      connection: CONNECTION,
      foreign: new Map(),
    });
    expect(recovered.status).toBe("recovered");
    expect(recovered.regressed).toBe(false);
    expect(recovered.requiredEvidence.held).toEqual(["former"]);
  });

  it("基线只对照同一连接、同一项目、同一分组", () => {
    const item = runCase([fact("former", "2026-01-01T00:00:00.000Z", null)]);
    const baseline = saved(item);
    const otherGroup = compareRetrievalBaseline({
      baseline: { ...baseline, scope: { ...baseline.scope, groupId: "field" } },
      item,
      connection: CONNECTION,
      foreign: new Map([["former", "field"]]),
    });
    expect(otherGroup.status).toBe("isolated");
    expect(otherGroup.regressed).toBe(false);
    expect(otherGroup.ranking).toEqual([]);
    expect(otherGroup.crossGroup).toEqual([]);
    expect(otherGroup.otherScope?.groupId).toBe("field");

    const otherConnection = compareRetrievalBaseline({
      baseline,
      item,
      connection: { mode: "live", endpoint: CONNECTION.endpoint },
      foreign: new Map(),
    });
    expect(otherConnection.status).toBe("isolated");

    const otherProject = runCase([fact("former", "2026-01-01T00:00:00.000Z", null)], { title: "南窗项目", query: "南窗" });
    otherProject.id = item.id;
    const isolatedProject = compareRetrievalBaseline({
      baseline,
      item: otherProject,
      connection: CONNECTION,
      foreign: new Map(),
    });
    expect(isolatedProject.status).toBe("isolated");
    expect(isolatedProject.project).toBe("南窗项目");
  });

  it("请求失败不算回退，配置变化单独标成漂移", () => {
    const item = runCase([fact("former", "2026-01-01T00:00:00.000Z", null)]);
    const baseline = saved(item);
    const failed: RetrievalCase = {
      ...item,
      lastError: "超时",
      expectations: item.expectations.map((exp) => ({ ...exp, outcome: "failed", decisionOutcome: "failed", rank: null, decisionRank: null })),
    };
    const partial = compareRetrievalBaseline({ baseline, item: failed, connection: CONNECTION, foreign: new Map() });
    expect(partial.status).toBe("partial");
    expect(partial.regressed).toBe(false);
    expect(partial.requiredEvidence.lost).toEqual([]);

    const drifted = runCase([fact("former", "2026-01-01T00:00:00.000Z", null)], { topK: 2 });
    drifted.id = item.id;
    const drift = compareRetrievalBaseline({ baseline, item: drifted, connection: CONNECTION, foreign: new Map() });
    expect(drift.status).toBe("drift");
    expect(drift.drift).toEqual(["topK"]);
    expect(drift.regressed).toBe(false);
  });

  it("别的分组基线里的事实出现在本组 Top K 里算跨组误召回", () => {
    const main = runCase([fact("former", "2026-01-01T00:00:00.000Z", null)]);
    const field = runCase([fact("foreign", "2026-01-01T00:00:00.000Z", null)], {
      title: "北窗项目",
      query: "北窗的负责人",
      groupId: "field",
      excludes: [],
    });
    const mainBaseline = saved(main, "base-main");
    const fieldBaseline = saved(field, "base-field");
    const leaked = runCase([
      fact("former", "2026-01-01T00:00:00.000Z", null),
      fact("foreign", "2026-01-01T00:00:00.000Z", null),
    ]);
    leaked.id = main.id;
    const foreign = foreignFactOwners([mainBaseline, fieldBaseline], mainBaseline.scope);
    expect(foreign.get("foreign")).toBe("field");
    expect(foreign.has("former")).toBe(false);
    const report = compareRetrievalBaseline({
      baseline: mainBaseline,
      item: leaked,
      connection: CONNECTION,
      foreign,
    });
    expect(report.crossGroup).toEqual([{ uuid: "foreign", groupId: "field" }]);
    expect(report.status).toBe("regression");
  });

  it("整组里有没跑完的用例时，总结是部分失败，已经跑完的回退仍然计数", () => {
    const passed = runCase([fact("former", "2026-01-01T00:00:00.000Z", null)]);
    const baseline = saved(passed);
    const lost = runCase([fact("other", "2026-01-01T00:00:00.000Z", null)]);
    lost.id = passed.id;
    const failed: RetrievalCase = {
      ...passed,
      id: "other-case",
      expectations: passed.expectations.map((exp) => ({ ...exp, outcome: "failed", decisionOutcome: "failed" })),
    };
    const built = buildRegressionReports({
      cases: [lost, failed],
      baselines: [baseline, { ...baseline, id: "baseline-2", caseId: failed.id }],
      connection: CONNECTION,
    });
    expect(built.reports.map((report) => report.status)).toEqual(["regression", "partial"]);
    expect(built.summary.status).toBe("partial");
    expect(built.summary.regression).toBe(1);
    expect(built.summary.partial).toBe(1);
    expect(built.remembered).toEqual([{ id: baseline.id, status: "regression" }]);
  });
});
