import { buildFactQuery, normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { redact, stripSensitive } from "./redact.js";
import { temporalPhase } from "./temporal.js";

export type RetrievalOutcome = "hit" | "miss" | "wrong" | "clear" | "failed";
export type RetrievalExpectationRole = "include" | "exclude";
export type RetrievalDemonstration = "pass" | "fail";
export type RetrievalVerdict = "pending" | "passed" | "failed" | "error";

export const RETRIEVAL_OUTCOME_LABEL: Record<RetrievalOutcome, string> = {
  hit: "命中",
  miss: "漏召回",
  wrong: "错误纳入",
  clear: "已排除",
  failed: "请求失败",
};

export const RETRIEVAL_VERDICT_LABEL: Record<RetrievalVerdict, string> = {
  pending: "尚未运行",
  passed: "通过",
  failed: "未通过",
  error: "请求失败",
};

/**
 * 验收看决策层，原始列表照实留下。
 * 决策层只保留核对时间上当时有效的事实。未填核对时间时，用这次运行的当前时刻。
 * expired_at 不参与。预期命中没出现是漏召回，预期排除出现了是错误纳入。
 */
export const RETRIEVAL_ACCEPTANCE_RULE =
  "原始检索是这次查询返回的 Top K，不按有效期改写顺序。决策层只留下核对时间上当时有效的事实：invalid_at 为空或晚于该时刻，且 valid_at 为空或不晚于该时刻。expired_at 不参与。未填核对时间时，决策层用这次运行的当前时刻。预期命中出现在决策层算命中，没出现算漏召回；预期排除出现在决策层算错误纳入，没出现算已排除。用例是否通过只看决策层。请求失败不改上次成功运行，也不把预期记成漏召回。";

export interface RetrievalExpectation {
  uuid: string;
  fact: string;
  name: string;
  /** 预期命中或预期排除。旧文件没有这个字段时当作预期命中。 */
  role: RetrievalExpectationRole;
  /** 原始检索的结果。还没跑过是 null。 */
  outcome: RetrievalOutcome | null;
  /** 原始列表里的 1 基排名。没出现、请求失败和还没跑过都是 null。 */
  rank: number | null;
  /**
   * 上一次请求成功时的原始排名。
   * 请求失败不写入新排名，这里保留再往前最近一次有结论的排名。
   */
  previousRank: number | null;
  /** 决策层的结果。旧文件没跑过决策层时是 null，阅读时可以回退到原始结果。 */
  decisionOutcome: RetrievalOutcome | null;
  decisionRank: number | null;
  previousDecisionRank: number | null;
}

export interface RetrievalFactView {
  uuid: string;
  fact: string;
  name: string;
  rank: number;
  validAt: string | null;
  invalidAt: string | null;
  episodes: string[];
}

export interface RetrievalExpectationSnapshot {
  uuid: string;
  role: RetrievalExpectationRole;
  outcome: RetrievalOutcome;
  rank: number | null;
  decisionOutcome: RetrievalOutcome;
  decisionRank: number | null;
}

/** 一次请求成功后留下的两层结果，用来对照。 */
export interface RetrievalRunView {
  ranAt: string;
  checkedAt: string | null;
  raw: RetrievalFactView[];
  decision: RetrievalFactView[];
  expectations: RetrievalExpectationSnapshot[];
}

export interface RetrievalCase {
  id: string;
  /** 空字符串表示从「设为预期命中」记下来的旧用例。 */
  title: string;
  query: string;
  groupId: string;
  topK: number;
  /** 可选核对时间。空表示决策层用运行当时的时刻。 */
  checkedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastRanAt: string | null;
  lastError: string | null;
  /** 样例用来标明这套是演示通过还是故意失败。用户自己的用例是 null。 */
  demonstration: RetrievalDemonstration | null;
  expectations: RetrievalExpectation[];
  lastRun: RetrievalRunView | null;
  /** 最近一次决策层通过的运行。请求失败或未通过都不会覆盖它。 */
  lastSuccess: RetrievalRunView | null;
  /** 再往前一次决策层通过的运行。 */
  previousSuccess: RetrievalRunView | null;
}

export interface RetrievalFactSeed {
  uuid: string;
  fact?: string;
  name?: string;
}

export interface ExpectFactInput {
  query: string;
  groupId: string;
  topK: number;
  uuid: string;
  fact?: string;
  name?: string;
}

export interface SaveRetrievalCaseInput {
  id?: string;
  title?: string;
  query: string;
  groupId: string;
  topK: number;
  checkedAt?: string | null;
  includes: RetrievalFactSeed[];
  excludes?: RetrievalFactSeed[];
  demonstration?: RetrievalDemonstration | null;
}

export interface RetrievalReturnedFact {
  uuid?: string;
  fact?: string;
  name?: string;
  valid_at?: string | null;
  invalid_at?: string | null;
  episodes?: unknown;
}

export interface RetrievalComparison {
  kind: "none" | "first-success" | "against-success" | "between-successes";
  current: RetrievalRunView | null;
  baseline: RetrievalRunView | null;
}

export interface RetrievalCaseGroup {
  groupId: string;
  cases: RetrievalCase[];
}

const CASE_LIMIT = 80;
const EXPECTATION_LIMIT = 40;
const EPISODE_LIMIT = 40;

function completed(outcome: RetrievalOutcome | null): boolean {
  return outcome === "hit" || outcome === "miss" || outcome === "wrong" || outcome === "clear";
}

/** 上次原始排名。请求失败没有新排名，沿用更早那次。 */
function previousRankOf(exp: RetrievalExpectation): number | null {
  if (completed(exp.outcome)) return exp.rank;
  if (exp.outcome === "failed") return exp.rank ?? exp.previousRank;
  return null;
}

function previousDecisionRankOf(exp: RetrievalExpectation): number | null {
  if (completed(exp.decisionOutcome)) return exp.decisionRank;
  if (exp.decisionOutcome === "failed") return exp.decisionRank ?? exp.previousDecisionRank;
  return null;
}

function cloneFactView(fact: RetrievalFactView): RetrievalFactView {
  return { ...fact, episodes: [...fact.episodes] };
}

function cloneRun(run: RetrievalRunView | null): RetrievalRunView | null {
  if (!run) return null;
  return {
    ...run,
    raw: run.raw.map(cloneFactView),
    decision: run.decision.map(cloneFactView),
    expectations: run.expectations.map((item) => ({ ...item })),
  };
}

function cloneExpectation(exp: RetrievalExpectation): RetrievalExpectation {
  return { ...exp };
}

function cloneCase(item: RetrievalCase): RetrievalCase {
  return {
    ...item,
    expectations: item.expectations.map(cloneExpectation),
    lastRun: cloneRun(item.lastRun),
    lastSuccess: cloneRun(item.lastSuccess),
    previousSuccess: cloneRun(item.previousSuccess),
  };
}

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function cleanDisplay(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return redact(value.trim()).slice(0, max);
}

function cleanUuid(value: unknown): string {
  if (typeof value !== "string") throw new SettingsError("事实 UUID 必须是字符串");
  const uuid = value.trim();
  if (!uuid) throw new SettingsError("事实 UUID 不能是空的");
  if (uuid.length > 80) throw new SettingsError("事实 UUID 过长");
  assertClean(uuid, "事实 UUID");
  return uuid;
}

function cleanId(value: string): string {
  const id = value.trim();
  if (!id || id.length > 80) throw new SettingsError("检索测试编号不合法");
  assertClean(id, "检索测试编号");
  return id;
}

function clampTopK(value: unknown): number {
  const limit = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(limit)) throw new SettingsError("Top K 必须是数字");
  return Math.min(80, Math.max(1, Math.round(limit)));
}

function parseTime(value: unknown, field: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new SettingsError(`${field} 无法解析`);
  }
  return value;
}

/** 空值表示不指定。能解析的时间收成 UTC 的 ISO-8601。 */
export function parseCheckedAt(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new SettingsError("核对时间无法解析");
  }
  return new Date(value).toISOString();
}

function parseRank(value: unknown, field: string): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new SettingsError(`${field} 必须是从 1 开始的排名`);
  }
  return value;
}

function parseOutcome(value: unknown): RetrievalOutcome | null {
  if (value == null) return null;
  if (value === "hit" || value === "miss" || value === "wrong" || value === "clear" || value === "failed") return value;
  throw new SettingsError("检索测试的结果无法识别");
}

function parseRequiredOutcome(value: unknown, field: string): RetrievalOutcome {
  const outcome = parseOutcome(value);
  if (!outcome) throw new SettingsError(`${field}缺少结果`);
  return outcome;
}

function parseRole(value: unknown): RetrievalExpectationRole {
  if (value == null || value === "" || value === "include") return "include";
  if (value === "exclude") return "exclude";
  throw new SettingsError("预期角色无法识别");
}

function parseDemonstration(value: unknown): RetrievalDemonstration | null {
  if (value == null || value === "") return null;
  if (value === "pass" || value === "fail") return value;
  throw new SettingsError("样例演示标记无法识别");
}

function parseTitle(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new SettingsError("用例标题必须是字符串");
  const title = value.trim();
  if (title.length > 80) throw new SettingsError("用例标题过长");
  assertClean(title, "用例标题");
  return title;
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SettingsError(`${field} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function timeOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  if (Number.isNaN(Date.parse(value))) return null;
  return value;
}

function episodeIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const uuid = redact(item.trim());
    if (!uuid || ids.includes(uuid)) continue;
    ids.push(uuid);
    if (ids.length >= EPISODE_LIMIT) break;
  }
  return ids;
}

function blankExpectation(uuid: string, fact: string, name: string, role: RetrievalExpectationRole): RetrievalExpectation {
  return {
    uuid,
    fact,
    name,
    role,
    outcome: null,
    rank: null,
    previousRank: null,
    decisionOutcome: null,
    decisionRank: null,
    previousDecisionRank: null,
  };
}

function sameKey(item: RetrievalCase, query: string, groupId: string, topK: number): boolean {
  return item.query === query && item.groupId === groupId && item.topK === topK;
}

/** 旧的「设为预期命中」仍按查询词、分组、Top K 合并。带标题、核对时间或排除项的用例各自保留。 */
function isLegacyCase(item: RetrievalCase): boolean {
  return (
    item.title === "" &&
    item.checkedAt == null &&
    item.demonstration == null &&
    item.expectations.every((exp) => exp.role === "include")
  );
}

function layerOutcome(exp: RetrievalExpectation): RetrievalOutcome | null {
  return exp.decisionOutcome ?? exp.outcome;
}

/** 通过与否只看决策层。旧文件还没有决策层结果时，回退到原始结果。 */
export function retrievalVerdict(item: Pick<RetrievalCase, "expectations">): RetrievalVerdict {
  if (item.expectations.length === 0) return "pending";
  const layers = item.expectations.map(layerOutcome);
  if (layers.some((outcome) => outcome === "failed")) return "error";
  if (layers.every((outcome) => outcome == null)) return "pending";
  if (layers.some((outcome) => outcome == null)) return "failed";
  const passed = item.expectations.every((exp) => {
    const outcome = layerOutcome(exp);
    return exp.role === "exclude" ? outcome === "clear" : outcome === "hit";
  });
  return passed ? "passed" : "failed";
}

function sameRun(left: RetrievalRunView, right: RetrievalRunView): boolean {
  return left.ranAt === right.ranAt && JSON.stringify(left.expectations) === JSON.stringify(right.expectations);
}

/** 这次结果对照最近一次决策层通过的运行。连续通过时，对照再往前一次。请求失败没有新列表。 */
export function retrievalComparison(
  item: Pick<RetrievalCase, "lastRun" | "lastSuccess" | "previousSuccess" | "expectations">,
): RetrievalComparison {
  const requestFailed = item.expectations.some((exp) => exp.outcome === "failed" || exp.decisionOutcome === "failed");
  if (requestFailed && item.lastSuccess) {
    return { kind: "against-success", current: null, baseline: item.lastSuccess };
  }
  if (item.lastRun && item.lastSuccess && !sameRun(item.lastRun, item.lastSuccess)) {
    return { kind: "against-success", current: item.lastRun, baseline: item.lastSuccess };
  }
  if (item.lastSuccess && item.previousSuccess) {
    return { kind: "between-successes", current: item.lastSuccess, baseline: item.previousSuccess };
  }
  if (item.lastSuccess) return { kind: "first-success", current: item.lastSuccess, baseline: null };
  return { kind: "none", current: item.lastRun, baseline: null };
}

/** 按分组收拢，组内保持原来的顺序。一个分组里可以有多条用例。 */
export function groupRetrievalCases(cases: RetrievalCase[]): RetrievalCaseGroup[] {
  const order: string[] = [];
  const grouped = new Map<string, RetrievalCase[]>();
  for (const item of cases) {
    const list = grouped.get(item.groupId);
    if (!list) {
      order.push(item.groupId);
      grouped.set(item.groupId, [item]);
    } else {
      list.push(item);
    }
  }
  return order.map((groupId) => ({ groupId, cases: grouped.get(groupId) ?? [] }));
}

/** 只保留声明过的字段，并脱敏展示用的原文。 */
export function presentRetrievalCase(item: RetrievalCase): RetrievalCase {
  const safe = stripSensitive(cloneCase(item));
  return safe as RetrievalCase;
}

export function parseRetrievalCases(value: unknown): RetrievalCase[] {
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (record && "version" in record && record.version !== 1) {
    throw new SettingsError("检索测试文件版本无法识别");
  }
  const list = Array.isArray(value) ? value : record?.cases;
  if (!Array.isArray(list)) throw new SettingsError("检索测试文件格式不对");
  if (list.length > CASE_LIMIT) throw new SettingsError("检索测试用例过多");
  return list.map(parseCase);
}

function parseCase(value: unknown): RetrievalCase {
  const record = asRecord(value, "检索测试用例");
  const query = text(record.query).trim();
  if (!query) throw new SettingsError("检索测试的查询词是空的");
  if (query.length > 500) throw new SettingsError("查询词过长");
  assertClean(query, "查询词");
  const groupId = normalizeGroupId(text(record.groupId));
  assertClean(groupId, "分组");
  const id = cleanId(text(record.id));
  if (!Array.isArray(record.expectations) || record.expectations.length === 0) {
    throw new SettingsError("检索测试至少要有一条预期事实");
  }
  if (record.expectations.length > EXPECTATION_LIMIT) throw new SettingsError("同一条用例的预期事实过多");
  const expectations: RetrievalExpectation[] = [];
  for (const raw of record.expectations) {
    const exp = parseExpectation(raw);
    if (expectations.some((item) => item.uuid === exp.uuid)) continue;
    expectations.push(exp);
  }
  if (expectations.length === 0) throw new SettingsError("检索测试至少要有一条预期事实");
  const lastRanAt = record.lastRanAt == null || record.lastRanAt === "" ? null : parseTime(record.lastRanAt, "重跑时间");
  const lastError =
    record.lastError == null || record.lastError === "" ? null : redact(text(record.lastError)).slice(0, 500);
  return {
    id,
    title: parseTitle(record.title),
    query,
    groupId,
    topK: clampTopK(record.topK),
    checkedAt: parseCheckedAt(record.checkedAt),
    createdAt: parseTime(record.createdAt, "创建时间"),
    updatedAt: parseTime(record.updatedAt, "更新时间"),
    lastRanAt,
    lastError,
    demonstration: parseDemonstration(record.demonstration),
    expectations,
    lastRun: parseRun(record.lastRun, "最近一次运行"),
    lastSuccess: parseRun(record.lastSuccess, "上次成功运行"),
    previousSuccess: parseRun(record.previousSuccess, "更早的成功运行"),
  };
}

function parseExpectation(value: unknown): RetrievalExpectation {
  const record = asRecord(value, "预期事实");
  return {
    uuid: cleanUuid(record.uuid),
    fact: cleanDisplay(record.fact, 500),
    name: cleanDisplay(record.name, 200),
    role: parseRole(record.role),
    outcome: parseOutcome(record.outcome),
    rank: parseRank(record.rank, "当前排名"),
    previousRank: parseRank(record.previousRank, "上次排名"),
    decisionOutcome: parseOutcome(record.decisionOutcome),
    decisionRank: parseRank(record.decisionRank, "决策层排名"),
    previousDecisionRank: parseRank(record.previousDecisionRank, "上次决策层排名"),
  };
}

function parseRun(value: unknown, field: string): RetrievalRunView | null {
  if (value == null) return null;
  const record = asRecord(value, field);
  return {
    ranAt: parseTime(record.ranAt, field),
    checkedAt: parseCheckedAt(record.checkedAt),
    raw: parseFactViews(record.raw, field),
    decision: parseFactViews(record.decision, field),
    expectations: parseSnapshots(record.expectations, field),
  };
}

function parseFactViews(value: unknown, field: string): RetrievalFactView[] {
  if (!Array.isArray(value)) throw new SettingsError(`${field}的事实列表无法识别`);
  const views: RetrievalFactView[] = [];
  for (const raw of value) {
    const record = asRecord(raw, `${field}的事实`);
    const uuid = cleanUuid(record.uuid);
    if (views.some((item) => item.uuid === uuid)) continue;
    const rank = parseRank(record.rank, `${field}的排名`);
    if (rank == null) throw new SettingsError(`${field}的排名必须是从 1 开始的排名`);
    views.push({
      uuid,
      fact: cleanDisplay(record.fact, 500),
      name: cleanDisplay(record.name, 200),
      rank,
      validAt: timeOrNull(record.validAt),
      invalidAt: timeOrNull(record.invalidAt),
      episodes: episodeIds(record.episodes),
    });
  }
  return views;
}

function parseSnapshots(value: unknown, field: string): RetrievalExpectationSnapshot[] {
  if (!Array.isArray(value)) throw new SettingsError(`${field}的预期结果无法识别`);
  return value.map((raw) => {
    const record = asRecord(raw, `${field}的预期`);
    return {
      uuid: cleanUuid(record.uuid),
      role: parseRole(record.role),
      outcome: parseRequiredOutcome(record.outcome, field),
      rank: parseRank(record.rank, `${field}的排名`),
      decisionOutcome: parseRequiredOutcome(record.decisionOutcome, field),
      decisionRank: parseRank(record.decisionRank, `${field}的决策层排名`),
    };
  });
}

function normalizeQuery(input: { query: string; groupId: string; topK: number }): {
  query: string;
  groupId: string;
  topK: number;
} {
  const query = input.query.trim();
  if (query.length > 500) throw new SettingsError("查询词过长");
  const args = buildFactQuery({ query, groupId: input.groupId, limit: input.topK });
  const storedQuery = String(args.query);
  const groupId = String(args.group_ids);
  assertClean(storedQuery, "查询词");
  assertClean(groupId, "分组");
  return { query: storedQuery, groupId, topK: Number(args.max_facts) };
}

function listedFacts(returned: RetrievalReturnedFact[], topK: number): RetrievalFactView[] {
  const views: RetrievalFactView[] = [];
  for (const fact of returned) {
    const uuid = typeof fact.uuid === "string" ? fact.uuid.trim() : "";
    if (!uuid || views.some((item) => item.uuid === uuid)) continue;
    const rank = views.length + 1;
    if (rank > topK) break;
    views.push({
      uuid,
      fact: cleanDisplay(fact.fact, 500),
      name: cleanDisplay(fact.name, 200),
      rank,
      validAt: timeOrNull(fact.valid_at),
      invalidAt: timeOrNull(fact.invalid_at),
      episodes: episodeIds(fact.episodes),
    });
  }
  return views;
}

/** 当时有效才可以拿来做那个时刻的决策。尚未生效和已失效留在原始列表里。 */
export function decisionFactViews(facts: RetrievalFactView[], at: Date): RetrievalFactView[] {
  return facts
    .filter((fact) => temporalPhase(fact.validAt, fact.invalidAt, at) === "current")
    .map((fact, index) => ({ ...fact, rank: index + 1, episodes: [...fact.episodes] }));
}

function scoreRole(
  role: RetrievalExpectationRole,
  uuid: string,
  views: RetrievalFactView[],
): { outcome: RetrievalOutcome; rank: number | null } {
  const found = views.find((item) => item.uuid === uuid);
  if (role === "exclude") return found ? { outcome: "wrong", rank: found.rank } : { outcome: "clear", rank: null };
  return found ? { outcome: "hit", rank: found.rank } : { outcome: "miss", rank: null };
}

function snapshotOf(exp: RetrievalExpectation): RetrievalExpectationSnapshot {
  return {
    uuid: exp.uuid,
    role: exp.role,
    outcome: exp.outcome ?? "miss",
    rank: exp.rank,
    decisionOutcome: exp.decisionOutcome ?? "miss",
    decisionRank: exp.decisionRank,
  };
}

function seedsOf(seeds: RetrievalFactSeed[], role: RetrievalExpectationRole, seen: Set<string>): RetrievalExpectation[] {
  const expectations: RetrievalExpectation[] = [];
  for (const seed of seeds) {
    const uuid = cleanUuid(seed.uuid);
    if (seen.has(uuid)) throw new SettingsError("同一条用例里事实 UUID 不能重复");
    seen.add(uuid);
    expectations.push(blankExpectation(uuid, cleanDisplay(seed.fact, 500), cleanDisplay(seed.name, 200), role));
  }
  return expectations;
}

export class RetrievalBook {
  private cases: RetrievalCase[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  list(): RetrievalCase[] {
    return this.cases.map(cloneCase);
  }

  get(id: string): RetrievalCase | null {
    const found = this.cases.find((item) => item.id === id);
    return found ? cloneCase(found) : null;
  }

  replaceAll(cases: RetrievalCase[]): void {
    this.cases = cases.map(cloneCase);
  }

  /** 同一查询词、分组、Top K 的旧用例合并预期 UUID。带排除项或核对时间的用例不并进来。 */
  expect(input: ExpectFactInput): RetrievalCase {
    const key = normalizeQuery(input);
    const uuid = cleanUuid(input.uuid);
    const fact = cleanDisplay(input.fact, 500);
    const name = cleanDisplay(input.name, 200);
    const stamp = this.now().toISOString();
    const existing = this.cases.find((item) => isLegacyCase(item) && sameKey(item, key.query, key.groupId, key.topK));
    if (existing) {
      const found = existing.expectations.find((item) => item.uuid === uuid);
      if (found) {
        if (!found.fact && fact) found.fact = fact;
        if (!found.name && name) found.name = name;
      } else {
        if (existing.expectations.length >= EXPECTATION_LIMIT) {
          throw new SettingsError("同一条用例的预期事实过多");
        }
        existing.expectations.push(blankExpectation(uuid, fact, name, "include"));
      }
      existing.updatedAt = stamp;
      return cloneCase(existing);
    }
    if (this.cases.length >= CASE_LIMIT) throw new SettingsError("检索测试用例过多");
    const created: RetrievalCase = {
      id: crypto.randomUUID(),
      title: "",
      query: key.query,
      groupId: key.groupId,
      topK: key.topK,
      checkedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      lastRanAt: null,
      lastError: null,
      demonstration: null,
      expectations: [blankExpectation(uuid, fact, name, "include")],
      lastRun: null,
      lastSuccess: null,
      previousSuccess: null,
    };
    this.cases.push(created);
    return cloneCase(created);
  }

  /** 新建一条验收用例。同一分组里查询词相同也不合并。 */
  createCase(input: SaveRetrievalCaseInput): RetrievalCase {
    if (this.cases.length >= CASE_LIMIT) throw new SettingsError("检索测试用例过多");
    const created = this.materialize(null, input, crypto.randomUUID());
    this.cases.push(created);
    return cloneCase(created);
  }

  /**
   * 按编号放入样例用例。已经有同一编号时覆盖内容并清掉运行结果，方便反复演示。
   * 创建时间保留。
   */
  replaceCase(input: SaveRetrievalCaseInput & { id: string }): RetrievalCase {
    const id = cleanId(input.id);
    const existing = this.cases.find((item) => item.id === id) ?? null;
    if (!existing && this.cases.length >= CASE_LIMIT) throw new SettingsError("检索测试用例过多");
    const next = this.materialize(existing, input, id);
    if (!existing) this.cases.push(next);
    return cloneCase(next);
  }

  /** 改 Top K。只有旧用例会在撞上同一查询词和分组时把预期并进去。 */
  setTopK(caseId: string, topK: number): RetrievalCase {
    const item = this.must(caseId);
    const next = clampTopK(topK);
    if (next === item.topK) return cloneCase(item);
    const stamp = this.now().toISOString();
    if (!isLegacyCase(item)) {
      item.topK = next;
      item.updatedAt = stamp;
      return cloneCase(item);
    }
    const clash = this.cases.find(
      (other) => other.id !== item.id && isLegacyCase(other) && sameKey(other, item.query, item.groupId, next),
    );
    if (!clash) {
      item.topK = next;
      item.updatedAt = stamp;
      return cloneCase(item);
    }
    for (const exp of item.expectations) {
      if (clash.expectations.some((existing) => existing.uuid === exp.uuid)) continue;
      if (clash.expectations.length >= EXPECTATION_LIMIT) throw new SettingsError("同一条用例的预期事实过多");
      clash.expectations.push(blankExpectation(exp.uuid, exp.fact, exp.name, "include"));
    }
    this.cases = this.cases.filter((other) => other.id !== item.id);
    clash.updatedAt = stamp;
    return cloneCase(clash);
  }

  setCheckedAt(caseId: string, checkedAt: string | null): RetrievalCase {
    const item = this.must(caseId);
    const next = parseCheckedAt(checkedAt);
    if (next === item.checkedAt) return cloneCase(item);
    item.checkedAt = next;
    item.updatedAt = this.now().toISOString();
    return cloneCase(item);
  }

  /** 取消一条预期。最后一条去掉时，整条用例也删掉。 */
  cancel(caseId: string, uuid: string): RetrievalCase | null {
    const item = this.must(caseId);
    const target = cleanUuid(uuid);
    if (!item.expectations.some((exp) => exp.uuid === target)) {
      throw new SettingsError("这条预期不在用例里");
    }
    item.expectations = item.expectations.filter((exp) => exp.uuid !== target);
    if (item.expectations.length === 0) {
      this.cases = this.cases.filter((other) => other.id !== item.id);
      return null;
    }
    item.updatedAt = this.now().toISOString();
    return cloneCase(item);
  }

  remove(caseId: string): boolean {
    const before = this.cases.length;
    this.cases = this.cases.filter((item) => item.id !== caseId);
    return this.cases.length !== before;
  }

  applySuccess(caseId: string, returned: RetrievalReturnedFact[]): RetrievalCase {
    const item = this.must(caseId);
    const stamp = this.now().toISOString();
    const instant = item.checkedAt ? new Date(item.checkedAt) : this.now();
    const raw = listedFacts(returned, item.topK);
    const decision = decisionFactViews(raw, instant);
    item.expectations = item.expectations.map((exp) => {
      const rawScore = scoreRole(exp.role, exp.uuid, raw);
      const decisionScore = scoreRole(exp.role, exp.uuid, decision);
      return {
        ...exp,
        outcome: rawScore.outcome,
        rank: rawScore.rank,
        previousRank: previousRankOf(exp),
        decisionOutcome: decisionScore.outcome,
        decisionRank: decisionScore.rank,
        previousDecisionRank: previousDecisionRankOf(exp),
      };
    });
    const view: RetrievalRunView = {
      ranAt: stamp,
      checkedAt: item.checkedAt,
      raw,
      decision,
      expectations: item.expectations.map(snapshotOf),
    };
    item.lastRun = view;
    item.lastError = null;
    item.lastRanAt = stamp;
    item.updatedAt = stamp;
    if (retrievalVerdict(item) === "passed") {
      item.previousSuccess = item.lastSuccess;
      item.lastSuccess = cloneRun(view);
    }
    return cloneCase(item);
  }

  /** 整条用例的预期都记成请求失败，不改上次排名，也不改上次成功运行。 */
  applyFailure(caseId: string, error: string): RetrievalCase {
    const item = this.must(caseId);
    const stamp = this.now().toISOString();
    item.expectations = item.expectations.map((exp) => ({
      ...exp,
      outcome: "failed",
      rank: null,
      previousRank: previousRankOf(exp),
      decisionOutcome: "failed",
      decisionRank: null,
      previousDecisionRank: previousDecisionRankOf(exp),
    }));
    item.lastError = redact(error).slice(0, 500) || "查询失败";
    item.lastRanAt = stamp;
    item.updatedAt = stamp;
    return cloneCase(item);
  }

  private materialize(existing: RetrievalCase | null, input: SaveRetrievalCaseInput, id: string): RetrievalCase {
    const key = normalizeQuery(input);
    const seen = new Set<string>();
    const expectations = [
      ...seedsOf(input.includes, "include", seen),
      ...seedsOf(input.excludes ?? [], "exclude", seen),
    ];
    if (expectations.length === 0) throw new SettingsError("检索测试至少要有一条预期命中或预期排除");
    if (expectations.length > EXPECTATION_LIMIT) throw new SettingsError("同一条用例的预期事实过多");
    const stamp = this.now().toISOString();
    const next: RetrievalCase = {
      id,
      title: parseTitle(input.title),
      query: key.query,
      groupId: key.groupId,
      topK: key.topK,
      checkedAt: parseCheckedAt(input.checkedAt ?? null),
      createdAt: existing?.createdAt ?? stamp,
      updatedAt: stamp,
      lastRanAt: null,
      lastError: null,
      demonstration: parseDemonstration(input.demonstration),
      expectations,
      lastRun: null,
      lastSuccess: null,
      previousSuccess: null,
    };
    if (existing) {
      const index = this.cases.findIndex((item) => item.id === existing.id);
      if (index >= 0) this.cases[index] = next;
    }
    return next;
  }

  private must(caseId: string): RetrievalCase {
    const item = this.cases.find((candidate) => candidate.id === caseId);
    if (!item) throw new SettingsError("没有这条检索用例");
    return item;
  }
}
