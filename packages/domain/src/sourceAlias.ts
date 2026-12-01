import { SettingsError } from "./errors.js";
import { redact, stripSensitive } from "./redact.js";
import { isSubmissionId } from "./receipt.js";
import {
  resolveSource,
  SOURCE_RULES,
  UNKNOWN_SOURCE_ID,
  UNKNOWN_SOURCE_LABEL,
  type ResolvedSource,
  type SourceRule,
} from "./sourceMap.js";

/** 一条用户别名。agentName 为空表示明确取消映射，优先于内置规则，解析为来源未知。 */
export interface SourceAlias {
  sourceDescription: string;
  agentName: string | null;
}

export interface SourceAliasEpisode {
  source_description?: string | null;
  group_id?: string | null;
}

export interface SourceAliasRow {
  sourceDescription: string;
  label: string;
  kind: ResolvedSource["kind"];
  id: string;
  origin: "user" | "builtin" | "none";
  seen: boolean;
  count: number;
  agentName: string | null;
}

const SOURCE_DESCRIPTION_MAX = 300;
const AGENT_NAME_MAX = 80;
const ALIAS_LIMIT = 200;

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SettingsError(`${field} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

/**
 * 用户把来源说明归到这个 Agent 名称时使用的筛选项 id。
 * 名称与某条内置 Agent 规则的说明和标签都完全一致时，沿用那条规则的 id，
 * 这样和「说明原文就是这个名称」的片段归到同一项。其余用 alias: 前缀。
 */
export function sourceAliasId(agentName: string, rules: readonly SourceRule[] = SOURCE_RULES): string {
  const name = agentName.trim();
  const builtin = rules.find(
    (rule) => rule.kind === "agent" && rule.sourceDescription === name && rule.label === name,
  );
  return builtin ? builtin.id : `alias:${name}`;
}

const SUBMISSION_MARK = "submission:";

/**
 * 比较前剥掉开头的 `submission:<uuid>` 和紧跟的一个空格。
 * 没有这段前缀时原样返回。
 */
function stripLeadingSubmissionStamp(value: string): string {
  if (!value.startsWith(SUBMISSION_MARK)) return value;
  const rest = value.slice(SUBMISSION_MARK.length);
  const spaceAt = rest.indexOf(" ");
  if (spaceAt < 0) return value;
  if (!isSubmissionId(rest.slice(0, spaceAt))) return value;
  return rest.slice(spaceAt + 1);
}

/** 用户别名优先。没有别名时才用内置规则。比较前先剥掉开头的提交标识和紧跟的一个空格，再 trim，然后全文相等。 */
export function resolveSourceWithAliases(
  sourceDescription: string,
  aliases: readonly SourceAlias[],
  rules: readonly SourceRule[] = SOURCE_RULES,
): ResolvedSource {
  const seen = sourceDescription.trim();
  const key = stripLeadingSubmissionStamp(sourceDescription).trim();
  const alias = aliases.find((item) => item.sourceDescription === key);
  if (alias) {
    const agentName = alias.agentName?.trim() ?? "";
    if (!agentName) {
      return {
        id: UNKNOWN_SOURCE_ID,
        label: UNKNOWN_SOURCE_LABEL,
        kind: "unknown",
        sourceDescription: seen,
      };
    }
    return {
      id: sourceAliasId(agentName, rules),
      label: agentName,
      kind: "agent",
      sourceDescription: seen,
    };
  }
  const resolved = resolveSource(key, rules);
  return resolved.sourceDescription === seen ? resolved : { ...resolved, sourceDescription: seen };
}

export function parseSourceAliasInput(input: unknown): SourceAlias {
  const record = asRecord(input, "来源别名");
  if (typeof record.sourceDescription !== "string") throw new SettingsError("来源说明必须是字符串");
  const sourceDescription = record.sourceDescription.trim();
  if (!sourceDescription) throw new SettingsError("来源说明不能是空的");
  if (sourceDescription.length > SOURCE_DESCRIPTION_MAX) throw new SettingsError("来源说明过长");
  if (/[\r\n]/.test(sourceDescription)) throw new SettingsError("来源说明不能包含换行");
  assertClean(sourceDescription, "来源说明");

  if (record.agentName == null || record.agentName === "") {
    return { sourceDescription, agentName: null };
  }
  if (typeof record.agentName !== "string") throw new SettingsError("Agent 名称必须是字符串");
  const agentName = record.agentName.trim();
  if (!agentName) return { sourceDescription, agentName: null };
  if (agentName.length > AGENT_NAME_MAX) throw new SettingsError("Agent 名称过长");
  if (/[\r\n]/.test(agentName)) throw new SettingsError("Agent 名称不能包含换行");
  assertClean(agentName, "Agent 名称");
  return { sourceDescription, agentName };
}

/** 只保留声明过的字段。 */
export function presentSourceAlias(alias: SourceAlias): SourceAlias {
  const safe = stripSensitive({
    sourceDescription: alias.sourceDescription,
    agentName: alias.agentName,
  });
  const record = safe && typeof safe === "object" && !Array.isArray(safe) ? (safe as SourceAlias) : alias;
  return {
    sourceDescription: record.sourceDescription,
    agentName: record.agentName ?? null,
  };
}

/** 和磁盘上的 source-aliases.json 相同。导出的文件只有这一层。 */
export const SOURCE_ALIAS_DOCUMENT_VERSION = 1;

export interface SourceAliasDocument {
  version: typeof SOURCE_ALIAS_DOCUMENT_VERSION;
  aliases: SourceAlias[];
}

export interface SourceAliasConflict {
  sourceDescription: string;
  savedAgentName: string | null;
  incomingAgentName: string | null;
}

export interface SourceAliasImportRejection {
  index: number;
  reason: string;
}

export interface SourceAliasImportPreview {
  additions: SourceAlias[];
  duplicates: SourceAlias[];
  conflicts: SourceAliasConflict[];
  rejected: SourceAliasImportRejection[];
  limitExceeded: boolean;
}

export interface SourceAliasImportResult {
  aliases: SourceAlias[];
  revision: string;
  added: SourceAlias[];
  overwritten: SourceAlias[];
  kept: SourceAliasConflict[];
  duplicates: SourceAlias[];
  rejected: SourceAliasImportRejection[];
}

/** 对照版本已经变了。调用方不应写入。 */
export class SourceAliasRevisionError extends SettingsError {
  constructor() {
    super("来源别名已经变化，这次没有写入。请重新预览后再导入");
    this.name = "SourceAliasRevisionError";
  }
}

function sourceAliasDocumentRows(value: unknown): unknown[] {
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (record && "version" in record && record.version !== SOURCE_ALIAS_DOCUMENT_VERSION) {
    throw new SettingsError("来源别名文件版本无法识别");
  }
  const list = Array.isArray(value) ? value : record?.aliases;
  if (!Array.isArray(list)) throw new SettingsError("来源别名文件格式不对");
  if (list.length > ALIAS_LIMIT) throw new SettingsError("来源别名过多");
  return list;
}

function uniqueAliases(aliases: readonly SourceAlias[]): SourceAlias[] {
  const order: string[] = [];
  const byKey = new Map<string, SourceAlias>();
  for (const item of aliases) {
    const next = presentSourceAlias(item);
    if (!byKey.has(next.sourceDescription)) order.push(next.sourceDescription);
    byKey.set(next.sourceDescription, next);
  }
  return order.map((key) => byKey.get(key) as SourceAlias);
}

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function parseSourceAliases(value: unknown): SourceAlias[] {
  const byKey = new Map<string, SourceAlias>();
  for (const item of sourceAliasDocumentRows(value)) {
    const parsed = presentSourceAlias(parseSourceAliasInput(item));
    byKey.set(parsed.sourceDescription, parsed);
  }
  return [...byKey.values()];
}

/** 版本化 JSON，只含映射。顺序与当前别名本一致。 */
export function sourceAliasDocument(aliases: readonly SourceAlias[]): SourceAliasDocument {
  return {
    version: SOURCE_ALIAS_DOCUMENT_VERSION,
    aliases: aliases.map((item) => presentSourceAlias(item)),
  };
}

export function sourceAliasExportText(aliases: readonly SourceAlias[]): string {
  return `${JSON.stringify(sourceAliasDocument(aliases), null, 2)}\n`;
}

/** 内容指纹。排序后计算，避免同一组映射因顺序不同对不上。 */
export function sourceAliasRevision(aliases: readonly SourceAlias[]): string {
  const ordered = uniqueAliases(aliases).sort((left, right) =>
    left.sourceDescription < right.sourceDescription ? -1 : left.sourceDescription > right.sourceDescription ? 1 : 0,
  );
  const canonical = JSON.stringify(sourceAliasDocument(ordered));
  return `${fnv1a(canonical, 0x811c9dc5).toString(16).padStart(8, "0")}${fnv1a(canonical, 0x01000193).toString(16).padStart(8, "0")}`;
}

/**
 * 预览一份导入文件。来源说明先 trim，再全文相等。
 * 相同名称算重复；名称不同算冲突；没有这条说明算新增。
 * 像密钥或格式不对的行放进 rejected，不进入另三类。
 */
export function previewSourceAliasImport(saved: readonly SourceAlias[], document: unknown): SourceAliasImportPreview {
  const rejected: SourceAliasImportRejection[] = [];
  const valid = new Map<string, SourceAlias>();
  sourceAliasDocumentRows(document).forEach((raw, index) => {
    try {
      const parsed = presentSourceAlias(parseSourceAliasInput(raw));
      valid.set(parsed.sourceDescription, parsed);
    } catch (error) {
      rejected.push({
        index: index + 1,
        reason: error instanceof Error ? error.message : "这条映射无法识别",
      });
    }
  });

  const savedByKey = new Map(uniqueAliases(saved).map((item) => [item.sourceDescription, item]));
  const additions: SourceAlias[] = [];
  const duplicates: SourceAlias[] = [];
  const conflicts: SourceAliasConflict[] = [];
  for (const item of valid.values()) {
    const current = savedByKey.get(item.sourceDescription);
    if (!current) {
      additions.push(item);
      continue;
    }
    if (current.agentName === item.agentName) {
      duplicates.push(item);
      continue;
    }
    conflicts.push({
      sourceDescription: item.sourceDescription,
      savedAgentName: current.agentName,
      incomingAgentName: item.agentName,
    });
  }
  return {
    additions,
    duplicates,
    conflicts,
    rejected,
    limitExceeded: savedByKey.size + additions.length > ALIAS_LIMIT,
  };
}

/**
 * 在对照版本仍然一致时合并。
 * 未出现在文件里的映射保留。冲突默认保留已保存的名称，只有 overwrite 里点名的说明才改成文件中的值。
 * 无法识别或像密钥的行不会进入结果。版本或格式不对时抛出错误，调用方不应写入。
 */
export function applySourceAliasImport(input: {
  saved: readonly SourceAlias[];
  document: unknown;
  overwrite: readonly unknown[];
  baseRevision: string;
}): SourceAliasImportResult {
  const savedList = uniqueAliases(input.saved);
  const preview = previewSourceAliasImport(savedList, input.document);
  if (input.baseRevision !== sourceAliasRevision(savedList)) throw new SourceAliasRevisionError();
  if (preview.limitExceeded) throw new SettingsError("来源别名过多");
  const overwrite = new Set(
    input.overwrite
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  const next = savedList.map((item) => ({ ...item }));
  const overwritten: SourceAlias[] = [];
  const kept: SourceAliasConflict[] = [];
  for (const conflict of preview.conflicts) {
    if (!overwrite.has(conflict.sourceDescription)) {
      kept.push(conflict);
      continue;
    }
    const updated = { sourceDescription: conflict.sourceDescription, agentName: conflict.incomingAgentName };
    const index = next.findIndex((item) => item.sourceDescription === conflict.sourceDescription);
    if (index >= 0) next[index] = updated;
    overwritten.push(updated);
  }
  for (const addition of preview.additions) next.push({ ...addition });
  if (next.length > ALIAS_LIMIT) throw new SettingsError("来源别名过多");
  return {
    aliases: next,
    revision: sourceAliasRevision(next),
    added: preview.additions.map((item) => ({ ...item })),
    overwritten,
    kept,
    duplicates: preview.duplicates.map((item) => ({ ...item })),
    rejected: preview.rejected,
  };
}

export class SourceAliasBook {
  private aliases: SourceAlias[] = [];

  replaceAll(aliases: readonly SourceAlias[]): void {
    this.aliases = aliases.map((item) => presentSourceAlias(item));
  }

  list(): SourceAlias[] {
    return this.aliases.map((item) => presentSourceAlias(item));
  }

  upsert(input: unknown): SourceAlias {
    const next = presentSourceAlias(parseSourceAliasInput(input));
    const index = this.aliases.findIndex((item) => item.sourceDescription === next.sourceDescription);
    if (index >= 0) {
      this.aliases[index] = next;
    } else {
      if (this.aliases.length >= ALIAS_LIMIT) throw new SettingsError("来源别名过多");
      this.aliases.push(next);
    }
    return presentSourceAlias(next);
  }
}

function looksSensitive(value: string): boolean {
  return redact(value) !== value;
}

function toRow(
  description: string,
  count: number,
  seen: boolean,
  aliases: readonly SourceAlias[],
  rules: readonly SourceRule[],
): SourceAliasRow {
  const alias = aliases.find((item) => item.sourceDescription === description);
  const resolved = resolveSourceWithAliases(description, aliases, rules);
  const origin: SourceAliasRow["origin"] = alias ? "user" : resolved.kind === "unknown" ? "none" : "builtin";
  return {
    sourceDescription: description,
    label: resolved.label,
    kind: resolved.kind,
    id: resolved.id,
    origin,
    seen,
    count,
    agentName: alias ? alias.agentName : null,
  };
}

/**
 * 列出当前窗口里出现过的来源说明，再加上还没出现的用户别名和内置规则。
 * 像密钥的说明不进入列表。归并前先剥掉开头的提交标识，片段原文不改。
 */
export function listSourceAliasRows(input: {
  episodes: readonly SourceAliasEpisode[];
  groupId: string;
  aliases: readonly SourceAlias[];
  rules?: readonly SourceRule[];
}): SourceAliasRow[] {
  const rules = input.rules ?? SOURCE_RULES;
  const counts = new Map<string, number>();
  for (const episode of input.episodes) {
    if ((episode.group_id ?? "") !== input.groupId) continue;
    const raw = episode.source_description ?? "";
    const seen = raw.trim();
    if (!seen || looksSensitive(seen)) continue;
    const description = stripLeadingSubmissionStamp(raw).trim();
    if (!description || looksSensitive(description)) continue;
    counts.set(description, (counts.get(description) ?? 0) + 1);
  }

  const seen = new Set<string>();
  const rows: SourceAliasRow[] = [];
  const seenDescriptions = [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh"),
  );
  for (const [description, count] of seenDescriptions) {
    rows.push(toRow(description, count, true, input.aliases, rules));
    seen.add(description);
  }

  const unseenAliases = input.aliases
    .filter((alias) => alias.sourceDescription && !seen.has(alias.sourceDescription) && !looksSensitive(alias.sourceDescription))
    .slice()
    .sort((left, right) => left.sourceDescription.localeCompare(right.sourceDescription, "zh"));
  for (const alias of unseenAliases) {
    rows.push(toRow(alias.sourceDescription, 0, false, input.aliases, rules));
    seen.add(alias.sourceDescription);
  }

  for (const rule of rules) {
    const description = rule.sourceDescription.trim();
    if (!description || seen.has(description) || looksSensitive(description)) continue;
    rows.push(toRow(description, 0, false, input.aliases, rules));
    seen.add(description);
  }
  return rows;
}
