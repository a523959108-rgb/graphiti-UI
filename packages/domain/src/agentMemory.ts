import { normalizeGroupId } from "./args.js";
import type { AccessLevel, WorkerCapabilities } from "./dispatch.js";
import { SettingsError } from "./errors.js";
import { accessFromLevel } from "./integrationDiagnostic.js";
import { redact } from "./redact.js";

/**
 * 项目工作台里的 Agent 可见记忆。
 * 授权只反映当前 worker_capabilities。控制台自己的样例或已保存连接不能写成该 Bot 可读。
 */

export const AGENT_MEMORY_AUTH_LABEL = {
  allowed: "当前配置允许试读",
  denied: "无权限",
  unknown: "授权未知",
} as const;

export const AGENT_MEMORY_UNVERIFIED_LABEL = "尚未做真实连接验证";

export const AGENT_MEMORY_READER_LABEL = {
  "console-sample": "控制台样例记忆",
  "console-live": "控制台已保存的 Graphiti 连接",
} as const;

export type AgentMemoryAuthState = keyof typeof AGENT_MEMORY_AUTH_LABEL;
export type AgentMemoryReaderKind = keyof typeof AGENT_MEMORY_READER_LABEL;

const REQUEST_KEYS = new Set(["projectId", "botId"]);
const RANK: Record<AccessLevel, number> = { deny: 0, read: 1, ask: 2, auto: 3, allow: 4 };

export interface AgentMemoryRequest {
  projectId: string;
  botId: string;
}

export interface AgentMemoryProject {
  id: string;
  name: string;
  groupId: string;
  botId: string;
  botName: string;
}

export interface AgentMemoryScope {
  projectId: string;
  projectName: string;
  groupId: string;
  botId: string;
  botName: string;
  savedBotId: string;
  savedBotName: string;
  botMatchesProject: boolean;
}

export interface AgentMemoryAuth {
  state: AgentMemoryAuthState;
  label: (typeof AGENT_MEMORY_AUTH_LABEL)[AgentMemoryAuthState];
  detail: string;
}

export interface AgentMemoryConnection {
  verified: false;
  label: typeof AGENT_MEMORY_UNVERIFIED_LABEL;
  detail: string;
}

export interface AgentMemoryReader {
  kind: AgentMemoryReaderKind;
  label: (typeof AGENT_MEMORY_READER_LABEL)[AgentMemoryReaderKind];
  /** 只有服务端以该 Bot 的权限完成读取时才为 true。控制台试读始终是 false。 */
  botReadable: false;
}

export interface AgentMemoryFact {
  uuid: string;
  fact: string;
  name: string;
  groupId: string;
  temporalLabel: string;
}

export type AgentMemoryPreviewState = "skipped" | "ready" | "failed";

export interface AgentMemoryPreview {
  scope: AgentMemoryScope;
  auth: AgentMemoryAuth;
  connection: AgentMemoryConnection;
  reader: AgentMemoryReader | null;
  mode: "sample" | "live";
  facts: AgentMemoryFact[];
  empty: boolean;
  preview: AgentMemoryPreviewState;
  previewDetail: string;
}

export function parseAgentMemoryRequest(input: unknown): AgentMemoryRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SettingsError("试读请求必须是对象");
  }
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !REQUEST_KEYS.has(key))) {
    throw new SettingsError("分组由项目决定，请求不能改分组，也不能带命令或凭据。");
  }
  const projectId = line(raw.projectId, "项目");
  const botId = line(raw.botId, "Bot");
  if (!projectId) throw new SettingsError("先选择项目");
  if (!botId) throw new SettingsError("先选择一个已有的 Bot");
  return { projectId, botId };
}

export function resolveAgentMemoryScope(
  request: AgentMemoryRequest,
  projects: readonly AgentMemoryProject[],
): AgentMemoryScope {
  const project = projects.find((item) => item.id === request.projectId);
  if (!project) throw new SettingsError("没有这个项目");
  const groupId = normalizeGroupId(project.groupId);
  const savedBotId = project.botId.trim();
  const botId = request.botId.trim();
  const botMatchesProject = botId === savedBotId;
  return {
    projectId: project.id,
    projectName: project.name,
    groupId,
    botId,
    botName: botMatchesProject ? project.botName.trim() || savedBotId : botId,
    savedBotId,
    savedBotName: project.botName.trim() || savedBotId,
    botMatchesProject,
  };
}

export function classifyAgentMemoryAuth(botId: string, capabilities: WorkerCapabilities | null): AgentMemoryAuth {
  if (!capabilities) {
    return {
      state: "unknown",
      label: AGENT_MEMORY_AUTH_LABEL.unknown,
      detail: "没有读到可用的 worker_capabilities，授权未知。这不是无权限。",
    };
  }
  if (!capabilities.levelKnown) {
    return {
      state: "unknown",
      label: AGENT_MEMORY_AUTH_LABEL.unknown,
      detail: "worker_capabilities 没有返回当前授权级别，授权未知。",
    };
  }
  const bot = capabilities.bots.find((item) => item.botId === botId.trim());
  if (!bot) {
    return {
      state: "denied",
      label: AGENT_MEMORY_AUTH_LABEL.denied,
      detail: "这个 Bot 不在当前授权列表里。",
    };
  }
  if (!bot.levelKnown) {
    return {
      state: "unknown",
      label: AGENT_MEMORY_AUTH_LABEL.unknown,
      detail: "这个 Bot 没有返回授权级别，授权未知。不能把它当成无权限，也不会试读。",
    };
  }
  const effective = RANK[capabilities.level] <= RANK[bot.level] ? capabilities.level : bot.level;
  if (!accessFromLevel(effective).canRead) {
    return {
      state: "denied",
      label: AGENT_MEMORY_AUTH_LABEL.denied,
      detail: `当前授权是 ${effective}，无权限试读。`,
    };
  }
  return {
    state: "allowed",
    label: AGENT_MEMORY_AUTH_LABEL.allowed,
    detail: `按当前 worker_capabilities，授权 ${effective} 允许试读。这只说明配置允许，还没有用该 Bot 的身份连接 Graphiti。`,
  };
}

export function agentMemoryConnection(): AgentMemoryConnection {
  return {
    verified: false,
    label: AGENT_MEMORY_UNVERIFIED_LABEL,
    detail: "尚未用所选 Bot 的权限连接 Graphiti。配置允许试读也不等于已经做过真实连接验证。",
  };
}

export function agentMemoryReader(mode: "sample" | "live"): AgentMemoryReader {
  const kind: AgentMemoryReaderKind = mode === "sample" ? "console-sample" : "console-live";
  return {
    kind,
    label: AGENT_MEMORY_READER_LABEL[kind],
    botReadable: false,
  };
}

/**
 * 切项目、分组或 Bot 后丢掉旧事实。
 * 在途响应若对不上当前选择，也不采用。事实分组必须和这次范围一致。
 */
export function acceptAgentMemoryPreview(
  issued: { projectId: string; groupId: string; botId: string },
  current: { projectId: string; groupId: string; botId: string },
  response: AgentMemoryPreview,
): AgentMemoryPreview | null {
  if (
    issued.projectId !== current.projectId ||
    issued.groupId !== current.groupId ||
    issued.botId !== current.botId
  ) {
    return null;
  }
  if (response.scope.projectId !== current.projectId.trim() || response.scope.botId !== current.botId.trim()) {
    return null;
  }
  const groupId = response.scope.groupId;
  const facts = response.facts.filter((fact) => fact.groupId === groupId);
  if (facts.length !== response.facts.length) {
    return {
      ...response,
      facts: [],
      empty: false,
      preview: "failed",
      previewDetail: "返回的事实不属于这次的分组，已丢弃。",
      reader: response.reader,
      connection: agentMemoryConnection(),
    };
  }
  return {
    ...response,
    facts,
    connection: agentMemoryConnection(),
  };
}

function line(value: unknown, field: string): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new SettingsError(`${field}必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length > 80) throw new SettingsError(`${field}过长`);
  if (/[\r\n\0]/.test(trimmed)) throw new SettingsError(`${field}不能包含换行`);
  if (redact(trimmed) !== trimmed) throw new SettingsError(`${field}看起来像密钥，已拒绝`);
  return trimmed;
}
