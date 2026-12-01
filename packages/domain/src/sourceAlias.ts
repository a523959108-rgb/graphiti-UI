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

export function parseSourceAliases(value: unknown): SourceAlias[] {
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (record && "version" in record && record.version !== 1) {
    throw new SettingsError("来源别名文件版本无法识别");
  }
  const list = Array.isArray(value) ? value : record?.aliases;
  if (!Array.isArray(list)) throw new SettingsError("来源别名文件格式不对");
  if (list.length > ALIAS_LIMIT) throw new SettingsError("来源别名过多");
  const byKey = new Map<string, SourceAlias>();
  for (const item of list) {
    const parsed = presentSourceAlias(parseSourceAliasInput(item));
    byKey.set(parsed.sourceDescription, parsed);
  }
  return [...byKey.values()];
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
