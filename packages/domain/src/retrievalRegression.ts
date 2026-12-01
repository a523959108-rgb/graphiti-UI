import { normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { normalizeMcpUrl } from "./loopback.js";
import { redact, stripSensitive } from "./redact.js";
import {
  SAMPLE_ACCEPTANCE_ALIAS_QUERY,
  SAMPLE_ACCEPTANCE_HANDOFF_QUERY,
  SAMPLE_ACCEPTANCE_OVERLAP_QUERY,
} from "./sample.js";
import { temporalPhase, type TemporalPhase } from "./temporal.js";
import type { ConsoleMode } from "./types.js";
import type { RetrievalCase, RetrievalExpectationRole, RetrievalFactView, RetrievalOutcome, RetrievalRunView } from "./retrieval.js";

export type RegressionStatus =
  | "match"
  | "regression"
  | "recovered"
  | "partial"
  | "isolated"
  | "drift"
  | "none"
  | "waiting";

/** 会写回基线、用来判断下一次是「已回到基线」还是普通一致。 */
export type RegressionMemory = "match" | "regression" | "recovered" | "drift";

export type RegressionDrift = "query" | "topK" | "checkedAt";
export type RankDirection = "same" | "up" | "down" | "dropped" | "entered";

export const REGRESSION_STATUS_LABEL: Record<RegressionStatus, string> = {
  match: "与基线一致",
  regression: "相对基线回退",
  recovered: "已回到基线",
  partial: "这次没有跑完",
  isolated: "基线不在当前范围",
  drift: "配置与基线不一致",
  none: "还没有基线",
  waiting: "已有基线，尚未重跑",
};

export const REGRESSION_DRIFT_LABEL: Record<RegressionDrift, string> = {
  query: "查询词",
  topK: "Top K",
  checkedAt: "核对时间",
};

export const RANK_DIRECTION_LABEL: Record<RankDirection, string> = {
  same: "排名未变",
  up: "排名上升",
  down: "排名下降",
  dropped: "跌出 Top K",
  entered: "新进入 Top K",
};

export interface RetrievalConnectionIdentity {
  mode: ConsoleMode;
  /** 规范化后的回环地址，不带查询串、用户名或密码。 */
  endpoint: string;
}

export interface RetrievalScope {
  connection: RetrievalConnectionIdentity;
  project: string;
  groupId: string;
}

/** 结果元数据。不包含事实正文、关系名或来源原文。 */
export interface RetrievalFactMeta {
  uuid: string;
  rank: number;
  phase: TemporalPhase;
  groupId: string;
}

export interface RetrievalExpectationMeta {
  uuid: string;
  role: RetrievalExpectationRole;
  decisionOutcome: RetrievalOutcome;
  decisionRank: number | null;
  rank: number | null;
}

export interface RetrievalBaseline {
  id: string;
  caseId: string;
  savedAt: string;
  scope: RetrievalScope;
  query: string;
  topK: number;
  checkedAt: string | null;
  requiredEvidence: string[];
  requiredAbsences: string[];
  expectations: RetrievalExpectationMeta[];
  raw: RetrievalFactMeta[];
  decision: RetrievalFactMeta[];
  priorStatus: RegressionMemory | null;
}

export interface PhaseCounts {
  current: number;
  expired: number;
  pending: number;
}

export interface RegressionReport {
  caseId: string;
  status: RegressionStatus;
  regressed: boolean;
  baselineId: string | null;
  savedAt: string | null;
  project: string;
  groupId: string;
  drift: RegressionDrift[];
  requiredEvidence: { held: string[]; lost: string[]; unexpected: string[] };
  activity: {
    baseline: PhaseCounts;
    current: PhaseCounts;
    changed: Array<{ uuid: string; from: TemporalPhase; to: TemporalPhase }>;
  };
  ranking: Array<{ uuid: string; baselineRank: number | null; rank: number | null; direction: RankDirection }>;
  crossGroup: Array<{ uuid: string; groupId: string }>;
  otherScope: RetrievalScope | null;
}

export interface RegressionSuiteSummary {
  status: RegressionStatus;
  total: number;
  match: number;
  regression: number;
  recovered: number;
  partial: number;
  isolated: number;
  drift: number;
  none: number;
  waiting: number;
}

const BASELINE_LIMIT = 80;

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SettingsError(`${field} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

/** 连接标识只保留模式和规范化回环地址。查询串和用户信息都去掉。 */
export function retrievalConnectionIdentity(input: { mode: ConsoleMode; mcpUrl: string }): RetrievalConnectionIdentity {
  if (input.mode !== "live" && input.mode !== "sample") throw new SettingsError("连接模式无法识别");
  let canonical: string;
  try {
    canonical = normalizeMcpUrl(input.mcpUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP 地址不合法";
    throw new SettingsError(message);
  }
  const url = new URL(canonical);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  const endpoint = url.toString();
  assertClean(endpoint, "连接标识");
  return { mode: input.mode, endpoint };
}

/** 验收样例沿用三套项目名。其余用例用标题，没有标题时归到「未命名项目」。 */
export function retrievalProjectName(item: { title: string; query: string }): string {
  if (item.query === SAMPLE_ACCEPTANCE_ALIAS_QUERY) return "同名项目";
  if (item.query === SAMPLE_ACCEPTANCE_HANDOFF_QUERY) return "交接项目";
  if (item.query === SAMPLE_ACCEPTANCE_OVERLAP_QUERY) return "重叠项目";
  const title = item.title.trim();
  if (!title) return "未命名项目";
  const head = title.split("·")[0]?.trim() || title;
  return head.slice(0, 80);
}

export function retrievalScopeOf(item: Pick<RetrievalCase, "title" | "query" | "groupId">, connection: RetrievalConnectionIdentity): RetrievalScope {
  const project = retrievalProjectName(item);
  assertClean(project, "项目");
  return { connection, project, groupId: item.groupId };
}

function sameConnection(left: RetrievalConnectionIdentity, right: RetrievalConnectionIdentity): boolean {
  return left.mode === right.mode && left.endpoint === right.endpoint;
}

function sameScope(left: RetrievalScope, right: RetrievalScope): boolean {
  return sameConnection(left.connection, right.connection) && left.project === right.project && left.groupId === right.groupId;
}

function requestFailed(item: RetrievalCase): boolean {
  return item.expectations.some((exp) => exp.outcome === "failed" || exp.decisionOutcome === "failed");
}

function instantOf(item: RetrievalCase, run: RetrievalRunView): Date {
  const raw = item.checkedAt ?? run.checkedAt ?? run.ranAt;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? new Date(run.ranAt) : new Date(time);
}

function metaOf(fact: RetrievalFactView, groupId: string, at: Date): RetrievalFactMeta {
  return {
    uuid: fact.uuid,
    rank: fact.rank,
    phase: temporalPhase(fact.validAt, fact.invalidAt, at),
    groupId,
  };
}

function emptyCounts(): PhaseCounts {
  return { current: 0, expired: 0, pending: 0 };
}

function countPhases(facts: RetrievalFactMeta[]): PhaseCounts {
  const counts = emptyCounts();
  for (const fact of facts) counts[fact.phase] += 1;
  return counts;
}

function currentMetas(item: RetrievalCase): { raw: RetrievalFactMeta[]; decision: RetrievalFactMeta[] } {
  const run = item.lastRun;
  if (!run) return { raw: [], decision: [] };
  const at = instantOf(item, run);
  return {
    raw: run.raw.map((fact) => metaOf(fact, item.groupId, at)),
    decision: run.decision.map((fact) => metaOf(fact, item.groupId, at)),
  };
}

function blankReport(item: RetrievalCase, connection: RetrievalConnectionIdentity, status: RegressionStatus): RegressionReport {
  const scope = retrievalScopeOf(item, connection);
  return {
    caseId: item.id,
    status,
    regressed: false,
    baselineId: null,
    savedAt: null,
    project: scope.project,
    groupId: scope.groupId,
    drift: [],
    requiredEvidence: { held: [], lost: [], unexpected: [] },
    activity: { baseline: emptyCounts(), current: emptyCounts(), changed: [] },
    ranking: [],
    crossGroup: [],
    otherScope: null,
  };
}

/** 从一次已经跑完的结果冻结基线。事实正文和来源原文不会进入结果。 */
export function baselineFromRun(input: {
  item: RetrievalCase;
  connection: RetrievalConnectionIdentity;
  savedAt: string;
  id: string;
}): RetrievalBaseline {
  const { item } = input;
  const run = item.lastRun;
  if (!run || requestFailed(item)) throw new SettingsError("这次运行没有完成，不能存成基线");
  const scope = retrievalScopeOf(item, input.connection);
  assertClean(item.query, "查询词");
  const at = instantOf(item, run);
  const expectations: RetrievalExpectationMeta[] = run.expectations.map((exp) => ({
    uuid: exp.uuid,
    role: exp.role,
    decisionOutcome: exp.decisionOutcome,
    decisionRank: exp.decisionRank,
    rank: exp.rank,
  }));
  return {
    id: input.id,
    caseId: item.id,
    savedAt: input.savedAt,
    scope,
    query: item.query,
    topK: item.topK,
    checkedAt: item.checkedAt,
    requiredEvidence: expectations.filter((exp) => exp.role === "include" && exp.decisionOutcome === "hit").map((exp) => exp.uuid),
    requiredAbsences: expectations.filter((exp) => exp.role === "exclude" && exp.decisionOutcome === "clear").map((exp) => exp.uuid),
    expectations,
    raw: run.raw.map((fact) => metaOf(fact, item.groupId, at)),
    decision: run.decision.map((fact) => metaOf(fact, item.groupId, at)),
    priorStatus: null,
  };
}

function driftOf(baseline: RetrievalBaseline, item: RetrievalCase): RegressionDrift[] {
  const drift: RegressionDrift[] = [];
  if (baseline.query !== item.query) drift.push("query");
  if (baseline.topK !== item.topK) drift.push("topK");
  if ((baseline.checkedAt ?? null) !== (item.checkedAt ?? null)) drift.push("checkedAt");
  return drift;
}

function direction(baselineRank: number | null, rank: number | null): RankDirection {
  if (baselineRank == null && rank == null) return "same";
  if (baselineRank == null) return "entered";
  if (rank == null) return "dropped";
  if (rank < baselineRank) return "up";
  if (rank > baselineRank) return "down";
  return "same";
}

/** 同一连接、同一项目里，别的分组基线认领的 UUID。本组基线认领过的不算跨组。 */
export function foreignFactOwners(baselines: RetrievalBaseline[], scope: RetrievalScope): Map<string, string> {
  const own = new Set<string>();
  const foreign = new Map<string, string>();
  for (const baseline of baselines) {
    if (!sameConnection(baseline.scope.connection, scope.connection) || baseline.scope.project !== scope.project) continue;
    if (baseline.scope.groupId !== scope.groupId) continue;
    for (const fact of baseline.raw) own.add(fact.uuid);
  }
  for (const baseline of baselines) {
    if (!sameConnection(baseline.scope.connection, scope.connection) || baseline.scope.project !== scope.project) continue;
    if (baseline.scope.groupId === scope.groupId) continue;
    for (const fact of baseline.raw) {
      if (own.has(fact.uuid) || foreign.has(fact.uuid)) continue;
      foreign.set(fact.uuid, baseline.scope.groupId);
    }
  }
  return foreign;
}

export function compareRetrievalBaseline(input: {
  baseline: RetrievalBaseline | null;
  item: RetrievalCase;
  connection: RetrievalConnectionIdentity;
  foreign: ReadonlyMap<string, string>;
}): RegressionReport {
  const scope = retrievalScopeOf(input.item, input.connection);
  if (!input.baseline) return blankReport(input.item, input.connection, "none");
  if (!sameScope(input.baseline.scope, scope)) {
    const report = blankReport(input.item, input.connection, "isolated");
    report.baselineId = input.baseline.id;
    report.savedAt = input.baseline.savedAt;
    report.otherScope = input.baseline.scope;
    return report;
  }

  const drift = driftOf(input.baseline, input.item);
  if (requestFailed(input.item)) {
    const report = blankReport(input.item, input.connection, "partial");
    report.baselineId = input.baseline.id;
    report.savedAt = input.baseline.savedAt;
    report.drift = drift;
    return report;
  }
  if (!input.item.lastRun) {
    const report = blankReport(input.item, input.connection, "waiting");
    report.baselineId = input.baseline.id;
    report.savedAt = input.baseline.savedAt;
    report.drift = drift;
    return report;
  }

  const current = currentMetas(input.item);
  const decisionIds = new Set(input.baseline.decision.map((fact) => fact.uuid));
  const held: string[] = [];
  const lost: string[] = [];
  for (const uuid of input.baseline.requiredEvidence) {
    if (current.decision.some((fact) => fact.uuid === uuid)) held.push(uuid);
    else lost.push(uuid);
  }
  const unexpected = input.baseline.requiredAbsences.filter((uuid) => current.decision.some((fact) => fact.uuid === uuid));

  const currentByUuid = new Map(current.raw.map((fact) => [fact.uuid, fact]));
  const changed: Array<{ uuid: string; from: TemporalPhase; to: TemporalPhase }> = [];
  for (const fact of input.baseline.raw) {
    const next = currentByUuid.get(fact.uuid);
    if (!next || next.phase === fact.phase) continue;
    changed.push({ uuid: fact.uuid, from: fact.phase, to: next.phase });
  }
  const activityRegressed = changed.some(
    (item) => decisionIds.has(item.uuid) && item.from === "current" && item.to !== "current",
  );

  const baselineRanks = new Map(input.baseline.raw.map((fact) => [fact.uuid, fact.rank]));
  const ranking: RegressionReport["ranking"] = [];
  for (const fact of input.baseline.raw) {
    const rank = currentByUuid.get(fact.uuid)?.rank ?? null;
    ranking.push({ uuid: fact.uuid, baselineRank: fact.rank, rank, direction: direction(fact.rank, rank) });
  }
  for (const fact of current.raw) {
    if (baselineRanks.has(fact.uuid)) continue;
    ranking.push({ uuid: fact.uuid, baselineRank: null, rank: fact.rank, direction: "entered" });
  }
  const rankingRegressed = ranking.some(
    (item) => item.baselineRank != null && decisionIds.has(item.uuid) && (item.direction === "down" || item.direction === "dropped"),
  );

  const crossGroup = current.raw.flatMap((fact) => {
    const owner = input.foreign.get(fact.uuid);
    return owner ? [{ uuid: fact.uuid, groupId: owner }] : [];
  });

  const regressed = lost.length > 0 || unexpected.length > 0 || activityRegressed || rankingRegressed || crossGroup.length > 0;
  let status: RegressionStatus;
  if (drift.length > 0) status = "drift";
  else if (regressed) status = "regression";
  else if (input.baseline.priorStatus === "regression") status = "recovered";
  else status = "match";

  return {
    caseId: input.item.id,
    status,
    regressed,
    baselineId: input.baseline.id,
    savedAt: input.baseline.savedAt,
    project: scope.project,
    groupId: scope.groupId,
    drift,
    requiredEvidence: { held, lost, unexpected },
    activity: { baseline: countPhases(input.baseline.raw), current: countPhases(current.raw), changed },
    ranking,
    crossGroup,
    otherScope: null,
  };
}

export function buildRegressionReports(input: {
  cases: RetrievalCase[];
  baselines: RetrievalBaseline[];
  connection: RetrievalConnectionIdentity;
}): { reports: RegressionReport[]; summary: RegressionSuiteSummary; remembered: Array<{ id: string; status: RegressionMemory }> } {
  const reports = input.cases.map((item) => {
    const scope = retrievalScopeOf(item, input.connection);
    const owned = input.baselines.filter((baseline) => baseline.caseId === item.id);
    const matched = owned.find((baseline) => sameScope(baseline.scope, scope)) ?? null;
    const foreign = foreignFactOwners(input.baselines, scope);
    if (matched) {
      return compareRetrievalBaseline({ baseline: matched, item, connection: input.connection, foreign });
    }
    if (owned[0]) {
      return compareRetrievalBaseline({ baseline: owned[0], item, connection: input.connection, foreign });
    }
    return compareRetrievalBaseline({ baseline: null, item, connection: input.connection, foreign });
  });
  const summary = summarizeRegression(reports);
  const remembered = reports.flatMap((report) => {
    const status = rememberedStatus(report);
    if (!status || !report.baselineId) return [];
    const baseline = input.baselines.find((item) => item.id === report.baselineId);
    if (!baseline || baseline.priorStatus === status) return [];
    return [{ id: report.baselineId, status }];
  });
  return { reports, summary, remembered };
}

function rememberedStatus(report: RegressionReport): RegressionMemory | null {
  if (report.status === "partial" || report.status === "isolated" || report.status === "none" || report.status === "waiting") {
    return null;
  }
  if (report.regressed) return "regression";
  if (report.status === "recovered" || report.status === "drift" || report.status === "match") return report.status;
  return null;
}

export function summarizeRegression(reports: RegressionReport[]): RegressionSuiteSummary {
  const summary: RegressionSuiteSummary = {
    status: "none",
    total: reports.length,
    match: 0,
    regression: 0,
    recovered: 0,
    partial: 0,
    isolated: 0,
    drift: 0,
    none: 0,
    waiting: 0,
  };
  for (const report of reports) {
    if (report.status === "match") summary.match += 1;
    else if (report.status === "regression") summary.regression += 1;
    else if (report.status === "recovered") summary.recovered += 1;
    else if (report.status === "partial") summary.partial += 1;
    else if (report.status === "isolated") summary.isolated += 1;
    else if (report.status === "drift") summary.drift += 1;
    else if (report.status === "waiting") summary.waiting += 1;
    else summary.none += 1;
    if (report.regressed && report.status !== "regression") summary.regression += 1;
  }
  if (summary.total === 0) summary.status = "none";
  else if (summary.partial > 0) summary.status = "partial";
  else if (reports.some((report) => report.regressed)) summary.status = "regression";
  else if (summary.drift > 0) summary.status = "drift";
  else if (summary.recovered > 0) summary.status = "recovered";
  else if (summary.match > 0) summary.status = "match";
  else if (summary.isolated > 0) summary.status = "isolated";
  else if (summary.waiting > 0) summary.status = "waiting";
  return summary;
}

export function presentRetrievalBaseline(item: RetrievalBaseline): RetrievalBaseline {
  return stripSensitive(cloneBaseline(item)) as RetrievalBaseline;
}

export function presentRegressionReport(item: RegressionReport): RegressionReport {
  return stripSensitive(structuredClone(item)) as RegressionReport;
}

function cloneBaseline(item: RetrievalBaseline): RetrievalBaseline {
  return {
    ...item,
    scope: { ...item.scope, connection: { ...item.scope.connection } },
    requiredEvidence: [...item.requiredEvidence],
    requiredAbsences: [...item.requiredAbsences],
    expectations: item.expectations.map((exp) => ({ ...exp })),
    raw: item.raw.map((fact) => ({ ...fact })),
    decision: item.decision.map((fact) => ({ ...fact })),
  };
}

export function parseRetrievalBaselines(value: unknown): RetrievalBaseline[] {
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (record && "version" in record && record.version !== 1) throw new SettingsError("检索基线文件版本无法识别");
  const list = Array.isArray(value) ? value : record?.baselines;
  if (!Array.isArray(list)) throw new SettingsError("检索基线文件格式不对");
  if (list.length > BASELINE_LIMIT) throw new SettingsError("检索基线过多");
  return list.map(parseBaseline);
}

function parseBaseline(value: unknown): RetrievalBaseline {
  const record = asRecord(value, "检索基线");
  const scopeRecord = asRecord(record.scope, "基线范围");
  const connection = retrievalConnectionIdentity({
    mode: scopeRecord.connection && typeof scopeRecord.connection === "object" ? (asRecord(scopeRecord.connection, "连接").mode as ConsoleMode) : "live",
    mcpUrl: text(asRecord(scopeRecord.connection, "连接").endpoint),
  });
  const project = text(scopeRecord.project).trim();
  if (!project || project.length > 80) throw new SettingsError("项目名称不合法");
  assertClean(project, "项目");
  const groupId = normalizeGroupId(text(scopeRecord.groupId));
  assertClean(groupId, "分组");
  const query = text(record.query).trim();
  if (!query || query.length > 500) throw new SettingsError("查询词不合法");
  assertClean(query, "查询词");
  const id = text(record.id).trim();
  const caseId = text(record.caseId).trim();
  if (!id || id.length > 80 || !caseId || caseId.length > 80) throw new SettingsError("检索基线编号不合法");
  assertClean(id, "检索基线编号");
  assertClean(caseId, "检索用例编号");
  const topK = typeof record.topK === "number" ? record.topK : Number(record.topK);
  if (!Number.isInteger(topK) || topK < 1 || topK > 80) throw new SettingsError("Top K 必须是 1 到 80");
  return {
    id,
    caseId,
    savedAt: parseTime(record.savedAt, "保存时间"),
    scope: { connection, project, groupId },
    query,
    topK,
    checkedAt: parseOptionalTime(record.checkedAt),
    requiredEvidence: parseUuidList(record.requiredEvidence, "必要证据"),
    requiredAbsences: parseUuidList(record.requiredAbsences, "不应出现的证据"),
    expectations: parseExpectationMetas(record.expectations),
    raw: parseFactMetas(record.raw, groupId),
    decision: parseFactMetas(record.decision, groupId),
    priorStatus: parseMemory(record.priorStatus),
  };
}

function parseTime(value: unknown, field: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new SettingsError(`${field} 无法解析`);
  return value;
}

function parseOptionalTime(value: unknown): string | null {
  if (value == null || value === "") return null;
  return parseTime(value, "核对时间");
}

function parseUuidList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new SettingsError(`${field}无法识别`);
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim() || item.trim().length > 80) throw new SettingsError(`${field}里的 UUID 不合法`);
    const uuid = item.trim();
    assertClean(uuid, field);
    if (!ids.includes(uuid)) ids.push(uuid);
  }
  return ids;
}

function parseExpectationMetas(value: unknown): RetrievalExpectationMeta[] {
  if (!Array.isArray(value)) throw new SettingsError("基线预期无法识别");
  return value.map((item) => {
    const record = asRecord(item, "基线预期");
    const uuid = text(record.uuid).trim();
    if (!uuid || uuid.length > 80) throw new SettingsError("基线预期的 UUID 不合法");
    assertClean(uuid, "基线预期");
    const role = record.role === "exclude" ? "exclude" : record.role === "include" ? "include" : null;
    if (!role) throw new SettingsError("基线预期的角色无法识别");
    const decisionOutcome = parseOutcome(record.decisionOutcome);
    if (!decisionOutcome) throw new SettingsError("基线预期缺少决策层结果");
    return {
      uuid,
      role,
      decisionOutcome,
      decisionRank: parseRank(record.decisionRank),
      rank: parseRank(record.rank),
    };
  });
}

function parseFactMetas(value: unknown, fallbackGroup: string): RetrievalFactMeta[] {
  if (!Array.isArray(value)) throw new SettingsError("基线事实无法识别");
  const facts: RetrievalFactMeta[] = [];
  for (const item of value) {
    const record = asRecord(item, "基线事实");
    const uuid = text(record.uuid).trim();
    if (!uuid || uuid.length > 80) throw new SettingsError("基线事实的 UUID 不合法");
    assertClean(uuid, "基线事实");
    if (facts.some((fact) => fact.uuid === uuid)) continue;
    const rank = parseRank(record.rank);
    if (rank == null) throw new SettingsError("基线事实的排名必须从 1 开始");
    const phase = record.phase;
    if (phase !== "pending" && phase !== "current" && phase !== "expired") {
      throw new SettingsError("基线里的有效期状态无法识别");
    }
    const groupId = text(record.groupId).trim() ? normalizeGroupId(text(record.groupId)) : fallbackGroup;
    facts.push({ uuid, rank, phase, groupId });
  }
  return facts;
}

function parseOutcome(value: unknown): RetrievalOutcome | null {
  if (value === "hit" || value === "miss" || value === "wrong" || value === "clear" || value === "failed") return value;
  return null;
}

function parseRank(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new SettingsError("排名必须从 1 开始");
  return value;
}

function parseMemory(value: unknown): RegressionMemory | null {
  if (value == null || value === "") return null;
  if (value === "match" || value === "regression" || value === "recovered" || value === "drift") return value;
  throw new SettingsError("基线对照状态无法识别");
}

export function replaceBaseline(baselines: RetrievalBaseline[], next: RetrievalBaseline): RetrievalBaseline[] {
  if (baselines.length >= BASELINE_LIMIT && !baselines.some((item) => item.caseId === next.caseId && sameScope(item.scope, next.scope))) {
    throw new SettingsError("检索基线过多");
  }
  const kept = baselines.filter((item) => !(item.caseId === next.caseId && sameScope(item.scope, next.scope)));
  return [...kept, cloneBaseline(next)];
}

export { BASELINE_LIMIT };
