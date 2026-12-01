import { accessFromLevel } from "./integrationDiagnostic.js";
import { SettingsError } from "./errors.js";
import {
  parseWorkerCapabilities,
  type AccessLevel,
  type DispatchRole,
  type TaskDraftSnapshot,
  type WorkerBot,
  type WorkerCapabilities,
} from "./dispatch.js";

/**
 * 按这次返回的 worker_capabilities、项目和分组范围、以及草稿里已经记下的偏好，
 * 为实施和评审分别筛选并排序。这里不发起派单。
 */

export type BotSuggestStatus = "ready" | "disconnected" | "read-only" | "none" | "unknown";

export interface BotAssignment {
  botId: string;
  role: DispatchRole;
  folder: string;
  projectId: string;
  groupId: string;
}

export type BotSuggestDraft = Pick<TaskDraftSnapshot, "projectId" | "projectName" | "groupId" | "botId" | "botName" | "folder">;

export interface BotSuggestInput {
  role: DispatchRole;
  draft: BotSuggestDraft;
  connected: boolean;
  capabilities: WorkerCapabilities | null;
  /** 返回了载荷但无法映射时的说明。 */
  capabilityDetail?: string;
  history?: readonly BotAssignment[];
}

export interface BotChoice {
  botId: string;
  name: string;
  folder: string;
  launchFolder: string;
  level: string;
  selectable: boolean;
  recommended: boolean;
  reasons: string[];
}

export interface BotSuggestResult {
  role: DispatchRole;
  roleLabel: string;
  status: BotSuggestStatus;
  statusLabel: string;
  statusDetail: string;
  choices: BotChoice[];
}

export type CapabilityInspection =
  | { state: "ready"; capabilities: WorkerCapabilities }
  | { state: "unknown"; detail: string };

const ROLE_LABEL: Record<DispatchRole, string> = {
  implement: "实施",
  review: "评审",
};

const LEVEL_RANK: Record<AccessLevel, number> = { deny: 0, read: 1, ask: 2, auto: 3, allow: 4 };

export function inspectWorkerCapabilities(payload: unknown): CapabilityInspection {
  try {
    const capabilities = parseWorkerCapabilities(payload);
    if (!capabilities.levelKnown) {
      return { state: "unknown", detail: "worker_capabilities 没有返回当前授权级别，派单能力未知。" };
    }
    return { state: "ready", capabilities };
  } catch (error) {
    const message = error instanceof SettingsError ? error.message : "无法识别";
    return { state: "unknown", detail: `worker_capabilities 的能力无法识别：${message}` };
  }
}

export function suggestDispatchBots(input: BotSuggestInput): BotSuggestResult {
  const roleLabel = ROLE_LABEL[input.role];
  const head = { role: input.role, roleLabel };
  if (!input.connected) {
    return {
      ...head,
      status: "disconnected",
      statusLabel: "服务断开",
      statusDetail: "Codync 未连接，没有读到 worker_capabilities。恢复连接后再选择 Bot。",
      choices: [],
    };
  }
  if (!input.capabilities || !input.capabilities.levelKnown) {
    return {
      ...head,
      status: "unknown",
      statusLabel: "能力未知",
      statusDetail: input.capabilityDetail?.trim() || "worker_capabilities 没有返回可用的授权、派单能力或目录。",
      choices: [],
    };
  }

  const capabilities = input.capabilities;
  const callerCanDispatch = accessFromLevel(capabilities.level).canDispatch;
  const history = scopedHistory(input.history ?? [], input.draft);
  const preference = preferenceFor(input.role, input.draft, history);
  const rows = capabilities.bots.map((bot) =>
    describeBot({ bot, role: input.role, roleLabel, draft: input.draft, capabilities, history, preference }),
  );
  const missing = missingPreference(rows.map((row) => row.choice), preference, input.draft);
  const listed = missing ? [...rows, { choice: missing, score: -1 }] : rows;
  const selectable = listed.filter((item) => item.choice.selectable).sort((left, right) => right.score - left.score || left.choice.name.localeCompare(right.choice.name, "zh-CN"));
  const blocked = listed.filter((item) => !item.choice.selectable).sort(blockedOrder(preference));
  if (selectable[0]) {
    const choice = selectable[0].choice;
    selectable[0] = {
      ...selectable[0],
      choice: {
        ...choice,
        recommended: true,
        reasons: choice.reasons.map((reason, index) => (index === 0 ? reason.replace("可以担任", "建议担任") : reason)),
      },
    };
  }

  let status: BotSuggestStatus = "ready";
  let statusLabel = "可以选择";
  let statusDetail = `按授权、派单能力、工作目录和已知角色为${roleLabel}排序。建议不会自动派单。`;
  if (!callerCanDispatch) {
    status = "read-only";
    statusLabel = "只读";
    statusDetail = `当前授权是 ${capabilities.level}，只能查看，不能派单。`;
  } else if (selectable.length === 0) {
    status = "none";
    statusLabel = "无合格 Bot";
    statusDetail = `没有 Bot 同时满足${roleLabel}所需的授权、工作目录和已知角色。`;
  }

  return {
    ...head,
    status,
    statusLabel,
    statusDetail,
    choices: [...selectable, ...blocked].map((item) => item.choice),
  };
}

function scopedHistory(history: readonly BotAssignment[], draft: BotSuggestDraft): BotAssignment[] {
  const projectId = draft.projectId.trim();
  const groupId = draft.groupId.trim();
  if (!projectId || !groupId) return [];
  return history.filter((item) => item.projectId === projectId && item.groupId === groupId && item.botId.trim());
}

function preferenceFor(role: DispatchRole, draft: BotSuggestDraft, history: readonly BotAssignment[]): { id: string; name: string } {
  if (role === "review") {
    const found = [...history].reverse().find((item) => item.role === "review");
    return { id: found?.botId ?? "", name: "" };
  }
  const saved = [...history].reverse().find((item) => item.role === "implement");
  return { id: draft.botId.trim() || saved?.botId || "", name: draft.botName.trim() };
}

function matchesPreference(bot: Pick<WorkerBot, "botId" | "name">, preference: { id: string; name: string }): boolean {
  const id = preference.id.trim();
  const name = preference.name.trim();
  if (id && (bot.botId === id || bot.name === id)) return true;
  if (name && (bot.botId === name || bot.name === name)) return true;
  return false;
}

function describeBot(input: {
  bot: WorkerBot;
  role: DispatchRole;
  roleLabel: string;
  draft: BotSuggestDraft;
  capabilities: WorkerCapabilities;
  history: readonly BotAssignment[];
  preference: { id: string; name: string };
}): { choice: BotChoice; score: number } {
  const { bot, role, roleLabel, draft, capabilities, history, preference } = input;
  const effective = narrower(capabilities.level, bot.levelKnown ? bot.level : "deny");
  const access = bot.levelKnown ? accessFromLevel(effective) : { canRead: false, canDispatch: false };
  const allowed = allowedFolders(bot, capabilities);
  const draftFolder = draft.folder.trim();
  const legacy = isLegacyPreference(bot, draft);
  const preferred = matchesPreference(bot, preference);
  const directoryOk = draftFolder ? allowed.has(draftFolder) : Boolean(bot.folder.trim());
  const folderExact = Boolean(draftFolder) && bot.folder === draftFolder;
  const launchFolder = draftFolder && directoryOk ? draftFolder : bot.folder.trim();
  const known = knownRoles(bot, history, role, roleLabel);
  const roleOk = known.kind === "match" || known.kind === "unknown";
  const selectable = access.canDispatch && directoryOk && roleOk && bot.levelKnown;

  const reasons = [
    selectable ? `可以担任${roleLabel}。` : "不可选。",
    preferred ? `符合项目 ${draft.projectName || draft.projectId}、分组 ${draft.groupId} 的已有偏好。` : "",
    legacy ? "旧草稿没有单独的 Bot ID，按名称对齐到当前授权。" : "",
    authReason(bot, effective, access.canDispatch, preferred),
    directoryReason(bot, draftFolder, directoryOk, allowed),
    known.text,
  ].filter(Boolean);

  const choice: BotChoice = {
    botId: bot.botId,
    name: bot.name,
    folder: bot.folder,
    launchFolder,
    level: bot.levelKnown ? effective : "未知",
    selectable,
    recommended: false,
    reasons,
  };
  const score =
    (known.kind === "match" ? 1000 : 0) +
    (preferred ? 400 : 0) +
    (folderExact ? 200 : 0) +
    (LEVEL_RANK[effective] ?? 0) * 10;
  return { choice, score };
}

function authReason(bot: WorkerBot, effective: AccessLevel, canDispatch: boolean, preferred: boolean): string {
  if (!bot.levelKnown) return "派单能力未知，不能派单。";
  if (!canDispatch) {
    const revoked = preferred ? "授权已撤回。" : "";
    return `${revoked}当前授权是 ${effective}，只能查看，不能派单。`;
  }
  return `授权 ${effective}，可以派单。`;
}

function directoryReason(bot: WorkerBot, draftFolder: string, directoryOk: boolean, allowed: Set<string>): string {
  if (!draftFolder) {
    return bot.folder.trim()
      ? `旧草稿没有工作目录，确认后使用这个 Bot 当前目录 ${bot.folder}。`
      : "旧草稿没有工作目录，这个 Bot 也没有返回目录。";
  }
  if (!directoryOk) {
    const authorized = [...allowed].join("、") || "无";
    return `工作目录不符。草稿是 ${draftFolder}，这个 Bot 授权的目录是 ${authorized}。`;
  }
  if (bot.folder === draftFolder) return "工作目录与草稿一致。";
  return "草稿目录在当前授权范围内。";
}

function knownRoles(
  bot: WorkerBot,
  history: readonly BotAssignment[],
  role: DispatchRole,
  roleLabel: string,
): { kind: "match" | "mismatch" | "unknown" | "unreadable"; text: string } {
  if (bot.rolesKnown && bot.roles.length === 0) {
    return { kind: "unreadable", text: "返回的角色无法识别。" };
  }
  const returned = bot.rolesKnown ? bot.roles : [];
  const remembered = uniqueRoles(history.filter((item) => item.botId === bot.botId).map((item) => item.role));
  const roles = returned.length > 0 ? returned : remembered;
  if (roles.length === 0) return { kind: "unknown", text: "没有返回已知角色，排在有角色的 Bot 之后，需要你确认。" };
  if (!roles.includes(role)) {
    return { kind: "mismatch", text: `已知角色是${roles.map((item) => ROLE_LABEL[item]).join("、")}，这次要选${roleLabel}。` };
  }
  return { kind: "match", text: `已知角色包含${roleLabel}。` };
}

function uniqueRoles(roles: readonly DispatchRole[]): DispatchRole[] {
  const found: DispatchRole[] = [];
  for (const role of roles) {
    if (!found.includes(role)) found.push(role);
  }
  return found;
}

function missingPreference(rows: BotChoice[], preference: { id: string; name: string }, draft: BotSuggestDraft): BotChoice | null {
  const id = preference.id.trim();
  if (!id && !preference.name.trim()) return null;
  if (rows.some((row) => matchesPreference(row, preference))) return null;
  const label = preference.name.trim() || draft.botName.trim() || id;
  return {
    botId: id || label,
    name: label,
    folder: draft.folder,
    launchFolder: draft.folder,
    level: "未返回",
    selectable: false,
    recommended: false,
    reasons: [
      "不可选。",
      "这个 Bot 不在这次 worker_capabilities 返回的授权里。",
      draft.botId.trim() === draft.botName.trim() ? "旧草稿里的偏好没有对上当前授权。" : "",
    ].filter(Boolean),
  };
}

function allowedFolders(bot: WorkerBot, capabilities: WorkerCapabilities): Set<string> {
  return new Set([bot.folder, ...bot.projects, ...capabilities.folders].map((item) => item.trim()).filter(Boolean));
}

function narrower(left: AccessLevel, right: AccessLevel): AccessLevel {
  return LEVEL_RANK[left] <= LEVEL_RANK[right] ? left : right;
}

function blockedOrder(preference: { id: string; name: string }): (left: { choice: BotChoice }, right: { choice: BotChoice }) => number {
  return (left, right) => {
    const leftPreferred = matchesPreference(left.choice, preference) ? 0 : 1;
    const rightPreferred = matchesPreference(right.choice, preference) ? 0 : 1;
    return leftPreferred - rightPreferred || left.choice.name.localeCompare(right.choice.name, "zh-CN");
  };
}

function isLegacyPreference(bot: WorkerBot, draft: BotSuggestDraft): boolean {
  const saved = draft.botId.trim();
  if (!saved || saved === bot.botId) return false;
  return bot.name === saved || bot.name === draft.botName.trim();
}
