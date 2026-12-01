import { normalizeGroupId } from "./args.js";
import { LoopbackError, SettingsError } from "./errors.js";
import { normalizeMcpUrl } from "./loopback.js";
import { redact } from "./redact.js";
import {
  PROJECT_MEMORY_BOUND_BODY,
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_BOUND_TEXT,
  PROJECT_MEMORY_EXPIRED_TEXT,
  PROJECT_MEMORY_GROUP_ENV,
  PROJECT_MEMORY_MODE_ENV,
  PROJECT_MEMORY_OTHER_BODY,
  PROJECT_MEMORY_OTHER_GROUP,
  PROJECT_MEMORY_OTHER_TEXT,
  PROJECT_MEMORY_URL_ENV,
} from "./projectMemory.js";

/** Codync 要启动的文件名。服务器只解析这一个构建产物，不接受别的入口。 */
export const PROJECT_MEMORY_ENTRY_FILE = "projectMemoryMcp.js";

export const PROJECT_MEMORY_SETUP_KEYS = ["projectId", "groupId", "mode"] as const;

export interface ProjectMemorySetupRequest {
  projectId: string;
  groupId: string;
  mode: "sample" | "live";
}

export interface ProjectMemoryProjectRef {
  id: string;
  name: string;
  groupId: string;
}

export interface ProjectMemoryBinding {
  projectId: string | null;
  projectName: string | null;
  groupId: string;
}

export interface ProjectMemoryProbeFact {
  uuid: string;
  fact: string;
  groupId: string;
  temporalLabel: string;
}

export interface ProjectMemoryConnectorServer {
  command: "node";
  args: [string];
  env: Record<string, string>;
}

export interface ProjectMemoryConnectorConfig {
  mcpServers: {
    "graphiti-project-memory": ProjectMemoryConnectorServer;
  };
}

const SETUP_KEYS = new Set<string>(PROJECT_MEMORY_SETUP_KEYS);

export function parseProjectMemorySetupRequest(input: unknown): ProjectMemorySetupRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SettingsError("配置请求必须是对象");
  }
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !SETUP_KEYS.has(key))) {
    throw new SettingsError("不会接受命令、可执行文件路径、凭据或任意地址。入口和 Graphiti 地址由服务器决定。");
  }
  const mode = raw.mode;
  if (mode !== "sample" && mode !== "live") {
    throw new SettingsError("GRAPHITI_MEMORY_MODE 必须是 sample 或 live，没有默认模式。");
  }
  return {
    projectId: optionalLine(raw.projectId, "项目"),
    groupId: optionalLine(raw.groupId, "分组"),
    mode,
  };
}

export function resolveProjectMemoryBinding(
  request: ProjectMemorySetupRequest,
  projects: readonly ProjectMemoryProjectRef[],
): ProjectMemoryBinding {
  const projectId = request.projectId.trim();
  if (projectId) {
    const project = projects.find((item) => item.id === projectId);
    if (!project) throw new SettingsError("没有这个项目");
    const bound = normalizeGroupId(project.groupId);
    const typed = request.groupId.trim();
    if (typed && normalizeGroupId(typed) !== bound) {
      throw new SettingsError("已选项目使用它自己绑定的分组，不能改成别的分组。");
    }
    return { projectId: project.id, projectName: project.name, groupId: bound };
  }
  if (!request.groupId.trim()) {
    throw new SettingsError("没有选择项目时必须填写分组，不会回退到 main。");
  }
  return { projectId: null, projectName: null, groupId: normalizeGroupId(request.groupId) };
}

export function buildProjectMemoryConnectorConfig(input: {
  groupId: string;
  mode: "sample" | "live";
  entryPoint: string;
  mcpUrl: string;
}): ProjectMemoryConnectorConfig {
  if (input.mode !== "sample" && input.mode !== "live") {
    throw new SettingsError("GRAPHITI_MEMORY_MODE 必须是 sample 或 live，没有默认模式。");
  }
  const entryPoint = assertFixedEntry(input.entryPoint);
  let mcpUrl: string;
  try {
    mcpUrl = normalizeMcpUrl(input.mcpUrl);
  } catch (error) {
    if (error instanceof LoopbackError) throw new SettingsError(error.message);
    throw error;
  }
  const env: Record<string, string> = {
    [PROJECT_MEMORY_GROUP_ENV]: normalizeGroupId(input.groupId),
    [PROJECT_MEMORY_MODE_ENV]: input.mode,
  };
  if (input.mode === "live") env[PROJECT_MEMORY_URL_ENV] = mcpUrl;
  return {
    mcpServers: {
      "graphiti-project-memory": {
        command: "node",
        args: [entryPoint],
        env,
      },
    },
  };
}

export function formatProjectMemoryConnectorConfig(config: ProjectMemoryConnectorConfig): string {
  return JSON.stringify(config, null, 2);
}

export function projectMemoryPasteSteps(input: {
  entryReady: boolean;
  mode: "sample" | "live" | null;
  mcpUrl: string;
}): string[] {
  const steps = [
    "在运行这个控制台的机器上，于仓库根目录执行 npm ci 和 npm run build，生成 projectMemoryMcp.js。",
    "打开 Codync，进入 Extensions → Connectors → Custom connector → Config。",
    "把生成的 JSON 整段粘贴进去。不要改 command，也不要换成别的可执行文件或路径。",
    "args 里的路径是这台机器上的构建产物。换一台电脑要在那台电脑上重新构建，再从那台电脑的设置页重新生成。",
  ];
  if (!input.entryReady) {
    steps.unshift("当前还没有构建产物。Codync 现在启动不了这个连接器，先完成上面的构建。");
  }
  if (input.mode === "sample") {
    steps.push("当前是样例模式，不需要本机 Graphiti 进程。");
  } else if (input.mode === "live") {
    steps.push(`当前是实时模式。Graphiti 地址用设置里保存的回环地址 ${input.mcpUrl}，请求里另写的地址不会被采用。`);
  } else {
    steps.push("生成前要显式选择样例或实时。样例不连接 Graphiti；实时只用设置里的回环地址。");
  }
  steps.push("保存后，连接器只应列出 query_project_memory、get_project_fact、trace_project_sources。向 Bot 提问时不要再传分组。");
  return steps;
}

/** 绑定分组之外的样例正文。出现在结果里就是串组。 */
export function projectMemoryForeignTexts(groupId: string): string[] {
  const alpha = [PROJECT_MEMORY_BOUND_TEXT, PROJECT_MEMORY_EXPIRED_TEXT, PROJECT_MEMORY_BOUND_BODY];
  const beta = [PROJECT_MEMORY_OTHER_TEXT, PROJECT_MEMORY_OTHER_BODY];
  if (groupId === PROJECT_MEMORY_BOUND_GROUP) return beta;
  if (groupId === PROJECT_MEMORY_OTHER_GROUP) return alpha;
  return [...alpha, ...beta];
}

export function isolateProjectMemoryFacts(
  groupId: string,
  facts: readonly ProjectMemoryProbeFact[],
): { isolated: true; facts: ProjectMemoryProbeFact[] } | { isolated: false } {
  const serialized = JSON.stringify(facts);
  if (projectMemoryForeignTexts(groupId).some((text) => serialized.includes(text))) return { isolated: false };
  if (facts.some((fact) => fact.groupId !== groupId)) return { isolated: false };
  return {
    isolated: true,
    facts: facts.map((fact) => ({
      uuid: fact.uuid,
      fact: fact.fact,
      groupId: fact.groupId,
      temporalLabel: fact.temporalLabel,
    })),
  };
}

function optionalLine(value: unknown, field: string): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length > 80) throw new SettingsError(`${field} 过长`);
  if (/[\r\n\0]/.test(trimmed)) throw new SettingsError(`${field} 不能包含换行`);
  if (redact(trimmed) !== trimmed) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
  return trimmed;
}

function assertFixedEntry(entryPoint: string): string {
  const trimmed = entryPoint.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) throw new SettingsError("连接器入口不合法");
  const base = trimmed.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  if (base !== PROJECT_MEMORY_ENTRY_FILE) {
    throw new SettingsError("连接器入口必须是服务器解析的 projectMemoryMcp.js");
  }
  const absolute = trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed);
  if (!absolute) throw new SettingsError("连接器入口必须是绝对路径");
  return trimmed;
}
