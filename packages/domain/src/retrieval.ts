import { buildFactQuery, normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { redact, stripSensitive } from "./redact.js";

export type RetrievalOutcome = "hit" | "miss" | "failed";

export const RETRIEVAL_OUTCOME_LABEL: Record<RetrievalOutcome, string> = {
  hit: "命中",
  miss: "未命中",
  failed: "请求失败",
};

export interface RetrievalExpectation {
  uuid: string;
  fact: string;
  name: string;
  /** 最近一次重跑的结果。还没跑过是 null。 */
  outcome: RetrievalOutcome | null;
  /** 这次的 1 基排名。未命中、请求失败和还没跑过都是 null。 */
  rank: number | null;
  /**
   * 上一次跑完（命中或未命中）的排名。
   * 请求失败不写入新排名，这里保留再往前最近一次有结论的排名。第一次跑是 null。
   */
  previousRank: number | null;
}

export interface RetrievalCase {
  id: string;
  query: string;
  groupId: string;
  topK: number;
  createdAt: string;
  updatedAt: string;
  lastRanAt: string | null;
  lastError: string | null;
  expectations: RetrievalExpectation[];
}

export interface ExpectFactInput {
  query: string;
  groupId: string;
  topK: number;
  uuid: string;
  fact?: string;
  name?: string;
}

const CASE_LIMIT = 80;
const EXPECTATION_LIMIT = 40;

/**
 * 上次排名：上一次真正跑完（命中或未命中）的排名。
 * 未命中的排名是空的，也算跑完。请求失败没有排名，就沿用更早那次。
 */
function previousRankOf(exp: RetrievalExpectation): number | null {
  if (exp.outcome === "hit" || exp.outcome === "miss") return exp.rank;
  if (exp.outcome === "failed") return exp.rank ?? exp.previousRank;
  return null;
}

function cloneExpectation(exp: RetrievalExpectation): RetrievalExpectation {
  return { ...exp };
}

function cloneCase(item: RetrievalCase): RetrievalCase {
  return { ...item, expectations: item.expectations.map(cloneExpectation) };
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

function parseRank(value: unknown, field: string): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new SettingsError(`${field} 必须是从 1 开始的排名`);
  }
  return value;
}

function parseOutcome(value: unknown): RetrievalOutcome | null {
  if (value == null) return null;
  if (value === "hit" || value === "miss" || value === "failed") return value;
  throw new SettingsError("检索测试的结果无法识别");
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

function blankExpectation(uuid: string, fact: string, name: string): RetrievalExpectation {
  return { uuid, fact, name, outcome: null, rank: null, previousRank: null };
}

function sameKey(item: RetrievalCase, query: string, groupId: string, topK: number): boolean {
  return item.query === query && item.groupId === groupId && item.topK === topK;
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
  const id = text(record.id).trim();
  if (!id || id.length > 80) throw new SettingsError("检索测试编号不合法");
  assertClean(id, "检索测试编号");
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
    query,
    groupId,
    topK: clampTopK(record.topK),
    createdAt: parseTime(record.createdAt, "创建时间"),
    updatedAt: parseTime(record.updatedAt, "更新时间"),
    lastRanAt,
    lastError,
    expectations,
  };
}

function parseExpectation(value: unknown): RetrievalExpectation {
  const record = asRecord(value, "预期事实");
  return {
    uuid: cleanUuid(record.uuid),
    fact: cleanDisplay(record.fact, 500),
    name: cleanDisplay(record.name, 200),
    outcome: parseOutcome(record.outcome),
    rank: parseRank(record.rank, "当前排名"),
    previousRank: parseRank(record.previousRank, "上次排名"),
  };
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

  /** 同一查询词、分组、Top K 合并到一条用例，已有的 UUID 不重复。 */
  expect(input: ExpectFactInput): RetrievalCase {
    const key = normalizeQuery(input);
    const uuid = cleanUuid(input.uuid);
    const fact = cleanDisplay(input.fact, 500);
    const name = cleanDisplay(input.name, 200);
    const stamp = this.now().toISOString();
    const existing = this.cases.find((item) => sameKey(item, key.query, key.groupId, key.topK));
    if (existing) {
      const found = existing.expectations.find((item) => item.uuid === uuid);
      if (found) {
        if (!found.fact && fact) found.fact = fact;
        if (!found.name && name) found.name = name;
      } else {
        if (existing.expectations.length >= EXPECTATION_LIMIT) {
          throw new SettingsError("同一条用例的预期事实过多");
        }
        existing.expectations.push(blankExpectation(uuid, fact, name));
      }
      existing.updatedAt = stamp;
      return cloneCase(existing);
    }
    if (this.cases.length >= CASE_LIMIT) throw new SettingsError("检索测试用例过多");
    const created: RetrievalCase = {
      id: crypto.randomUUID(),
      query: key.query,
      groupId: key.groupId,
      topK: key.topK,
      createdAt: stamp,
      updatedAt: stamp,
      lastRanAt: null,
      lastError: null,
      expectations: [blankExpectation(uuid, fact, name)],
    };
    this.cases.push(created);
    return cloneCase(created);
  }

  /** 改 Top K。若已经有同一查询词和分组的那一档，把预期并进去。 */
  setTopK(caseId: string, topK: number): RetrievalCase {
    const item = this.must(caseId);
    const next = clampTopK(topK);
    if (next === item.topK) return cloneCase(item);
    const stamp = this.now().toISOString();
    const clash = this.cases.find((other) => other.id !== item.id && sameKey(other, item.query, item.groupId, next));
    if (!clash) {
      item.topK = next;
      item.updatedAt = stamp;
      return cloneCase(item);
    }
    for (const exp of item.expectations) {
      if (clash.expectations.some((existing) => existing.uuid === exp.uuid)) continue;
      if (clash.expectations.length >= EXPECTATION_LIMIT) throw new SettingsError("同一条用例的预期事实过多");
      clash.expectations.push(blankExpectation(exp.uuid, exp.fact, exp.name));
    }
    this.cases = this.cases.filter((other) => other.id !== item.id);
    clash.updatedAt = stamp;
    return cloneCase(clash);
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

  applySuccess(caseId: string, returned: Array<{ uuid?: string }>): RetrievalCase {
    const item = this.must(caseId);
    const ranks = new Map<string, number>();
    returned.forEach((fact, index) => {
      const uuid = typeof fact.uuid === "string" ? fact.uuid : "";
      if (!uuid || ranks.has(uuid)) return;
      ranks.set(uuid, index + 1);
    });
    const stamp = this.now().toISOString();
    item.expectations = item.expectations.map((exp) => {
      const found = ranks.get(exp.uuid);
      const hit = found != null && found <= item.topK;
      return {
        ...exp,
        outcome: hit ? "hit" : "miss",
        rank: hit ? found : null,
        previousRank: previousRankOf(exp),
      };
    });
    item.lastError = null;
    item.lastRanAt = stamp;
    item.updatedAt = stamp;
    return cloneCase(item);
  }

  /** 整条用例的预期都记成请求失败，不改上次排名。 */
  applyFailure(caseId: string, error: string): RetrievalCase {
    const item = this.must(caseId);
    const stamp = this.now().toISOString();
    item.expectations = item.expectations.map((exp) => ({
      ...exp,
      outcome: "failed",
      rank: null,
      previousRank: previousRankOf(exp),
    }));
    item.lastError = redact(error).slice(0, 500) || "查询失败";
    item.lastRanAt = stamp;
    item.updatedAt = stamp;
    return cloneCase(item);
  }

  private must(caseId: string): RetrievalCase {
    const item = this.cases.find((candidate) => candidate.id === caseId);
    if (!item) throw new SettingsError("没有这条检索用例");
    return item;
  }
}
