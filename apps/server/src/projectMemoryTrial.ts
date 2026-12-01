import {
  adaptProjectMemoryTrial,
  createProjectMemorySample,
  parseProjectMemoryTrialRequest,
  projectMemoryTrialTool,
  resolveProjectMemoryBinding,
  type ProjectMemoryProjectRef,
  type ProjectMemoryTrialView,
} from "@graphiti-ui/domain";
import { dispatchProjectMemory } from "./projectMemoryMcp.js";
import { createProjectMemoryService } from "./projectMemory.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/**
 * 设置页的只读试用。每一跳都重新解析项目绑定，再调用连接器已有的三个工具。
 * 不启动新的写入，也不把上一跳的正文带到下一跳。
 */
export async function runProjectMemoryTrial(input: {
  projects: readonly ProjectMemoryProjectRef[];
  body: unknown;
  now: () => Date;
  callToolFor: (mode: "sample" | "live") => ToolCaller;
}): Promise<ProjectMemoryTrialView> {
  const request = parseProjectMemoryTrialRequest(input.body);
  const binding = resolveProjectMemoryBinding(request, input.projects);
  const now = input.now();
  const service = createProjectMemoryService({
    groupId: binding.groupId,
    mode: request.mode,
    sample: createProjectMemorySample(now),
    callTool: input.callToolFor(request.mode),
    now: () => now,
  });
  const call = projectMemoryTrialTool(request);
  const rpc = await dispatchProjectMemory(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: call.name, arguments: call.arguments },
    },
    service,
  );
  return adaptProjectMemoryTrial({
    binding,
    mode: request.mode,
    step: request.step,
    query: request.step === "query" ? request.query : "",
    rpc,
    now,
  });
}
