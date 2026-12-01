import {
  PROJECT_MEMORY_NAME,
  PROJECT_MEMORY_TOOLS,
  createProjectMemorySample,
  isolateProjectMemoryFacts,
  projectMemoryForeignTexts,
  redact,
  type ProjectMemoryProbeFact,
} from "@graphiti-ui/domain";
import { createProjectMemoryService } from "./projectMemory.js";
import { dispatchProjectMemory } from "./projectMemoryMcp.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export type ProjectMemoryProbeOutcome = "missing-build" | "unavailable" | "zero" | "success" | "error";

export interface ProjectMemoryProbeView {
  outcome: ProjectMemoryProbeOutcome;
  title: string;
  detail: string;
  groupId: string;
  mode: "sample" | "live";
  query: string;
  tools: string[];
  facts: ProjectMemoryProbeFact[];
  isolated: boolean;
}

export async function runProjectMemoryProbe(input: {
  groupId: string;
  mode: "sample" | "live";
  query?: string;
  entryPoint: string;
  entryReady: boolean;
  now: () => Date;
  callTool: ToolCaller;
}): Promise<ProjectMemoryProbeView> {
  const query = input.query?.trim() || PROJECT_MEMORY_NAME;
  const base = {
    groupId: input.groupId,
    mode: input.mode,
    query,
    tools: [] as string[],
    facts: [] as ProjectMemoryProbeFact[],
    isolated: true,
  };
  if (!input.entryReady) {
    return {
      ...base,
      outcome: "missing-build",
      title: "还没有构建产物",
      detail: `找不到 ${input.entryPoint}。在仓库根目录运行 npm run build 后再测。这次没有启动连接器，也没有连接 Graphiti。`,
    };
  }

  const service = createProjectMemoryService({
    groupId: input.groupId,
    mode: input.mode,
    sample: createProjectMemorySample(input.now()),
    callTool: input.callTool,
    now: input.now,
  });
  const initialized = asRpc(
    await dispatchProjectMemory(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "graphiti-ui", version: "0.1.0" },
        },
      },
      service,
    ),
  );
  if (initialized.error) {
    return failed(base, "连接器没有完成 initialize", initialized.error.message ?? "");
  }
  if (initialized.result?.serverInfo?.name !== "graphiti-project-memory") {
    return failed(base, "initialize 没有返回连接器名称", "");
  }

  const listed = asRpc(await dispatchProjectMemory({ jsonrpc: "2.0", id: 2, method: "tools/list" }, service));
  const listedTools = readTools(listed.result?.tools);
  if (listed.error || listedTools.names.join(",") !== PROJECT_MEMORY_TOOLS.join(",")) {
    return {
      ...base,
      tools: listedTools.names,
      outcome: "error",
      title: "工具列表不对",
      detail: "连接器应只提供 query_project_memory、get_project_fact、trace_project_sources 这三个只读工具。",
      isolated: false,
    };
  }
  if (!listedTools.readOnly || listedTools.groupField) {
    return {
      ...base,
      tools: listedTools.names,
      outcome: "error",
      title: "工具列表不对",
      detail: "这三个工具必须是只读，参数里不能出现分组字段。",
      isolated: false,
    };
  }

  const queried = asRpc(
    await dispatchProjectMemory(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "query_project_memory", arguments: { project: query, limit: 10 } },
      },
      service,
    ),
  );
  const withTools = { ...base, tools: listedTools.names };
  if (queried.error) return failed(withTools, "分组查询没有完成", queried.error.message ?? "");
  const content = queried.result?.structuredContent;
  if (queried.result?.isError) {
    const message = typeof content?.error === "string" ? content.error : "";
    return failed(withTools, "分组查询没有完成", message);
  }
  const facts = readFacts(content);
  const isolated = isolateProjectMemoryFacts(input.groupId, facts);
  if (!isolated.isolated) {
    return {
      ...withTools,
      outcome: "error",
      title: "出现了其他分组的内容",
      detail: "查询结果没有通过分组隔离，正文已丢弃。",
      facts: [],
      isolated: false,
    };
  }
  if (facts.length === 0) {
    return {
      ...withTools,
      outcome: "zero",
      title: "没有命中",
      detail: `连接器已响应。在分组 ${input.groupId} 里查询「${query}」没有事实。这是空结果，不是服务中断，也没有带出其他分组的正文。`,
      facts: [],
    };
  }
  return {
    ...withTools,
    outcome: "success",
    title: "连接器可用",
    detail: "initialize、tools/list 和分组查询都已通过。返回的事实都属于绑定分组，另一分组的正文没有出现。",
    facts: isolated.facts,
  };
}

function failed(
  base: Omit<ProjectMemoryProbeView, "outcome" | "title" | "detail">,
  title: string,
  message: string,
): ProjectMemoryProbeView {
  const redacted = safeMessage(base.groupId, message);
  if (isUnavailable(redacted)) {
    return {
      ...base,
      outcome: "unavailable",
      title: "Graphiti 服务不可用",
      detail: "实时模式要连接设置里的回环地址，这次连不上。这不是空结果。",
      facts: [],
    };
  }
  return {
    ...base,
    outcome: "error",
    title,
    detail: redacted || "连接器返回了失败，没有把它当成空结果。",
    facts: [],
  };
}

function isUnavailable(message: string): boolean {
  return /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|fetch failed|network|socket|aborted|timeout|超时|MCP HTTP|无法连接/i.test(
    message,
  );
}

function safeMessage(groupId: string, message: string): string {
  const redacted = redact(message).replace(/\s+/g, " ").trim().slice(0, 240);
  if (!redacted) return "";
  if (projectMemoryForeignTexts(groupId).some((text) => redacted.includes(text))) {
    return "连接器返回了失败，说明里含有其他分组的内容，已省略。";
  }
  return redacted;
}

interface RpcMessage {
  result?: {
    serverInfo?: { name?: string };
    tools?: unknown;
    isError?: boolean;
    structuredContent?: { error?: unknown; facts?: unknown };
  };
  error?: { message?: string };
}

function asRpc(value: unknown): RpcMessage {
  if (!value || typeof value !== "object") return {};
  return value as RpcMessage;
}

function readTools(value: unknown): { names: string[]; readOnly: boolean; groupField: boolean } {
  if (!Array.isArray(value)) return { names: [], readOnly: false, groupField: false };
  const names: string[] = [];
  let readOnly = value.length > 0;
  for (const item of value) {
    if (!item || typeof item !== "object") {
      readOnly = false;
      continue;
    }
    const record = item as {
      name?: unknown;
      annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown };
    };
    if (typeof record.name === "string") names.push(record.name);
    const annotations = record.annotations;
    if (!annotations || annotations.readOnlyHint !== true || annotations.destructiveHint !== false) readOnly = false;
  }
  return {
    names,
    readOnly,
    groupField: /"(?:group_id|group_ids|groupId|groupIds|group)"/.test(JSON.stringify(value)),
  };
}

function readFacts(value: unknown): ProjectMemoryProbeFact[] {
  if (!value || typeof value !== "object") return [];
  const facts = (value as { facts?: unknown }).facts;
  if (!Array.isArray(facts)) return [];
  const parsed: ProjectMemoryProbeFact[] = [];
  for (const item of facts) {
    if (!item || typeof item !== "object") continue;
    const fact = item as { uuid?: unknown; fact?: unknown; groupId?: unknown; temporalLabel?: unknown };
    parsed.push({
      uuid: typeof fact.uuid === "string" ? fact.uuid : "",
      fact: typeof fact.fact === "string" ? fact.fact : "",
      groupId: typeof fact.groupId === "string" ? fact.groupId : "",
      temporalLabel: typeof fact.temporalLabel === "string" ? fact.temporalLabel : "",
    });
  }
  return parsed;
}
