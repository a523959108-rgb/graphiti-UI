import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  assertLoopbackUrl,
  buildFactQuery,
  DIAGNOSTIC_FACT_QUERY,
  parseThreadList,
  parseWorkerCapabilities,
  type CodyncCapabilitiesObservation,
  type CodyncCommandObservation,
  type CodyncTaskObservation,
  type IntegrationProbe,
  type IntegrationProbeRequest,
  type IntegrationProbeSnapshot,
  type ProbeFailureInput,
  type ServiceHandshakeObservation,
} from "@graphiti-ui/domain";

/**
 * 派单 Agent 的 Codync 客户端以后实现这两个端口。
 * 端口只能做只读动作：Graphiti 的 initialize 与 search_memory_facts，
 * Codync 的命令解析、initialize、worker_capabilities 与 thread_list。
 */
export interface GraphitiReadPort {
  handshake(): Promise<ServiceHandshakeObservation>;
  searchFacts(input: { query: string; groupId: string }): Promise<{
    ok: boolean;
    count: number | null;
    failure?: ProbeFailureInput;
  }>;
}

export interface CodyncReadPort {
  inspectCommand(): Promise<CodyncCommandObservation>;
  handshake(): Promise<Omit<ServiceHandshakeObservation, "attempted">>;
  workerCapabilities(): Promise<CodyncCapabilitiesObservation>;
  listTasks(botId: string): Promise<CodyncTaskObservation>;
}

export interface IntegrationReadPorts {
  graphiti: GraphitiReadPort;
  codync: CodyncReadPort;
}

/**
 * 按固定顺序收集只读观察。握手或 worker_capabilities 失败时不再调用后面的工具，
 * 这样凭证失效和服务断开不会被读成空任务列表。
 */
export async function collectFromPorts(
  ports: IntegrationReadPorts,
  request: IntegrationProbeRequest,
): Promise<IntegrationProbeSnapshot> {
  const toolsCalled: string[] = ["initialize"];
  const graphitiHandshake: ServiceHandshakeObservation = {
    ...(await ports.graphiti.handshake()),
    attempted: true,
  };
  const query = graphitiHandshake.ok
    ? {
        tool: "search_memory_facts",
        attempted: true,
        ...(await ports.graphiti.searchFacts({ query: DIAGNOSTIC_FACT_QUERY, groupId: request.groupId })),
      }
    : { tool: "search_memory_facts", attempted: false, ok: false, count: null };
  if (graphitiHandshake.ok) toolsCalled.push("notifications/initialized", "search_memory_facts");

  const command = await ports.codync.inspectCommand();
  let handshake: ServiceHandshakeObservation = {
    attempted: false,
    ok: false,
    protocolVersion: null,
    serverName: null,
    serverVersion: null,
  };
  if (command.available) {
    toolsCalled.push("initialize");
    const raw = await ports.codync.handshake();
    handshake = { ...raw, attempted: true };
    if (raw.ok) toolsCalled.push("notifications/initialized");
  }

  let capabilities: CodyncCapabilitiesObservation | null = null;
  let tasks: CodyncTaskObservation | null = null;
  if (handshake.ok) {
    toolsCalled.push("worker_capabilities");
    capabilities = await ports.codync.workerCapabilities();
    if (capabilities.ok) {
      toolsCalled.push("thread_list");
      tasks = await ports.codync.listTasks(request.targetBotId);
    }
  }

  return {
    checkedAt: request.now,
    targetBotId: request.targetBotId,
    groupId: request.groupId,
    source: "live",
    scenario: null,
    toolsCalled,
    graphiti: { handshake: graphitiHandshake, query },
    codync: { command, handshake, capabilities, tasks },
  };
}

/** 诊断只用现有客户端的只读动作。这里没有 launch、wait 或 add_memory。 */
export interface DiagnosticGraphitiReads {
  listTools(timeoutMs?: number): Promise<string[]>;
  info(): { name: string | null; version: string | null };
  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

export interface DiagnosticCodyncReads {
  probe(): Promise<unknown>;
  capabilities(): Promise<unknown>;
  listDone(cursor?: string): Promise<unknown>;
}

export interface CommandLookup {
  available: boolean;
  resolvedPath: string | null;
}

export interface ConfiguredIntegrationProbeOptions {
  graphiti: DiagnosticGraphitiReads;
  codync: DiagnosticCodyncReads;
  env?: NodeJS.ProcessEnv;
  lookupCommand?: (command: string) => CommandLookup;
}

/**
 * 用当前进程已经在用的 Graphiti MCP 客户端和 Codync 只读客户端收集诊断。
 * 命令沿用 CODYNC_MCP_ARGV，否则是 codync-host mcp。回环的 CODYNC_MCP_URL 优先。
 * 找不到命令时不会握手。任务条数只统计现有已完成列表里的目标 Bot。
 */
export function createConfiguredIntegrationProbe(options: ConfiguredIntegrationProbeOptions): IntegrationProbe {
  const env = options.env ?? process.env;
  const lookup = options.lookupCommand ?? defaultLookupCommand;
  return {
    collect(request) {
      return collectFromPorts(
        {
          graphiti: graphitiPort(options.graphiti),
          codync: codyncPort(options.codync, env, lookup),
        },
        request,
      );
    },
  };
}

function graphitiPort(mcp: DiagnosticGraphitiReads): GraphitiReadPort {
  return {
    async handshake() {
      try {
        await mcp.listTools(8_000);
        const info = mcp.info();
        return {
          attempted: true,
          ok: true,
          protocolVersion: null,
          serverName: info.name,
          serverVersion: info.version,
        };
      } catch (error) {
        return {
          attempted: true,
          ok: false,
          protocolVersion: null,
          serverName: null,
          serverVersion: null,
          failure: failureFrom(error),
        };
      }
    },
    async searchFacts(input) {
      try {
        const payload = await mcp.callTool(
          "search_memory_facts",
          buildFactQuery({ query: DIAGNOSTIC_FACT_QUERY, groupId: input.groupId, limit: 20 }),
          20_000,
        );
        return { ok: true, count: countFacts(payload) };
      } catch (error) {
        return { ok: false, count: null, failure: failureFrom(error) };
      }
    },
  };
}

function codyncPort(
  codync: DiagnosticCodyncReads,
  env: NodeJS.ProcessEnv,
  lookup: (command: string) => CommandLookup,
): CodyncReadPort {
  return {
    async inspectCommand() {
      return describeCommand(env, lookup);
    },
    async handshake() {
      try {
        await codync.probe();
        return { ok: true, protocolVersion: null, serverName: null, serverVersion: null };
      } catch (error) {
        return {
          ok: false,
          protocolVersion: null,
          serverName: null,
          serverVersion: null,
          failure: failureFrom(error),
        };
      }
    },
    async workerCapabilities() {
      try {
        const parsed = parseWorkerCapabilities(await codync.capabilities());
        return {
          ok: true,
          accessLevel: parsed.level,
          folders: parsed.folders,
          bots: parsed.bots.map((bot) => ({
            botId: bot.botId,
            name: bot.name,
            folder: bot.folder,
            level: bot.level,
          })),
        };
      } catch (error) {
        return { ok: false, accessLevel: null, folders: [], bots: [], failure: failureFrom(error) };
      }
    },
    async listTasks(botId) {
      try {
        const page = parseThreadList(await codync.listDone());
        return { ok: true, count: page.tasks.filter((task) => task.botId === botId).length };
      } catch (error) {
        return { ok: false, count: null, failure: failureFrom(error) };
      }
    },
  };
}

function describeCommand(env: NodeJS.ProcessEnv, lookup: (command: string) => CommandLookup): CodyncCommandObservation {
  const url = env.CODYNC_MCP_URL?.trim() ?? "";
  if (url) return describeUrl(env, url);
  const configured = configuredArgv(env);
  if (!configured.argv) {
    return {
      command: "codync-host",
      args: [],
      available: false,
      resolvedPath: null,
      detail: configured.problem,
    };
  }
  const token = env.CODYNC_MCP_TOKEN;
  if (token && configured.argv.some((arg) => arg.includes(token))) {
    return {
      command: configured.argv[0] || "codync-host",
      args: [],
      available: false,
      resolvedPath: null,
      detail: "命令参数包含凭证，诊断不会启动它。",
    };
  }
  const [command, ...args] = configured.argv;
  const found = lookup(command ?? "");
  return {
    command: command || "codync-host",
    args,
    available: found.available,
    resolvedPath: found.resolvedPath,
    detail: found.available ? "" : "不在 PATH 里。",
  };
}

function describeUrl(env: NodeJS.ProcessEnv, url: string): CodyncCommandObservation {
  try {
    const parsed = assertLoopbackUrl(url);
    const token = env.CODYNC_MCP_TOKEN;
    if (token && `${parsed.username}${parsed.password}${parsed.search}${parsed.hash}`.includes(token)) {
      return {
        command: "codync-mcp",
        args: [],
        available: false,
        resolvedPath: null,
        detail: "地址里带有凭证，诊断不会连接。",
      };
    }
    return {
      command: "codync-mcp",
      args: [parsed.host],
      available: true,
      resolvedPath: null,
      detail: "已配置回环地址。诊断只做握手、能力和已完成任务列表。",
    };
  } catch (error) {
    return {
      command: "codync-mcp",
      args: [],
      available: false,
      resolvedPath: null,
      detail: error instanceof Error ? error.message : "Codync 地址不可用。",
    };
  }
}

function configuredArgv(env: NodeJS.ProcessEnv): { argv: string[] | null; problem: string } {
  const raw = env.CODYNC_MCP_ARGV;
  if (raw == null || raw.trim() === "") return { argv: ["codync-host", "mcp"], problem: "" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { argv: null, problem: "CODYNC_MCP_ARGV 不是合法的 JSON。" };
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((item) => typeof item !== "string" || !item.trim())) {
    return { argv: null, problem: "CODYNC_MCP_ARGV 需要是非空的字符串数组。" };
  }
  return { argv: parsed as string[], problem: "" };
}

function defaultLookupCommand(command: string): CommandLookup {
  if (!command || command.startsWith("-") || /[\s"'\\]/.test(command)) {
    return { available: false, resolvedPath: null };
  }
  if (command.includes("/")) {
    return existsSync(command) ? { available: true, resolvedPath: command } : { available: false, resolvedPath: null };
  }
  const result = spawnSync("which", [command], { encoding: "utf8" });
  const resolved = (result.stdout ?? "").trim().split("\n")[0] ?? "";
  if (result.status === 0 && resolved) return { available: true, resolvedPath: resolved };
  return { available: false, resolvedPath: null };
}

function failureFrom(error: unknown): ProbeFailureInput {
  const message = error instanceof Error ? error.message : "探测失败";
  const match = /HTTP\s+(\d{3})/.exec(message);
  return { message, httpStatus: match ? Number(match[1]) : null };
}

function countFacts(payload: unknown): number {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return 0;
  const facts = (payload as { facts?: unknown }).facts;
  return Array.isArray(facts) ? facts.length : 0;
}
