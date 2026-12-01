import {
  CODYNC_STDIO_ARGS,
  CODYNC_STDIO_COMMAND,
  INTEGRATION_SAMPLE_TARGET,
  type CodyncBotObservation,
  type CodyncCapabilitiesObservation,
  type CodyncCommandObservation,
  type CodyncTaskObservation,
  type IntegrationProbeSnapshot,
  type ServiceHandshakeObservation,
} from "./integrationDiagnostic.js";

/** 样例固定在这个时刻，方便对照北京时间，也避免测试随时钟变化。 */
export const INTEGRATION_SAMPLE_CHECKED_AT = "2026-12-01T02:00:00.000Z";

/** 只出现在凭证失效样例的原始错误里。诊断结果和摘要必须把它抹掉。 */
export const INTEGRATION_SAMPLE_SECRET = "cdy_mcp_sampleSecretValueDoNotKeep";

/** 样例工作目录。页面和摘要里应变成 ~/Developer/sample-console。 */
export const INTEGRATION_SAMPLE_HOME = "/Users/example/Developer/sample-console";

export const INTEGRATION_SAMPLE_SCENARIOS = [
  { id: "ready", label: "全部就绪" },
  { id: "codync-offline", label: "Codync 离线" },
  { id: "bot-permission", label: "可连但无目标 Bot 权限" },
  { id: "tasks-empty", label: "空任务列表" },
  { id: "credential", label: "凭证失效" },
  { id: "read-only", label: "可读取但不可派单" },
] as const;

export type IntegrationSampleId = (typeof INTEGRATION_SAMPLE_SCENARIOS)[number]["id"];

const SAMPLE_IDS = new Set<string>(INTEGRATION_SAMPLE_SCENARIOS.map((item) => item.id));

export function isIntegrationSampleId(value: string): value is IntegrationSampleId {
  return SAMPLE_IDS.has(value);
}

export interface IntegrationSampleOptions {
  targetBotId?: string;
  groupId?: string;
  checkedAt?: string;
}

const READ_ONLY_TOOLS = [
  "initialize",
  "notifications/initialized",
  "search_memory_facts",
  "initialize",
  "notifications/initialized",
  "worker_capabilities",
  "thread_list",
] as const;

function graphitiUp(): ServiceHandshakeObservation {
  return {
    attempted: true,
    ok: true,
    protocolVersion: "2025-03-26",
    serverName: "graphiti",
    serverVersion: "0.32.1",
  };
}

function codyncUp(): ServiceHandshakeObservation {
  return {
    attempted: true,
    ok: true,
    protocolVersion: "2025-03-26",
    serverName: "codync",
    serverVersion: "sample",
  };
}

function commandUp(): CodyncCommandObservation {
  return {
    command: CODYNC_STDIO_COMMAND,
    args: [...CODYNC_STDIO_ARGS],
    available: true,
    resolvedPath: "/opt/homebrew/bin/codync-host",
    detail: "已在 PATH 中解析到可执行文件。",
  };
}

function otherBot(targetBotId: string): CodyncBotObservation {
  if (targetBotId === "sample-review") {
    return {
      botId: "sample-archive",
      name: "样例归档",
      folder: "/Users/example/Developer/sample-archive",
      level: "allow",
    };
  }
  return {
    botId: "sample-review",
    name: "样例审阅",
    folder: "/Users/example/Developer/sample-review",
    level: "read",
  };
}

function targetBot(targetBotId: string, level: string): CodyncBotObservation {
  return {
    botId: targetBotId,
    name: "样例派单",
    folder: INTEGRATION_SAMPLE_HOME,
    level,
  };
}

function capabilities(bots: CodyncBotObservation[], accessLevel: string): CodyncCapabilitiesObservation {
  return {
    ok: true,
    accessLevel,
    folders: [INTEGRATION_SAMPLE_HOME],
    bots,
  };
}

function tasks(count: number): CodyncTaskObservation {
  return { ok: true, count };
}

function base(
  scenario: IntegrationSampleId,
  options: IntegrationSampleOptions | undefined,
  codync: IntegrationProbeSnapshot["codync"],
  toolsCalled: string[],
): IntegrationProbeSnapshot {
  return {
    checkedAt: options?.checkedAt ?? INTEGRATION_SAMPLE_CHECKED_AT,
    targetBotId: options?.targetBotId?.trim() || INTEGRATION_SAMPLE_TARGET,
    groupId: options?.groupId?.trim() || "main",
    source: "sample",
    scenario,
    toolsCalled,
    graphiti: {
      handshake: graphitiUp(),
      query: { tool: "search_memory_facts", attempted: true, ok: true, count: 2 },
    },
    codync,
  };
}

export function integrationSampleSnapshot(
  scenario: IntegrationSampleId,
  options?: IntegrationSampleOptions,
): IntegrationProbeSnapshot {
  const targetBotId = options?.targetBotId?.trim() || INTEGRATION_SAMPLE_TARGET;
  const other = otherBot(targetBotId);
  if (scenario === "ready") {
    return base(scenario, options, {
      command: commandUp(),
      handshake: codyncUp(),
      capabilities: capabilities([targetBot(targetBotId, "allow"), other], "allow"),
      tasks: tasks(2),
    }, [...READ_ONLY_TOOLS]);
  }
  if (scenario === "tasks-empty") {
    return base(scenario, options, {
      command: commandUp(),
      handshake: codyncUp(),
      capabilities: capabilities([targetBot(targetBotId, "allow"), other], "allow"),
      tasks: tasks(0),
    }, [...READ_ONLY_TOOLS]);
  }
  if (scenario === "read-only") {
    return base(scenario, options, {
      command: commandUp(),
      handshake: codyncUp(),
      capabilities: capabilities([targetBot(targetBotId, "read"), other], "read"),
      tasks: tasks(1),
    }, [...READ_ONLY_TOOLS]);
  }
  if (scenario === "bot-permission") {
    return base(scenario, options, {
      command: commandUp(),
      handshake: codyncUp(),
      capabilities: capabilities([other], "allow"),
      tasks: {
        ok: false,
        count: null,
        failure: {
          httpStatus: 403,
          code: "permission",
          message: `forbidden: this app cannot see bot ${targetBotId}`,
        },
      },
    }, [...READ_ONLY_TOOLS]);
  }
  if (scenario === "codync-offline") {
    return base(scenario, options, {
      command: commandUp(),
      handshake: {
        attempted: true,
        ok: false,
        protocolVersion: null,
        serverName: null,
        serverVersion: null,
        failure: {
          code: "offline",
          message: "connect ECONNREFUSED 127.0.0.1:9",
        },
      },
      capabilities: null,
      tasks: null,
    }, ["initialize", "notifications/initialized", "search_memory_facts", "initialize"]);
  }
  return base(scenario, options, {
    command: commandUp(),
    handshake: {
      attempted: true,
      ok: false,
      protocolVersion: null,
      serverName: null,
      serverVersion: null,
      failure: {
        httpStatus: 401,
        code: "credential",
        message: `unauthorized: CODYNC_MCP_TOKEN=${INTEGRATION_SAMPLE_SECRET}`,
      },
    },
    capabilities: null,
    tasks: null,
  }, ["initialize", "notifications/initialized", "search_memory_facts", "initialize"]);
}

export function unwiredIntegrationSnapshot(now: string, targetBotId: string, groupId: string): IntegrationProbeSnapshot {
  return {
    checkedAt: now,
    targetBotId,
    groupId,
    source: "live",
    scenario: null,
    unwired: true,
    toolsCalled: [],
    graphiti: {
      handshake: {
        attempted: false,
        ok: false,
        protocolVersion: null,
        serverName: null,
        serverVersion: null,
      },
      query: { tool: "search_memory_facts", attempted: false, ok: false, count: null },
    },
    codync: {
      command: {
        command: CODYNC_STDIO_COMMAND,
        args: [...CODYNC_STDIO_ARGS],
        available: false,
        resolvedPath: null,
        detail: "",
      },
      handshake: {
        attempted: false,
        ok: false,
        protocolVersion: null,
        serverName: null,
        serverVersion: null,
      },
      capabilities: null,
      tasks: null,
    },
  };
}
