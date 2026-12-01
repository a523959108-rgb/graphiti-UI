import { normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { redact, stripSensitive } from "./redact.js";
import {
  presentRetrievalCase,
  retrievalVerdict,
  type RetrievalCase,
  type RetrievalExpectationRole,
  type RetrievalOutcome,
  type RetrievalVerdict,
} from "./retrieval.js";
import {
  presentRegressionReport,
  type RegressionReport,
  type RegressionSuiteSummary,
} from "./retrievalRegression.js";

export type RetrievalSuiteMode = "all" | "group" | "cases" | "empty";

export interface RetrievalSuiteScope {
  mode: RetrievalSuiteMode;
  /** 按分组运行时才有。重跑全部时是 null。 */
  groupId: string | null;
  caseIds: string[];
}

export interface RetrievalSuiteDownloadCase {
  id: string;
  groupId: string;
  query: string;
  title: string;
  topK: number;
  checkedAt: string | null;
  lastRanAt: string | null;
  lastError: string | null;
  verdict: RetrievalVerdict;
  expectations: Array<{
    uuid: string;
    role: RetrievalExpectationRole;
    outcome: RetrievalOutcome | null;
    rank: number | null;
    previousRank: number | null;
    decisionOutcome: RetrievalOutcome | null;
    decisionRank: number | null;
  }>;
  raw: Array<{ uuid: string; rank: number }>;
  decision: Array<{ uuid: string; rank: number }>;
}

/** 浏览器另存的结果。没有事实正文、关系名、来源原文或凭证。 */
export interface RetrievalSuiteDownload {
  version: 1;
  exportedAt: string;
  scope: {
    mode: Exclude<RetrievalSuiteMode, "all">;
    groupId: string;
    caseIds: string[];
  };
  summary: RegressionSuiteSummary;
  cases: RetrievalSuiteDownloadCase[];
  reports: RegressionReport[];
}

export interface RetrievalSuiteView {
  scope: RetrievalSuiteDownload["scope"];
  scoped: RetrievalCase[];
  reports: RegressionReport[];
  summary: RegressionSuiteSummary;
  download: RetrievalSuiteDownload;
}

const RUN_LIMIT = 80;

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function hasOwn(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

/**
 * 决定这次要跑哪些用例。
 * 请求里没有 groupId 和 caseIds 时重跑全部，现有调用不用改。
 * 指定分组后，编号必须属于该分组；对不上就整次拒绝，一条都不跑。
 * 分组里没有用例，或 caseIds 是空数组，是空范围。
 */
export function selectRetrievalSuite(
  cases: readonly RetrievalCase[],
  body: Record<string, unknown> | null | undefined,
): RetrievalSuiteScope {
  const request = body ?? {};
  const hasGroup = hasOwn(request, "groupId");
  const hasIds = hasOwn(request, "caseIds");
  if (!hasGroup && !hasIds) {
    return { mode: "all", groupId: null, caseIds: cases.map((item) => item.id) };
  }
  if (!hasGroup || typeof request.groupId !== "string" || !request.groupId.trim()) {
    throw new SettingsError("按范围运行要指定分组");
  }
  const groupId = normalizeGroupId(request.groupId);
  assertClean(groupId, "分组");
  const inGroup = cases.filter((item) => item.groupId === groupId);
  if (!hasIds || request.caseIds == null) {
    return {
      mode: inGroup.length === 0 ? "empty" : "group",
      groupId,
      caseIds: inGroup.map((item) => item.id),
    };
  }
  if (!Array.isArray(request.caseIds)) throw new SettingsError("用例编号必须是列表");
  if (request.caseIds.length > RUN_LIMIT) throw new SettingsError("一次运行的用例过多");
  if (request.caseIds.length === 0) return { mode: "empty", groupId, caseIds: [] };

  const wanted = new Set<string>();
  for (const raw of request.caseIds) {
    if (typeof raw !== "string") throw new SettingsError("用例编号不合法");
    const id = raw.trim();
    if (!id || id.length > 80) throw new SettingsError("用例编号不合法");
    assertClean(id, "用例编号");
    const item = cases.find((candidate) => candidate.id === id);
    if (!item || item.groupId !== groupId) throw new SettingsError(`用例 ${id} 不在分组 ${groupId}`);
    wanted.add(id);
  }
  return {
    mode: "cases",
    groupId,
    caseIds: inGroup.map((item) => item.id).filter((id) => wanted.has(id)),
  };
}

function downloadCase(item: RetrievalCase): RetrievalSuiteDownloadCase {
  return {
    id: item.id,
    groupId: item.groupId,
    query: item.query,
    title: item.title,
    topK: item.topK,
    checkedAt: item.checkedAt,
    lastRanAt: item.lastRanAt,
    lastError: item.lastError,
    verdict: retrievalVerdict(item),
    expectations: item.expectations.map((exp) => ({
      uuid: exp.uuid,
      role: exp.role,
      outcome: exp.outcome,
      rank: exp.rank,
      previousRank: exp.previousRank,
      decisionOutcome: exp.decisionOutcome,
      decisionRank: exp.decisionRank,
    })),
    raw: (item.lastRun?.raw ?? []).map((fact) => ({ uuid: fact.uuid, rank: fact.rank })),
    decision: (item.lastRun?.decision ?? []).map((fact) => ({ uuid: fact.uuid, rank: fact.rank })),
  };
}

export function retrievalSuiteDownload(input: {
  exportedAt: string;
  scope: RetrievalSuiteDownload["scope"];
  cases: RetrievalCase[];
  reports: RegressionReport[];
  summary: RegressionSuiteSummary;
}): RetrievalSuiteDownload {
  const byId = new Map(input.cases.map((item) => [item.id, item]));
  const download: RetrievalSuiteDownload = {
    version: 1,
    exportedAt: input.exportedAt,
    scope: {
      mode: input.scope.mode,
      groupId: input.scope.groupId,
      caseIds: [...input.scope.caseIds],
    },
    summary: { ...input.summary },
    cases: input.scope.caseIds.flatMap((id) => {
      const item = byId.get(id);
      return item ? [downloadCase(item)] : [];
    }),
    reports: input.reports.map((report) => presentRegressionReport(report)),
  };
  return stripSensitive(download) as RetrievalSuiteDownload;
}

/** 页面上的范围结果仍保留事实原文。download 是去掉正文后的那一份。 */
export function presentRetrievalSuite(input: {
  scope: RetrievalSuiteScope;
  cases: RetrievalCase[];
  reports: RegressionReport[];
  summary: RegressionSuiteSummary;
  exportedAt: string;
}): RetrievalSuiteView {
  if (input.scope.mode === "all" || input.scope.groupId == null) {
    throw new SettingsError("只有按分组的运行结果可以导出");
  }
  const scope = {
    mode: input.scope.mode,
    groupId: input.scope.groupId,
    caseIds: [...input.scope.caseIds],
  };
  const byId = new Map(input.cases.map((item) => [item.id, item]));
  const scoped = scope.caseIds.flatMap((id) => {
    const item = byId.get(id);
    return item ? [presentRetrievalCase(item)] : [];
  });
  const reports = input.reports.map((report) => presentRegressionReport(report));
  return {
    scope,
    scoped,
    reports,
    summary: input.summary,
    download: retrievalSuiteDownload({
      exportedAt: input.exportedAt,
      scope,
      cases: scope.caseIds.flatMap((id) => {
        const item = byId.get(id);
        return item ? [item] : [];
      }),
      reports,
      summary: input.summary,
    }),
  };
}
