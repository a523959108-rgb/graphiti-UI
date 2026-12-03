import { agentClients, type Settings } from "@graphiti-ui/domain";

export const clients = agentClients;
export type Client = keyof typeof clients;
export type Member = {
  id: string; name: string; client: Client; group: string; endpoint: string; access: "read" | "write";
  revoked: string | null; verified: string | null; installedAt: string | null; serverName: string;
  events: { at: string; tool: string; result: "ok" | "denied" | "failed"; detail: string }[];
};
export function clientName(member: Member) { return member.client === "custom" ? member.name : clients[member.client]; }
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
  if (g.events[0]?.result === "denied") return { text: "调用受限", tone: "warn" };
  if (g.events[0]?.result === "failed") return { text: "调用失败", tone: "warn" };
  if (g.verified) return { text: "已验证", tone: "ok" };
  if (g.installedAt) return { text: "待验证", tone: "pending" };
  return { text: "待接入", tone: "pending" };
}
export function sameGroup(grants: Member[], endpoint: string, group: string) {
  return grants.filter(item => !item.revoked && item.endpoint === endpoint && item.group === group);
}
export function displayTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
