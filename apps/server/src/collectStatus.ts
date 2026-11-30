import {
  extractModelHints,
  redact,
  type HealthRow,
  type ListenerInfo,
  type Settings,
  type StatusReport,
} from "@graphiti-ui/domain";
import type { McpClient } from "./mcpClient.js";
import { healthUrl, mcpPort } from "./endpoints.js";

interface StatusDeps {
  settings: Settings;
  probe: (port: number) => Promise<ListenerInfo>;
  fetchHealth: (url: string) => Promise<{ ok: boolean; detail: string }>;
  mcp: McpClient;
  ownedPid: () => number | null;
  readLogFile: (path: string) => Promise<string>;
  now: () => Date;
}

function row(id: string, label: string, state: HealthRow["state"], detail: string): HealthRow {
  return { id, label, state, detail: redact(detail) };
}

export async function collectStatus(deps: StatusDeps): Promise<StatusReport> {
  const { settings } = deps;
  const port = mcpPort(settings.mcpUrl);
  let listener: ListenerInfo = { listening: false, pid: null, command: null };
  const health: HealthRow[] = [];
  try {
    listener = await deps.probe(port);
    health.push(
      row(
        "port",
        "端口",
        listener.listening ? "ok" : "fail",
        listener.listening
          ? `127.0.0.1:${port} 正在监听${listener.pid ? `，pid ${listener.pid}` : ""}`
          : `127.0.0.1:${port} 没有监听`,
      ),
    );
  } catch (error) {
    health.push(row("port", "端口", "fail", error instanceof Error ? error.message : "探测失败"));
  }

  let tools: string[] = [];
  let databaseMessage: string | null = null;

  if (!listener.listening || settings.mode === "sample") {
    const detail = settings.mode === "sample" ? "样例模式，未调用 MCP" : "端口没有监听，未继续握手";
    const state = settings.mode === "sample" ? "skipped" : "fail";
    health.push(row("http", "HTTP /health", state, detail));
    health.push(row("init", "MCP 握手", state, detail));
    health.push(row("tools", "工具列表", state, detail));
    health.push(row("status", "get_status", state, detail));
    health.push(row("read", "只读片段", state, detail));
  } else {
    try {
      const http = await deps.fetchHealth(healthUrl(settings.mcpUrl));
      health.push(row("http", "HTTP /health", http.ok ? "ok" : "fail", http.detail));
    } catch (error) {
      health.push(row("http", "HTTP /health", "fail", error instanceof Error ? error.message : "请求失败"));
    }

    try {
      tools = await deps.mcp.listTools(8_000);
      health.push(row("init", "MCP 握手", "ok", deps.mcp.info().name || "已完成 initialize"));
      const expected = ["search_memory_facts", "search_nodes", "get_episodes", "add_memory"];
      const missing = expected.filter((name) => !tools.includes(name));
      health.push(
        row(
          "tools",
          "工具列表",
          missing.length === 0 ? "ok" : "fail",
          missing.length === 0 ? `已看到 ${tools.length} 个工具` : `缺少 ${missing.join("、")}`,
        ),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "握手失败";
      health.push(row("init", "MCP 握手", "fail", message));
      health.push(row("tools", "工具列表", "fail", "握手未完成"));
    }

    if (tools.includes("get_status")) {
      try {
        const result = (await deps.mcp.callTool("get_status", {}, 8_000)) as { message?: string; status?: string };
        const message = redact(typeof result?.message === "string" ? result.message : "已返回");
        databaseMessage = message;
        health.push(row("status", "get_status", result?.status === "error" ? "fail" : "ok", message));
      } catch (error) {
        health.push(row("status", "get_status", "fail", error instanceof Error ? error.message : "失败"));
      }
    } else if (tools.length > 0) {
      health.push(row("status", "get_status", "skipped", "服务端没有这个工具"));
    } else {
      health.push(row("status", "get_status", "fail", "尚未拿到工具列表"));
    }

    try {
      await deps.mcp.callTool("get_episodes", { group_ids: settings.groupId, max_episodes: 1 }, 8_000);
      health.push(row("read", "只读片段", "ok", "get_episodes 返回了"));
    } catch (error) {
      health.push(row("read", "只读片段", "fail", error instanceof Error ? error.message : "失败"));
    }
  }

  let hints = { llm: null as string | null, embedder: null as string | null };
  if (settings.logFilePath) {
    try {
      hints = extractModelHints(await deps.readLogFile(settings.logFilePath));
    } catch {
      hints = { llm: null, embedder: null };
    }
  }

  const owned = deps.ownedPid();
  return {
    mode: settings.mode,
    checkedAt: deps.now().toISOString(),
    mcpUrl: settings.mcpUrl,
    groupId: settings.groupId,
    consoleOwnsProcess: owned != null && owned === listener.pid,
    listener: {
      listening: listener.listening,
      pid: listener.pid,
      command: listener.command ? redact(listener.command) : null,
    },
    health,
    tools,
    serverName: settings.mode === "sample" ? null : deps.mcp.info().name,
    serverVersion: settings.mode === "sample" ? null : deps.mcp.info().version,
    databaseMessage,
    modelLabel: settings.modelLabel || hints.llm,
    embedderLabel: settings.embedderLabel || hints.embedder,
    embeddingDimensions: settings.embeddingDimensions || null,
    clearGraphRegistered: tools.includes("clear_graph"),
  };
}
