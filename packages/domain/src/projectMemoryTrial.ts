import { SettingsError } from "./errors.js";
import { EPISODE_RANGE_NOTE } from "./focus.js";
import {
  PROJECT_MEMORY_TOOLS,
  type ProjectMemoryToolName,
  type ProjectSourceGap,
} from "./projectMemory.js";
import {
  projectMemoryForeignTexts,
  type ProjectMemoryBinding,
  type ProjectMemoryProjectRef,
} from "./projectMemorySetup.js";
import { redact } from "./redact.js";
import { TEMPORAL_LABEL, temporalPhase, type TemporalPhase } from "./temporal.js";

/** 设置页试用每一跳可以提交的字段。命令、路径、凭据和地址都不在里面。 */
export const PROJECT_MEMORY_TRIAL_KEYS = ["projectId", "groupId", "mode", "step", "query", "uuid", "uuids"] as const;

export const PROJECT_MEMORY_TRIAL_STEPS = ["query", "fact", "trace"] as const;
export type ProjectMemoryTrialStep = (typeof PROJECT_MEMORY_TRIAL_STEPS)[number];

export type ProjectMemoryTrialOutcome = "success" | "zero" | "not-found" | "unavailable" | "unreadable" | "error";

export interface ProjectMemoryTrialRequest {
  projectId: string;
  groupId: string;
  mode: "sample" | "live";
  step: ProjectMemoryTrialStep;
  query: string;
  uuid: string;
  uuids: string[];
}

export interface ProjectMemoryTrialFact {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  validAt: string | null;
  invalidAt: string | null;
  expiredAt: string | null;
  temporal: TemporalPhase;
  temporalLabel: string;
  sourceUuids: string[];
}

export interface ProjectMemoryTrialEpisode {
  uuid: string;
  name: string;
  content: string;
  createdAt: string | null;
  sourceDescription: string;
  groupId: string;
}

export interface ProjectMemoryTrialView {
  step: ProjectMemoryTrialStep;
  outcome: ProjectMemoryTrialOutcome;
  title: string;
  detail: string;
  projectId: string | null;
  projectName: string | null;
  groupId: string;
  mode: "sample" | "live";
  query: string;
  fact: ProjectMemoryTrialFact | null;
  facts: ProjectMemoryTrialFact[];
  episodes: ProjectMemoryTrialEpisode[];
  missing: ProjectSourceGap[];
  rangeNote: string;
}

export interface ProjectMemoryVisibleGroup {
  projectId: string | null;
  projectName: string | null;
  groupId: string;
}

const TRIAL_KEYS = new Set<string>(PROJECT_MEMORY_TRIAL_KEYS);
const STEP_FIELDS: Record<ProjectMemoryTrialStep, readonly string[]> = {
  query: ["query"],
  fact: ["uuid"],
  trace: ["uuids"],
};

const TOOL_BY_STEP: Record<ProjectMemoryTrialStep, ProjectMemoryToolName> = {
  query: "query_project_memory",
  fact: "get_project_fact",
  trace: "trace_project_sources",
};

/**
 * 页面上显示的分组只来自当前选择。
 * 选了项目就用该项目记录里的分组；没选项目就用这次填写的分组。不会改用 main，也不读取上一次试用结果。
 */
export function projectMemoryVisibleGroup(
  choice: { projectId: string; groupId: string },
  projects: readonly Pick<ProjectMemoryProjectRef, "id" | "name" | "groupId">[],
): ProjectMemoryVisibleGroup | null {
  const projectId = choice.projectId.trim();
  if (projectId) {
    const project = projects.find((item) => item.id === projectId);
    if (!project) return null;
    return { projectId: project.id, projectName: project.name, groupId: project.groupId };
  }
  const groupId = choice.groupId.trim();
  if (!groupId) return null;
  return { projectId: null, projectName: null, groupId };
}

export function parseProjectMemoryTrialRequest(input: unknown): ProjectMemoryTrialRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SettingsError("试用请求必须是对象");
  }
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !TRIAL_KEYS.has(key))) {
    throw new SettingsError("不会接受命令、可执行文件路径、凭据或任意地址。入口和 Graphiti 地址由服务器决定。");
  }
  const mode = raw.mode;
  if (mode !== "sample" && mode !== "live") {
    throw new SettingsError("GRAPHITI_MEMORY_MODE 必须是 sample 或 live，没有默认模式。");
  }
  const step = raw.step;
  if (step !== "query" && step !== "fact" && step !== "trace") {
    throw new SettingsError("试用只能是搜索事实、查看这一条或追踪来源。");
  }
  const allowed = new Set<string>(["projectId", "groupId", "mode", "step", ...STEP_FIELDS[step]]);
  if (Object.keys(raw).some((key) => !allowed.has(key))) {
    throw new SettingsError("这一跳只接受它自己的参数。");
  }
  const request: ProjectMemoryTrialRequest = {
    projectId: optionalLine(raw.projectId, "项目"),
    groupId: optionalLine(raw.groupId, "分组"),
    mode,
    step,
    query: "",
    uuid: "",
    uuids: [],
  };
  if (step === "query") {
    request.query = requiredLine(raw.query, "查询");
    return request;
  }
  if (step === "fact") {
    request.uuid = requiredLine(raw.uuid, "事实 UUID");
    return request;
  }
  request.uuids = parseUuids(raw.uuids);
  return request;
}

/** 把试用的一跳翻译成连接器已有的工具调用。参数里没有分组。 */
export function projectMemoryTrialTool(request: ProjectMemoryTrialRequest): {
  name: ProjectMemoryToolName;
  arguments: Record<string, unknown>;
} {
  if (!(PROJECT_MEMORY_TOOLS as readonly string[]).includes(TOOL_BY_STEP[request.step])) {
    throw new SettingsError("试用只能调用三个只读工具。");
  }
  if (request.step === "query") {
    return { name: "query_project_memory", arguments: { project: request.query, limit: 10 } };
  }
  if (request.step === "fact") {
    return { name: "get_project_fact", arguments: { uuid: request.uuid } };
  }
  return { name: "trace_project_sources", arguments: { uuids: [...request.uuids] } };
}

/**
 * 把工具响应收成页面能显示的结果。
 * 分组以这一跳重新解析出的绑定为准。对不上的正文丢掉，不沿用上一跳的列表。
 */
export function adaptProjectMemoryTrial(input: {
  binding: ProjectMemoryBinding;
  mode: "sample" | "live";
  step: ProjectMemoryTrialStep;
  query: string;
  rpc: unknown;
  now: Date;
}): ProjectMemoryTrialView {
  const base = blankView(input);
  const rpc = asRecord(input.rpc);
  if (typeof rpc.error === "object" && rpc.error) {
    return failed(base, messageOf(rpc.error));
  }
  const result = asRecord(rpc.result);
  const content = asRecord(result.structuredContent);
  if (result.isError === true || content.ok === false) {
    return failed(base, typeof content.error === "string" ? content.error : "");
  }
  if (leaksForeignText(input.binding.groupId, result.structuredContent)) {
    return {
      ...base,
      outcome: "error",
      title: "出现了其他分组的内容",
      detail: "这一跳没有通过分组隔离，正文已丢弃。",
    };
  }
  const envelopeGroup = typeof content.groupId === "string" ? content.groupId : "";
  if (envelopeGroup && envelopeGroup !== input.binding.groupId) {
    return {
      ...base,
      outcome: "error",
      title: "分组和当前绑定不一致",
      detail: `这一跳不属于绑定分组 ${input.binding.groupId}，正文已丢弃。`,
    };
  }
  if (input.step === "query") return adaptQuery(base, content, input.now);
  if (input.step === "fact") return adaptFact(base, content, input.now);
  return adaptTrace(base, content, input.now);
}

function adaptQuery(base: ProjectMemoryTrialView, content: Record<string, unknown>, now: Date): ProjectMemoryTrialView {
  const facts = readFacts(content.facts, base.groupId, now);
  if (facts.length === 0) {
    return {
      ...base,
      outcome: "zero",
      title: "没有命中",
      detail: `在分组 ${base.groupId} 里查询「${base.query}」没有事实。这是空结果，不是服务中断。`,
    };
  }
  return {
    ...base,
    outcome: "success",
    title: "找到事实",
    detail: `这些事实都属于绑定分组 ${base.groupId}。查看某一条时会再读一次，不直接沿用这里的正文。`,
    facts,
  };
}

function adaptFact(base: ProjectMemoryTrialView, content: Record<string, unknown>, now: Date): ProjectMemoryTrialView {
  const fact = content.found === true ? readFact(content.fact, now) : null;
  if (!fact || fact.groupId !== base.groupId) {
    return {
      ...base,
      outcome: "not-found",
      title: "读不到这条事实",
      detail: `它不在绑定分组 ${base.groupId} 里，或者没有这条 UUID。正文没有返回。`,
    };
  }
  return {
    ...base,
    outcome: "success",
    title: "这一条事实",
    detail: `已按绑定分组 ${base.groupId} 再读一次。`,
    fact,
    facts: [fact],
  };
}

function adaptTrace(base: ProjectMemoryTrialView, content: Record<string, unknown>, now: Date): ProjectMemoryTrialView {
  const rangeNote = typeof content.rangeNote === "string" && content.rangeNote.trim() ? content.rangeNote.trim() : EPISODE_RANGE_NOTE;
  const episodes: ProjectMemoryTrialEpisode[] = [];
  const missing: ProjectSourceGap[] = [];
  const seen = new Set<string>();
  if (Array.isArray(content.episodes)) {
    for (const item of content.episodes) {
      const episode = readEpisode(item);
      if (!episode || seen.has(episode.uuid)) continue;
      seen.add(episode.uuid);
      if (episode.groupId !== base.groupId || !episode.content.trim()) {
        missing.push({ uuid: episode.uuid, rangeNote });
        continue;
      }
      episodes.push(episode);
    }
  }
  if (Array.isArray(content.missing)) {
    for (const item of content.missing) {
      if (!item || typeof item !== "object") continue;
      const record = item as { uuid?: unknown; rangeNote?: unknown };
      const uuid = typeof record.uuid === "string" ? record.uuid.trim() : "";
      if (!uuid || seen.has(uuid)) continue;
      seen.add(uuid);
      const note = typeof record.rangeNote === "string" && record.rangeNote.trim() ? record.rangeNote.trim() : rangeNote;
      missing.push({ uuid, rangeNote: note });
    }
  }
  const facts = readFacts(content.facts, base.groupId, now);
  if (episodes.length === 0 && missing.length > 0) {
    return {
      ...base,
      outcome: "unreadable",
      title: "来源不可读",
      detail: missing[0]?.rangeNote || rangeNote,
      episodes: [],
      missing,
      rangeNote,
      facts,
    };
  }
  if (episodes.length === 0) {
    return {
      ...base,
      outcome: "zero",
      title: "没有来源",
      detail: "这一跳没有返回来源 UUID。",
      facts,
    };
  }
  return {
    ...base,
    outcome: "success",
    title: missing.length > 0 ? "部分来源可读" : "来源可读",
    detail: missing.length > 0 ? "读得到的显示原文。读不到的保留 UUID 和范围说明，不编造正文。" : "来源正文属于当前绑定分组。",
    episodes,
    missing,
    rangeNote,
    facts,
  };
}

function readFacts(value: unknown, groupId: string, now: Date): ProjectMemoryTrialFact[] {
  if (!Array.isArray(value)) return [];
  const facts: ProjectMemoryTrialFact[] = [];
  for (const item of value) {
    const fact = readFact(item, now);
    if (!fact || fact.groupId !== groupId) continue;
    facts.push(fact);
  }
  return facts;
}

function readFact(value: unknown, now: Date): ProjectMemoryTrialFact | null {
  const raw = asRecord(value);
  const uuid = typeof raw.uuid === "string" ? raw.uuid.trim() : "";
  const fact = typeof raw.fact === "string" ? redact(raw.fact).trim() : "";
  const groupId = typeof raw.groupId === "string" ? raw.groupId.trim() : "";
  if (!uuid || !fact || !groupId) return null;
  const validAt = stringOrNull(raw.validAt);
  const invalidAt = stringOrNull(raw.invalidAt);
  const temporal = temporalPhase(validAt, invalidAt, now);
  const sourceUuids = Array.isArray(raw.sourceUuids)
    ? raw.sourceUuids.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim())
    : [];
  return {
    uuid,
    name: typeof raw.name === "string" ? redact(raw.name).trim() : "",
    fact,
    groupId,
    validAt,
    invalidAt,
    expiredAt: stringOrNull(raw.expiredAt),
    temporal,
    temporalLabel: TEMPORAL_LABEL[temporal],
    sourceUuids,
  };
}

function readEpisode(value: unknown): ProjectMemoryTrialEpisode | null {
  const raw = asRecord(value);
  const uuid = typeof raw.uuid === "string" ? raw.uuid.trim() : "";
  if (!uuid) return null;
  return {
    uuid,
    name: typeof raw.name === "string" ? redact(raw.name).trim() : "",
    content: typeof raw.content === "string" ? redact(raw.content) : "",
    createdAt: stringOrNull(raw.createdAt),
    sourceDescription: typeof raw.sourceDescription === "string" ? redact(raw.sourceDescription).trim() : "",
    groupId: typeof raw.groupId === "string" ? raw.groupId.trim() : "",
  };
}

function blankView(input: {
  binding: ProjectMemoryBinding;
  mode: "sample" | "live";
  step: ProjectMemoryTrialStep;
  query: string;
}): ProjectMemoryTrialView {
  return {
    step: input.step,
    outcome: "error",
    title: "",
    detail: "",
    projectId: input.binding.projectId,
    projectName: input.binding.projectName,
    groupId: input.binding.groupId,
    mode: input.mode,
    query: redact(input.query),
    fact: null,
    facts: [],
    episodes: [],
    missing: [],
    rangeNote: "",
  };
}

function failed(base: ProjectMemoryTrialView, message: string): ProjectMemoryTrialView {
  const detail = safeDetail(base.groupId, message);
  if (isUnavailable(detail || message)) {
    return {
      ...base,
      outcome: "unavailable",
      title: "Graphiti 服务不可用",
      detail: "实时模式要连接设置里的回环地址，这次连不上。这不是空结果。",
    };
  }
  return {
    ...base,
    outcome: "error",
    title: "这一跳没有完成",
    detail: detail || "连接器返回了失败，没有把它当成空结果。",
  };
}

function isUnavailable(message: string): boolean {
  return /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|fetch failed|network|socket|aborted|timeout|超时|MCP HTTP|无法连接/i.test(
    message,
  );
}

function safeDetail(groupId: string, message: string): string {
  const redacted = redact(message).replace(/\s+/g, " ").trim().slice(0, 240);
  if (!redacted) return "";
  if (projectMemoryForeignTexts(groupId).some((text) => redacted.includes(text))) {
    return "连接器返回了失败，说明里含有其他分组的内容，已省略。";
  }
  return redacted;
}

function leaksForeignText(groupId: string, value: unknown): boolean {
  const serialized = JSON.stringify(value ?? null);
  return projectMemoryForeignTexts(groupId).some((text) => serialized.includes(text));
}

function messageOf(error: unknown): string {
  const record = asRecord(error);
  return typeof record.message === "string" ? record.message : "";
}

function parseUuids(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingsError("来源 UUID 必须是数组");
  if (value.length === 0) throw new SettingsError("至少提供一个片段 UUID");
  if (value.length > 40) throw new SettingsError("来源 UUID 最多 40 个");
  const seen = new Set<string>();
  const uuids: string[] = [];
  for (const item of value) {
    const uuid = requiredLine(item, "来源 UUID");
    if (seen.has(uuid)) continue;
    seen.add(uuid);
    uuids.push(uuid);
  }
  if (uuids.length === 0) throw new SettingsError("至少提供一个片段 UUID");
  return uuids;
}

function optionalLine(value: unknown, field: string): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  if (!value.trim()) return "";
  return requiredLine(value, field);
}

function requiredLine(value: unknown, field: string): string {
  if (value == null || value === "") throw new SettingsError(`${field} 不能是空的`);
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) throw new SettingsError(`${field} 不能是空的`);
  if (trimmed.length > 200) throw new SettingsError(`${field} 过长`);
  if (/[\r\n\0]/.test(trimmed)) throw new SettingsError(`${field} 不能包含换行`);
  if (redact(trimmed) !== trimmed) throw new SettingsError(`${field} 看起来像密钥，已拒绝`);
  return trimmed;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
