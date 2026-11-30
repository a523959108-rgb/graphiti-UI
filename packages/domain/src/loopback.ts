import { LoopbackError } from "./errors.js";

const LITERAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/** 只接受字面回环主机，不做 DNS 解析。 */
export function assertLoopbackUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LoopbackError("地址不是合法的 URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new LoopbackError("只接受 http 或 https");
  }
  if (url.username || url.password) {
    throw new LoopbackError("地址里不能携带用户名或密码");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!LITERAL_HOSTS.has(host)) {
    throw new LoopbackError(`只允许回环地址，已拒绝 ${url.hostname}`);
  }
  return url;
}

/**
 * 实机接受 `POST /mcp`（无尾斜杠）。`POST /mcp/` 会 307 到无尾斜杠。
 * 调用前收成无尾斜杠，这样不用跟随重定向也能连上。已保存的两种写法等价。
 * 非回环地址仍由 assertLoopbackUrl 拒绝。
 */
export function normalizeMcpUrl(raw: string): string {
  const url = assertLoopbackUrl(raw.trim());
  if (url.pathname === "/mcp/") url.pathname = "/mcp";
  return url.toString();
}

/** 控制台进程自身的监听地址。比 URL 更严：不接受 localhost 这个名字。 */
export function assertBindHost(host: string): void {
  const normalized = host.trim().toLowerCase();
  if (normalized !== "127.0.0.1" && normalized !== "::1") {
    throw new LoopbackError(`拒绝绑定非回环地址：${host}`);
  }
}
