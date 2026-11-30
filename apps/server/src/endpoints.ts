import { assertLoopbackUrl } from "@graphiti-ui/domain";

export function mcpPort(mcpUrl: string): number {
  const url = assertLoopbackUrl(mcpUrl);
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

export function healthUrl(mcpUrl: string): string {
  const url = assertLoopbackUrl(mcpUrl);
  url.pathname = "/health";
  url.search = "";
  url.hash = "";
  return url.toString();
}
