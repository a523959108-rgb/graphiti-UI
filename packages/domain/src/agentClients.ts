// Stable IDs are persisted in grants. Names follow Codync and the ACP registry.
export const agentClients = {
  "codex": "Codex",
  "claude-code": "Claude Code",
  "cursor": "Cursor",
  "antigravity": "Google Antigravity",
  "gemini": "Gemini CLI",
  "copilot": "GitHub Copilot CLI",
  "opencode": "OpenCode v2",
  "pi": "Pi",
  "oh-my-pi": "oh-my-pi",
  "hermes": "Hermes Agent",
  "qwen-code": "Qwen Code",
  "kimi-code": "Kimi Code",
  "workbuddy": "WorkBuddy",
  "claude-desktop": "Claude 桌面版",
  "agoragentic-acp": "Agoragentic",
  "amp": "Amp",
  "auggie": "Auggie",
  "autohand": "Autohand Code",
  "bob": "Bob",
  "cline": "Cline",
  "codebuddy-code": "CodeBuddy Code",
  "cortex-code": "Cortex Code",
  "corust-agent": "Corust Agent",
  "crow-cli": "crow-cli",
  "deepagents": "DeepAgents",
  "devin": "Devin",
  "dimcode": "DimCode",
  "dirac": "Dirac",
  "factory-droid": "Factory Droid",
  "fast-agent": "fast-agent",
  "glm-acp-agent": "GLM Agent",
  "goose": "goose",
  "grok-build": "Grok Build",
  "harn": "Harn",
  "junie": "Junie",
  "kilo": "Kilo",
  "kimchi": "Kimchi",
  "kimi": "Kimi CLI (Legacy)",
  "kiro": "Kiro CLI",
  "minimax-code": "MiniMax Code",
  "minion-code": "Minion Code",
  "mistral-vibe": "Mistral Vibe",
  "muse-code": "Muse Code",
  "nova": "Nova",
  "poolside": "Poolside",
  "qoder": "Qoder CLI",
  "sigit": "siGit Code",
  "stakpak": "Stakpak",
  "vtcode": "VT Code",
  "dsh": "DeepSeek Harness",
  "custom": "其他 MCP Agent",
} as const;
export type AgentClient = keyof typeof agentClients;

export const jsonAgentFiles: Partial<Record<AgentClient, string>> = {
  cursor: ".cursor/mcp.json", "claude-desktop": "Library/Application Support/Claude/claude_desktop_config.json",
  "qwen-code": ".qwen/settings.json", "factory-droid": ".factory/mcp.json", "kiro": ".kiro/settings/mcp.json",
  "kimi-code": ".kimi-code/mcp.json", "oh-my-pi": ".omp/agent/mcp.json", workbuddy: ".workbuddy/mcp.json",
};
const cliInstall = new Set<AgentClient>(["codex", "claude-code", "gemini", "copilot", "antigravity", "pi"]);
export function canInstallAgent(client: AgentClient) { return cliInstall.has(client) || Object.hasOwn(jsonAgentFiles, client); }
export function supportsAcp(client: AgentClient) {
  return client !== "custom" && client !== "claude-desktop" && client !== "workbuddy";
}
export function usesAcp(client: AgentClient, via?: "acp" | "native") {
  return supportsAcp(client) && (via === "acp" || (!canInstallAgent(client) && client !== "opencode"));
}
export function agentMethod(client: AgentClient, via?: "acp" | "native") {
  if (usesAcp(client, via)) return "ACP 会话接入";
  if (client === "custom") return "手动添加 stdio 服务";
  if (client === "opencode") return "OpenCode v2 配置";
  return jsonAgentFiles[client] ? "写入用户 MCP 配置" : "通过客户端注册 MCP";
}
export function isAgentClient(value: unknown): value is AgentClient {
  return typeof value === "string" && Object.hasOwn(agentClients, value);
}
