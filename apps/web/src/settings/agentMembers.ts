import { agentClients, type Settings } from "@graphiti-ui/domain";

export const clients = agentClients;
export type Client = keyof typeof clients;
export type Member = {
  id: string; name: string; client: Client; group: string; endpoint: string; access: "read" | "write";
  via?: "native" | "acp"; online?: boolean; monitored?: boolean; lastHandshake?: string;
  revoked: string | null; verified: string | null; installedAt: string | null; serverName: string;
  events: { at: string; tool: string; result: "ok" | "denied" | "failed"; detail: string }[];
};
export function clientName(member: Member) { return member.client === "custom" || member.via === "acp" ? member.name : clients[member.client]; }
export const post = (body: unknown = {}) => ({ method: "POST", body: JSON.stringify(body) });
export const message = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试";
export function library(endpoint: string) {
  const url = new URL(endpoint);
  if (url.pathname === "/mcp" && url.port === "8775") return "本机托管库";
  if (url.pathname === "/mcp" && url.port === "8785") return "模型服务库";
  if (url.pathname === "/mcp" && url.port === "8765") return "本机 Graphiti";
  return url.host;
}
export function memberState(g: Member, settings: Settings) {
  if (g.revoked) return { text: "已撤销", tone: "muted" };
  if (settings.mode !== "live" || g.endpoint !== settings.mcpUrl) return { text: "已暂停", tone: "muted" };
  if (g.online) return { text: "MCP 在线", tone: "ok" };
  if (g.monitored) return { text: "MCP 离线", tone: "muted" };
  if (g.lastHandshake || g.verified) return { text: "等待会话上报", tone: "pending" };
  if (g.installedAt) return { text: "等待首次连接", tone: "pending" };
  return { text: "待接入", tone: "pending" };
}
export function sameGroup(grants: Member[], endpoint: string, group: string) {
  return grants.filter(item => !item.revoked && item.endpoint === endpoint && item.group === group);
}
export function displayTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
