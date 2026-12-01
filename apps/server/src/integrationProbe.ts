import {
  DIAGNOSTIC_FACT_QUERY,
  type CodyncCapabilitiesObservation,
  type CodyncCommandObservation,
  type CodyncTaskObservation,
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
