import { normalizeGroupId } from "./args.js";
import { SettingsError } from "./errors.js";
import { formatBeijingText } from "./asOf.js";
import { redact, stripSensitive } from "./redact.js";
import { TEMPORAL_LABEL, temporalPhase, type TemporalPhase } from "./temporal.js";

/** 复制给 Codync 的文字开头。本轮只生成草稿，不派单。 */
export const TASK_PREP_DISPATCH_NOTE =
  "这是一份任务草稿，尚未派发给 Codync。请把下面的文字粘贴给 Codync Bot。";

/** 旧决策被明确勾选后，在草稿里用这个标记，和当前有效的事实分开。 */
export const TASK_HISTORICAL_MARK = "历史背景";

export const TASK_DRAFT_TARGET_NOTE =
  "这份草稿仍使用创建时的项目名称、Graphiti 分组、Codync Bot 和工作目录。之后修改项目配置不会改写它。";

export const TASK_SWITCH_PROJECT_NOTE =
  "切换项目会清掉当前勾选的事实，需要在新项目里重新确认。尚未保存的草稿内容也不会带过去。";

export const TASK_HISTORY_NOTE =
  "默认只列出当前有效的事实。勾选「显示历史决策」后，才能把已经失效或尚未生效的决定作为历史背景加入。expired_at 不参与判断。";

export const TASK_SELECTION_NOTE = "重新搜索后，已经勾选的事实会保留；没有勾选的不会进草稿。";

const PROJECT_LIMIT = 40;
const DRAFT_LIMIT = 80;
const FACT_LIMIT = 30;
const NAME_MAX = 80;
const PATH_MAX = 300;
const TEXT_MAX = 4000;
const FACT_MAX = 2000;
const EPISODE_LIMIT = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface TaskProject {
  id: string;
  name: string;
  groupId: string;
  /** 给人看的 Bot 名称。旧文件里这一个字段同时充当 Bot ID。 */
  codyncBot: string;
  /** 派单使用的 Bot ID。缺省时与 codyncBot 相同。 */
  botId: string;
  botName: string;
  workdir: string;
  createdAt: string;
  updatedAt: string;
}

/** 保存草稿时冻结的一条事实。之后图里的原文变了，这里仍是当时勾选的那一版。 */
export interface TaskFactSnapshot {
  uuid: string;
  fact: string;
  name: string;
  groupId: string;
  validAt: string | null;
  invalidAt: string | null;
  episodes: string[];
  temporal: TemporalPhase;
  historical: boolean;
}

export interface TaskDraft {
  id: string;
  projectId: string;
  projectName: string;
  groupId: string;
  codyncBot: string;
  botId: string;
  botName: string;
  workdir: string;
  goal: string;
  acceptance: string;
  constraints: string;
  facts: TaskFactSnapshot[];
  createdAt: string;
  updatedAt: string;
}

export interface TaskBriefInput {
  projectName: string;
  groupId: string;
  codyncBot: string;
  botId?: string;
  workdir: string;
  goal: string;
  acceptance: string;
  constraints: string;
  facts: readonly TaskFactSnapshot[];
}

const PHASE_RANK: Record<TemporalPhase, number> = { current: 0, pending: 1, expired: 2 };

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SettingsError(`${field} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function cleanLine(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) throw new SettingsError(`${field} 不能是空的`);
  if (trimmed.length > max) throw new SettingsError(`${field} 过长`);
  if (/[\r\n]/.test(trimmed)) throw new SettingsError(`${field} 不能包含换行`);
  assertClean(trimmed, field);
  return trimmed;
}

function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) throw new SettingsError(`${field} 不能是空的`);
  if (trimmed.length > max) throw new SettingsError(`${field} 过长`);
  assertClean(trimmed, field);
  return trimmed;
}

function parseUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value.trim())) throw new SettingsError(`${field} 格式不对`);
  return value.trim();
}

function parseInstant(value: unknown, field: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new SettingsError(`${field} 无法解析`);
  return new Date(value).toISOString();
}

function optionalTime(value: unknown, field: string): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是时间字符串`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (Number.isNaN(Date.parse(trimmed))) throw new SettingsError(`${field} 无法解析`);
  return new Date(trimmed).toISOString();
}

function parseEpisodes(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingsError("来源 UUID 必须是数组");
  if (value.length > EPISODE_LIMIT) throw new SettingsError("来源 UUID 过多");
  const seen = new Set<string>();
  const episodes: string[] = [];
  for (const item of value) {
    const uuid = parseUuid(item, "来源 UUID");
    const key = uuid.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    episodes.push(uuid);
  }
  return episodes;
}

function presentFact(fact: TaskFactSnapshot): TaskFactSnapshot {
  const safe = stripSensitive({
    uuid: fact.uuid,
    fact: fact.fact,
    name: fact.name,
    groupId: fact.groupId,
    validAt: fact.validAt,
    invalidAt: fact.invalidAt,
    episodes: fact.episodes,
    temporal: fact.temporal,
    historical: fact.historical,
  });
  const record = asRecord(safe, "事实快照");
  return {
    uuid: String(record.uuid),
    fact: String(record.fact),
    name: String(record.name),
    groupId: String(record.groupId),
    validAt: record.validAt == null ? null : String(record.validAt),
    invalidAt: record.invalidAt == null ? null : String(record.invalidAt),
    episodes: Array.isArray(record.episodes) ? record.episodes.map((item) => String(item)) : [],
    temporal: record.temporal as TemporalPhase,
    historical: Boolean(record.historical),
  };
}

/** 只保留声明过的字段，并按有效期重算时间状态。旧决策必须明确标成历史背景。 */
export function parseTaskFact(input: unknown, groupId: string, now: Date): TaskFactSnapshot {
  const record = asRecord(input, "事实快照");
  const expectedGroup = normalizeGroupId(groupId);
  const factGroup = normalizeGroupId(cleanLine(record.groupId, "事实分组", 128));
  if (factGroup !== expectedGroup) throw new SettingsError("事实不属于这份草稿的分组");
  const validAt = optionalTime(record.validAt, "生效时间");
  const invalidAt = optionalTime(record.invalidAt, "失效时间");
  const temporal = temporalPhase(validAt, invalidAt, now);
  if (typeof record.historical !== "boolean") throw new SettingsError("要标明这条事实是不是历史背景");
  if (temporal === "current" && record.historical) throw new SettingsError("当前有效的事实不能标成历史背景");
  if (temporal !== "current" && !record.historical) throw new SettingsError("旧决策必须标明为历史背景");
  return presentFact({
    uuid: parseUuid(record.uuid, "事实 UUID"),
    fact: cleanText(record.fact, "事实", FACT_MAX),
    name: cleanLine(record.name, "关系名", NAME_MAX),
    groupId: factGroup,
    validAt,
    invalidAt,
    episodes: parseEpisodes(record.episodes),
    temporal,
    historical: record.historical,
  });
}

export function parseTaskFacts(input: unknown, groupId: string, now: Date): TaskFactSnapshot[] {
  if (!Array.isArray(input)) throw new SettingsError("选中的事实必须是数组");
  if (input.length > FACT_LIMIT) throw new SettingsError("选中的事实过多");
  const byId = new Map<string, TaskFactSnapshot>();
  for (const item of input) {
    const fact = parseTaskFact(item, groupId, now);
    if (!byId.has(fact.uuid)) byId.set(fact.uuid, fact);
  }
  return [...byId.values()];
}

/** 读回已保存的快照时，沿用保存当时的时间状态，不用现在的时钟重算。 */
function parseStoredFact(input: unknown, groupId: string): TaskFactSnapshot {
  const record = asRecord(input, "事实快照");
  const expectedGroup = normalizeGroupId(groupId);
  const factGroup = normalizeGroupId(cleanLine(record.groupId, "事实分组", 128));
  if (factGroup !== expectedGroup) throw new SettingsError("事实不属于这份草稿的分组");
  const temporal = record.temporal;
  if (temporal !== "pending" && temporal !== "current" && temporal !== "expired") {
    throw new SettingsError("保存的时间状态无法识别");
  }
  if (typeof record.historical !== "boolean") throw new SettingsError("要标明这条事实是不是历史背景");
  if (temporal === "current" && record.historical) throw new SettingsError("当前有效的事实不能标成历史背景");
  if (temporal !== "current" && !record.historical) throw new SettingsError("旧决策必须标明为历史背景");
  return presentFact({
    uuid: parseUuid(record.uuid, "事实 UUID"),
    fact: cleanText(record.fact, "事实", FACT_MAX),
    name: cleanLine(record.name, "关系名", NAME_MAX),
    groupId: factGroup,
    validAt: optionalTime(record.validAt, "生效时间"),
    invalidAt: optionalTime(record.invalidAt, "失效时间"),
    episodes: parseEpisodes(record.episodes),
    temporal,
    historical: record.historical,
  });
}

function parseStoredFacts(input: unknown, groupId: string): TaskFactSnapshot[] {
  if (!Array.isArray(input)) throw new SettingsError("选中的事实必须是数组");
  if (input.length > FACT_LIMIT) throw new SettingsError("选中的事实过多");
  const byId = new Map<string, TaskFactSnapshot>();
  for (const item of input) {
    const fact = parseStoredFact(item, groupId);
    if (!byId.has(fact.uuid)) byId.set(fact.uuid, fact);
  }
  return [...byId.values()];
}

function projectFrom(input: unknown, id: string, createdAt: string, updatedAt: string): TaskProject {
  const record = asRecord(input, "项目");
  const codyncBot = cleanLine(record.codyncBot, "Codync Bot", NAME_MAX);
  const botId = optionalLine(record.botId, "Bot ID", NAME_MAX) || codyncBot;
  const botName = optionalLine(record.botName, "Bot 名称", NAME_MAX) || codyncBot;
  return {
    id,
    name: cleanLine(record.name, "项目名称", NAME_MAX),
    groupId: normalizeGroupId(cleanLine(record.groupId, "Graphiti 分组", 128)),
    codyncBot,
    botId,
    botName,
    workdir: cleanLine(record.workdir, "工作目录", PATH_MAX),
    createdAt,
    updatedAt,
  };
}

function optionalLine(value: unknown, field: string, max: number): string {
  if (value == null || value === "") return "";
  return cleanLine(value, field, max);
}

export function presentTaskProject(project: TaskProject): TaskProject {
  const safe = stripSensitive({
    id: project.id,
    name: project.name,
    groupId: project.groupId,
    codyncBot: project.codyncBot,
    botId: project.botId,
    botName: project.botName,
    workdir: project.workdir,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  });
  const record = asRecord(safe, "项目");
  return {
    id: String(record.id),
    name: String(record.name),
    groupId: String(record.groupId),
    codyncBot: String(record.codyncBot),
    botId: String(record.botId),
    botName: String(record.botName),
    workdir: String(record.workdir),
    createdAt: String(record.createdAt),
    updatedAt: String(record.updatedAt),
  };
}

export function presentTaskDraft(draft: TaskDraft): TaskDraft {
  return {
    id: draft.id,
    projectId: draft.projectId,
    projectName: draft.projectName,
    groupId: draft.groupId,
    codyncBot: draft.codyncBot,
    botId: draft.botId,
    botName: draft.botName,
    workdir: draft.workdir,
    goal: draft.goal,
    acceptance: draft.acceptance,
    constraints: draft.constraints,
    facts: draft.facts.map((fact) => presentFact(fact)),
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
  };
}

function parseStoredProject(input: unknown): TaskProject {
  const record = asRecord(input, "项目");
  return presentTaskProject(
    projectFrom(record, parseUuid(record.id, "项目 ID"), parseInstant(record.createdAt, "创建时间"), parseInstant(record.updatedAt, "更新时间")),
  );
}

function parseStoredDraft(input: unknown): TaskDraft {
  const record = asRecord(input, "任务草稿");
  const groupId = normalizeGroupId(cleanLine(record.groupId, "Graphiti 分组", 128));
  const draft: TaskDraft = {
    id: parseUuid(record.id, "草稿 ID"),
    projectId: parseUuid(record.projectId, "项目 ID"),
    projectName: cleanLine(record.projectName, "项目名称", NAME_MAX),
    groupId,
    codyncBot: cleanLine(record.codyncBot, "Codync Bot", NAME_MAX),
    botId: optionalLine(record.botId, "Bot ID", NAME_MAX) || cleanLine(record.codyncBot, "Codync Bot", NAME_MAX),
    botName: optionalLine(record.botName, "Bot 名称", NAME_MAX) || cleanLine(record.codyncBot, "Codync Bot", NAME_MAX),
    workdir: cleanLine(record.workdir, "工作目录", PATH_MAX),
    goal: cleanText(record.goal, "目标", TEXT_MAX),
    acceptance: cleanText(record.acceptance, "验收标准", TEXT_MAX),
    constraints: cleanText(record.constraints, "项目约束", TEXT_MAX),
    facts: parseStoredFacts(record.facts, groupId),
    createdAt: parseInstant(record.createdAt, "创建时间"),
    updatedAt: parseInstant(record.updatedAt, "更新时间"),
  };
  return presentTaskDraft(draft);
}

export function parseTaskPrepFile(value: unknown): { projects: TaskProject[]; drafts: TaskDraft[] } {
  const record = asRecord(value, "任务准备文件");
  if (record.version !== 1) throw new SettingsError("任务准备文件版本无法识别");
  if (!Array.isArray(record.projects) || !Array.isArray(record.drafts)) {
    throw new SettingsError("任务准备文件格式不对");
  }
  if (record.projects.length > PROJECT_LIMIT) throw new SettingsError("项目过多");
  if (record.drafts.length > DRAFT_LIMIT) throw new SettingsError("任务草稿过多");
  const projects: TaskProject[] = [];
  const projectIds = new Set<string>();
  for (const item of record.projects) {
    const project = parseStoredProject(item);
    if (projectIds.has(project.id)) continue;
    projectIds.add(project.id);
    projects.push(project);
  }
  const drafts: TaskDraft[] = [];
  const draftIds = new Set<string>();
  for (const item of record.drafts) {
    const draft = parseStoredDraft(item);
    if (draftIds.has(draft.id)) continue;
    draftIds.add(draft.id);
    drafts.push(draft);
  }
  return { projects, drafts };
}

function validityLine(fact: TaskFactSnapshot): string {
  const start = fact.validAt ? formatBeijingText(fact.validAt) : "没有生效时间";
  if (!fact.invalidAt) {
    if (fact.temporal === "pending") return `${start} 起尚未生效`;
    return `${start} 起，尚未失效`;
  }
  return `${start} 至 ${formatBeijingText(fact.invalidAt)}`;
}

function show(value: string): string {
  return redact(value);
}

/** 用户可以整段贴给 Codync Bot 的正文。只包含传入的事实，历史项带标记。 */
export function buildTaskBrief(input: TaskBriefInput): string {
  const lines = [
    TASK_PREP_DISPATCH_NOTE,
    "",
    `项目：${show(input.projectName)}`,
    `Graphiti 分组：${show(input.groupId)}`,
    `Codync Bot：${show(input.codyncBot)}`,
    `Bot ID：${show(input.botId || input.codyncBot)}`,
    `工作目录：${show(input.workdir)}`,
    "",
    "目标",
    show(input.goal.trim()),
    "",
    "验收标准",
    show(input.acceptance.trim()),
    "",
    "项目约束",
    show(input.constraints.trim()),
    "",
    `选中的事实（${input.facts.length} 条）`,
  ];
  input.facts.forEach((fact, index) => {
    const mark = fact.historical ? TASK_HISTORICAL_MARK : TEMPORAL_LABEL[fact.temporal];
    const sources = fact.episodes.length > 0 ? fact.episodes.map((uuid) => show(uuid)).join("、") : "（没有来源 UUID）";
    lines.push(`${index + 1}. 【${mark}】${show(fact.fact)}`);
    lines.push(`   关系：${show(fact.name)}`);
    lines.push(`   事实 UUID：${show(fact.uuid)}`);
    lines.push(`   有效期：${validityLine(fact)}`);
    lines.push(`   来源 UUID：${sources}`);
  });
  return lines.join("\n");
}

/** 当前有效的排在前面，同一种状态保持原来的顺序。 */
export function orderFactsForTaskPrep<T extends { temporal: TemporalPhase }>(facts: readonly T[]): T[] {
  return facts
    .map((fact, index) => ({ fact, index }))
    .sort((left, right) => PHASE_RANK[left.fact.temporal] - PHASE_RANK[right.fact.temporal] || left.index - right.index)
    .map((item) => item.fact);
}

/** 默认不展示旧决策。打开之后才看得到，并且仍要用户自己勾选。 */
export function visibleTaskFacts<T extends { temporal: TemporalPhase }>(facts: readonly T[], includeHistory: boolean): T[] {
  const ordered = orderFactsForTaskPrep(facts);
  if (includeHistory) return ordered;
  return ordered.filter((fact) => fact.temporal === "current");
}

/**
 * 重跑搜索后保留已选项。
 * 这次结果里还有的，换成新返回的那一版；这次没返回的，仍留在已选里。不会自动勾上新结果。
 */
export function retainTaskSelection<T extends { uuid: string }>(selected: readonly T[], incoming: readonly T[]): T[] {
  const incomingById = new Map(incoming.map((item) => [item.uuid, item]));
  return selected.map((item) => incomingById.get(item.uuid) ?? item);
}

export class TaskPrepBook {
  private projects: TaskProject[] = [];
  private drafts: TaskDraft[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  replaceAll(projects: readonly TaskProject[], drafts: readonly TaskDraft[]): void {
    this.projects = projects.map((project) => presentTaskProject(project));
    this.drafts = drafts.map((draft) => presentTaskDraft(draft));
  }

  listProjects(): TaskProject[] {
    return this.projects.map((project) => presentTaskProject(project));
  }

  listDrafts(): TaskDraft[] {
    return this.drafts.map((draft) => presentTaskDraft(draft));
  }

  project(id: string): TaskProject | null {
    return this.projects.find((item) => item.id === id) ?? null;
  }

  createProject(input: unknown): TaskProject {
    if (this.projects.length >= PROJECT_LIMIT) throw new SettingsError("项目过多");
    const now = this.now().toISOString();
    const project = presentTaskProject(projectFrom(input, crypto.randomUUID(), now, now));
    this.projects.push(project);
    return presentTaskProject(project);
  }

  updateProject(id: string, input: unknown): TaskProject {
    const index = this.projects.findIndex((item) => item.id === id);
    if (index < 0) throw new SettingsError("没有这个项目");
    const existing = this.projects[index];
    if (!existing) throw new SettingsError("没有这个项目");
    const next = presentTaskProject(projectFrom(input, existing.id, existing.createdAt, this.now().toISOString()));
    this.projects[index] = next;
    return presentTaskProject(next);
  }

  createDraft(input: unknown): TaskDraft {
    if (this.drafts.length >= DRAFT_LIMIT) throw new SettingsError("任务草稿过多");
    const record = asRecord(input, "任务草稿");
    const projectId = parseUuid(record.projectId, "项目 ID");
    const project = this.projects.find((item) => item.id === projectId);
    if (!project) throw new SettingsError("没有这个项目");
    const now = this.now();
    const stamp = now.toISOString();
    const draft = presentTaskDraft({
      id: crypto.randomUUID(),
      projectId: project.id,
      projectName: project.name,
      groupId: project.groupId,
      codyncBot: project.codyncBot,
      botId: project.botId,
      botName: project.botName,
      workdir: project.workdir,
      goal: cleanText(record.goal, "目标", TEXT_MAX),
      acceptance: cleanText(record.acceptance, "验收标准", TEXT_MAX),
      constraints: cleanText(record.constraints, "项目约束", TEXT_MAX),
      facts: parseTaskFacts(record.facts, project.groupId, now),
      createdAt: stamp,
      updatedAt: stamp,
    });
    this.drafts.push(draft);
    return presentTaskDraft(draft);
  }

  /**
   * 只改目标、验收标准、约束和事实快照。
   * 分组、Codync Bot、工作目录和创建时的项目名称保持原样，即使请求里带了新值。
   */
  updateDraft(id: string, input: unknown): TaskDraft {
    const index = this.drafts.findIndex((item) => item.id === id);
    if (index < 0) throw new SettingsError("没有这份任务草稿");
    const existing = this.drafts[index];
    if (!existing) throw new SettingsError("没有这份任务草稿");
    const record = asRecord(input, "任务草稿");
    const now = this.now();
    const next = presentTaskDraft({
      ...existing,
      goal: cleanText(record.goal, "目标", TEXT_MAX),
      acceptance: cleanText(record.acceptance, "验收标准", TEXT_MAX),
      constraints: cleanText(record.constraints, "项目约束", TEXT_MAX),
      facts: parseTaskFacts(record.facts, existing.groupId, now),
      updatedAt: now.toISOString(),
    });
    this.drafts[index] = next;
    return presentTaskDraft(next);
  }
}
