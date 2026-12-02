import {
  McpCallError,
  SettingsError,
  buildProjectMemoryConnectorConfig,
  formatProjectMemoryConnectorConfig,
  parseProjectMemorySetupRequest,
  parseAgentMemoryRequest,
  projectMemoryPasteSteps,
  resolveProjectMemoryBinding,
  stripSensitive,
  type AgentMemoryProject,
  type ProjectMemoryProjectRef,
} from "@graphiti-ui/domain";
import { previewAgentMemory, readAgentCapabilities } from "./agentMemoryPreview.js";
import type { Hono } from "hono";
import { fetchTransport, McpClient } from "./mcpClient.js";
import type { LogBuffer } from "./logBuffer.js";
import { resolveProjectMemoryEntry, type ProjectMemoryEntry } from "./projectMemoryEntry.js";
import { runProjectMemoryProbe } from "./projectMemoryProbe.js";
import type { SettingsStore } from "./settingsStore.js";
import type { TaskPrepStore } from "./taskPrepStore.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface ProjectMemoryRouteDeps {
  logs: LogBuffer;
  settings: SettingsStore;
  taskPrep: TaskPrepStore;
  now: () => Date;
  /** 测试注入。生产环境不传，入口和实时调用都由服务器自己决定。 */
  resolveEntry?: () => ProjectMemoryEntry;
  callTool?: ToolCaller;
  /** 这一次的 worker_capabilities。没有接线或读失败时，可见记忆标成授权未知，不试读。 */
  readCapabilities?: () => Promise<unknown>;
}

/**
 * 设置页用来生成 Codync 配置，并按用户点击做一次只读测试。
 * 请求里不能带命令、可执行文件、凭据或地址。
 */
export function mountProjectMemoryRoutes(app: Hono, deps: ProjectMemoryRouteDeps): void {
  app.get("/api/project-memory/setup", (c) => {
    const entry = entryOf(deps);
    return c.json(
      stripSensitive({
        projects: projectsOf(deps),
        mcpUrl: deps.settings.current.mcpUrl,
        entryPoint: entry.entryPoint,
        entryReady: entry.entryReady,
        steps: projectMemoryPasteSteps({
          entryReady: entry.entryReady,
          mode: null,
          mcpUrl: deps.settings.current.mcpUrl,
        }),
        note: "没有选择项目时必须填写分组，不会回退到 main。",
      }),
    );
  });

  app.post("/api/project-memory/config", async (c) => {
    const request = parseProjectMemorySetupRequest(await readJson(c));
    const binding = resolveProjectMemoryBinding(request, projectsOf(deps));
    const entry = entryOf(deps);
    const mcpUrl = deps.settings.current.mcpUrl;
    const config = buildProjectMemoryConnectorConfig({
      groupId: binding.groupId,
      mode: request.mode,
      entryPoint: entry.entryPoint,
      mcpUrl,
    });
    deps.logs.push("项目记忆", true, `生成配置 ${request.mode}，分组 ${binding.groupId}`);
    return c.json(
      stripSensitive({
        ...binding,
        mode: request.mode,
        mcpUrl,
        entryPoint: entry.entryPoint,
        entryReady: entry.entryReady,
        config,
        configText: formatProjectMemoryConnectorConfig(config),
        steps: projectMemoryPasteSteps({ entryReady: entry.entryReady, mode: request.mode, mcpUrl }),
      }),
    );
  });

  app.post("/api/project-memory/test", async (c) => {
    const request = parseProjectMemorySetupRequest(await readJson(c));
    const binding = resolveProjectMemoryBinding(request, projectsOf(deps));
    const entry = entryOf(deps);
    const probe = await runProjectMemoryProbe({
      groupId: binding.groupId,
      mode: request.mode,
      entryPoint: entry.entryPoint,
      entryReady: entry.entryReady,
      now: deps.now,
      callTool: callToolFor(deps, request.mode),
    });
    const ok = probe.outcome === "success" || probe.outcome === "zero";
    deps.logs.push("项目记忆", ok, `${probe.title}，分组 ${binding.groupId}`);
    return c.json(
      stripSensitive({
        ...probe,
        projectId: binding.projectId,
        projectName: binding.projectName,
        mcpUrl: deps.settings.current.mcpUrl,
        entryPoint: entry.entryPoint,
        entryReady: entry.entryReady,
      }),
    );
  });

  app.post("/api/project-memory/visibility", async (c) => {
    const request = await readJson(c);
    parseAgentMemoryRequest(request);
    const capabilities = await readAgentCapabilities(deps.readCapabilities);
    const preview = await previewAgentMemory({
      request,
      projects: agentProjects(deps),
      capabilities,
      mode: deps.settings.current.mode,
      now: deps.now,
      callTool: callToolFor(deps, deps.settings.current.mode),
    });
    const ok = preview.preview !== "failed";
    deps.logs.push("项目记忆", ok, `${preview.auth.label}，分组 ${preview.scope.groupId}，${preview.facts.length} 条`);
    return c.json(stripSensitive(preview));
  });
}

function projectsOf(deps: ProjectMemoryRouteDeps): ProjectMemoryProjectRef[] {
  return agentProjects(deps).map((project) => ({
    id: project.id,
    name: project.name,
    groupId: project.groupId,
  }));
}

function agentProjects(deps: ProjectMemoryRouteDeps): AgentMemoryProject[] {
  return deps.taskPrep.book.listProjects().map((project) => ({
    id: project.id,
    name: project.name,
    groupId: project.groupId,
    botId: project.botId,
    botName: project.botName,
  }));
}

function entryOf(deps: ProjectMemoryRouteDeps): ProjectMemoryEntry {
  return deps.resolveEntry ? deps.resolveEntry() : resolveProjectMemoryEntry();
}

function callToolFor(deps: ProjectMemoryRouteDeps, mode: "sample" | "live"): ToolCaller {
  if (deps.callTool) return deps.callTool;
  if (mode === "sample") {
    return async () => {
      throw new McpCallError("样例模式不应调用 MCP");
    };
  }
  const client = new McpClient(fetchTransport(fetch), () => deps.settings.current.mcpUrl);
  return (name, args, timeoutMs) => client.callTool(name, args, timeoutMs ?? 4_000);
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new SettingsError("配置请求必须是对象");
  }
}
