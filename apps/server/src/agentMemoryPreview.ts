import {
  McpCallError,
  SettingsError,
  agentMemoryConnection,
  agentMemoryReader,
  classifyAgentMemoryAuth,
  createProjectMemorySample,
  isolateProjectMemoryFacts,
  parseAgentMemoryRequest,
  parseWorkerCapabilities,
  redact,
  resolveAgentMemoryScope,
  type AgentMemoryFact,
  type AgentMemoryPreview,
  type AgentMemoryProject,
  type WorkerCapabilities,
} from "@graphiti-ui/domain";
import { createProjectMemoryService } from "./projectMemory.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/**
 * 只读预览。分组来自已保存的项目，授权来自这一次读到的 worker_capabilities。
 * 查询走项目记忆服务；读取身份是控制台，不是所选 Bot。
 */
export async function previewAgentMemory(input: {
  request: unknown;
  projects: readonly AgentMemoryProject[];
  capabilities: WorkerCapabilities | null;
  mode: "sample" | "live";
  now: () => Date;
  callTool: ToolCaller;
}): Promise<AgentMemoryPreview> {
  const request = parseAgentMemoryRequest(input.request);
  const scope = resolveAgentMemoryScope(request, input.projects);
  const auth = classifyAgentMemoryAuth(scope.botId, input.capabilities);
  const connection = agentMemoryConnection();
  const base = {
    scope,
    auth,
    connection,
    mode: input.mode,
    reader: null,
    facts: [] as AgentMemoryFact[],
    empty: false,
  };
  if (auth.state !== "allowed") {
    return {
      ...base,
      preview: "skipped",
      previewDetail: auth.state === "unknown" ? "授权未知，没有发起试读。" : "无权限，没有发起试读。",
    };
  }

  const reader = agentMemoryReader(input.mode);
  try {
    const service = createProjectMemoryService({
      groupId: scope.groupId,
      mode: input.mode,
      sample: createProjectMemorySample(input.now()),
      callTool: input.callTool,
      now: input.now,
    });
    const result = await service.query(scope.projectName, 10);
    const facts = result.facts.map((fact) => ({
      uuid: fact.uuid,
      fact: fact.fact,
      name: fact.name,
      groupId: fact.groupId,
      temporalLabel: fact.temporalLabel,
    }));
    const isolated = isolateProjectMemoryFacts(scope.groupId, facts);
    if (!isolated.isolated || facts.some((fact) => fact.groupId !== scope.groupId)) {
      return {
        ...base,
        reader,
        preview: "failed",
        previewDetail: "查询结果没有通过分组隔离，正文已丢弃。不能标成该 Bot 可读。",
      };
    }
    return {
      ...base,
      reader,
      facts,
      empty: isolated.facts.length === 0,
      preview: "ready",
      previewDetail:
        isolated.facts.length === 0
          ? `在分组 ${scope.groupId} 里按项目名查询，没有事实。这是空结果。读取身份是${reader.label}，不能标成该 Bot 可读。`
          : `在分组 ${scope.groupId} 里读到 ${isolated.facts.length} 条。读取身份是${reader.label}，不能标成该 Bot 可读。`,
    };
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : "试读失败");
    const unavailable = error instanceof McpCallError || /timeout|超时|未连接|不可用/i.test(message);
    return {
      ...base,
      reader,
      preview: "failed",
      previewDetail: unavailable
        ? `试读没有完成：${message || "Graphiti 没有响应"}。这不是空结果。读取身份是${reader.label}，不能标成该 Bot 可读。`
        : `试读没有完成：${message || "查询失败"}。读取身份是${reader.label}，不能标成该 Bot 可读。`,
    };
  }
}

export function readAgentCapabilities(load: (() => Promise<unknown>) | undefined): Promise<WorkerCapabilities | null> {
  if (!load) return Promise.resolve(null);
  return load()
    .then((raw) => {
      if (raw == null) return null;
      try {
        return parseWorkerCapabilities(raw);
      } catch (error) {
        if (error instanceof SettingsError) return null;
        return null;
      }
    })
    .catch(() => null);
}
