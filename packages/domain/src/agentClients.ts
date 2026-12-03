/** Stable IDs are stored with authorizations and shared by the workbench and terminal. */
export const agentClients = {
  codex: "Codex", "claude-code": "Claude Code", "claude-desktop": "Claude 桌面版",
  cursor: "Cursor", gemini: "Gemini CLI", copilot: "GitHub Copilot CLI", opencode: "OpenCode v2", custom: "其他 MCP Agent",
} as const;
export type AgentClient = keyof typeof agentClients;
export function canInstallAgent(client: AgentClient) { return client !== "custom" && client !== "opencode"; }
export function isAgentClient(value: unknown): value is AgentClient {
  return typeof value === "string" && Object.hasOwn(agentClients, value);
}
