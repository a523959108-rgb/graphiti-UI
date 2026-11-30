export type ConsoleMode = "live" | "sample";

export interface Settings {
  mcpUrl: string;
  groupId: string;
  logFilePath: string;
  startCommand: string[];
  mode: ConsoleMode;
  modelLabel: string;
  embedderLabel: string;
  embeddingDimensions: string;
}

export interface MemoryNode {
  uuid: string;
  name: string;
  labels: string[];
  created_at: string | null;
  summary: string | null;
  group_id: string;
  attributes: Record<string, unknown>;
}

export interface MemoryFact {
  uuid: string;
  name: string;
  fact: string;
  source_node_uuid: string;
  target_node_uuid: string;
  group_id: string;
  created_at: string | null;
  valid_at: string | null;
  invalid_at: string | null;
  expired_at: string | null;
  episodes: string[];
  attributes: Record<string, unknown>;
}

export interface MemoryEpisode {
  uuid: string;
  name: string;
  content: string;
  created_at: string | null;
  source: string;
  source_description: string;
  group_id: string;
}

export interface HealthRow {
  id: string;
  label: string;
  state: "ok" | "fail" | "skipped";
  detail: string;
}

export interface ListenerInfo {
  listening: boolean;
  pid: number | null;
  command: string | null;
}

export interface StatusReport {
  mode: ConsoleMode;
  checkedAt: string;
  mcpUrl: string;
  groupId: string;
  consoleOwnsProcess: boolean;
  listener: ListenerInfo;
  health: HealthRow[];
  tools: string[];
  serverName: string | null;
  serverVersion: string | null;
  databaseMessage: string | null;
  modelLabel: string | null;
  embedderLabel: string | null;
  embeddingDimensions: string | null;
  clearGraphRegistered: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  mcpUrl: "http://127.0.0.1:8765/mcp/",
  groupId: "main",
  logFilePath: "",
  startCommand: [],
  mode: "live",
  modelLabel: "",
  embedderLabel: "",
  embeddingDimensions: "",
};
