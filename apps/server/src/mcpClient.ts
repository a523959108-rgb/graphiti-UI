import { assertAllowedTool, McpCallError, normalizeMcpUrl, parseMcpBody, redact, unwrapToolResult } from "@graphiti-ui/domain";
import type { AllowedTool, JsonRpcResponse } from "@graphiti-ui/domain";

export interface TransportResponse {
  status: number;
  contentType: string | null;
  sessionId: string | null;
  body: string;
}

export interface McpTransport {
  post(url: string, body: unknown, sessionId: string | null, timeoutMs: number): Promise<TransportResponse>;
}

interface ServerInfo {
  name: string | null;
  version: string | null;
}

export function fetchTransport(fetchImpl: typeof fetch): McpTransport {
  return {
    async post(url, body, sessionId, timeoutMs) {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      if (sessionId) headers["mcp-session-id"] = sessionId;
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      return {
        status: response.status,
        contentType: response.headers.get("content-type"),
        sessionId: response.headers.get("mcp-session-id"),
        body: await response.text(),
      };
    },
  };
}

function parseResponse(response: TransportResponse): JsonRpcResponse | null {
  if (response.status >= 300 && response.status < 400) {
    throw new McpCallError(`MCP 返回 ${response.status}，不会跟随重定向`);
  }
  if (!response.body.trim()) return null;
  if (response.status >= 400) {
    try {
      const message = parseMcpBody(response.contentType, response.body);
      if (message.error) throw new McpCallError(redact(message.error.message || `MCP HTTP ${response.status}`));
    } catch (error) {
      if (error instanceof McpCallError) throw error;
    }
    throw new McpCallError(`MCP HTTP ${response.status}`);
  }
  return parseMcpBody(response.contentType, response.body);
}

function isProtocolMismatch(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /protocol version|unsupported protocol/i.test(message);
}

export class McpClient {
  private sessionId: string | null = null;
  private initializedFor: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private rpcId = 1;
  private serverInfo: ServerInfo = { name: null, version: null };

  constructor(
    private readonly transport: McpTransport,
    private readonly urlOf: () => string,
  ) {}

  reset(): void {
    void this.enqueue(async () => {
      this.sessionId = null;
      this.initializedFor = null;
      this.serverInfo = { name: null, version: null };
    });
  }

  info(): ServerInfo {
    return this.serverInfo;
  }

  callTool(name: string, args: Record<string, unknown>, timeoutMs = 20_000): Promise<unknown> {
    const tool = assertAllowedTool(name);
    return this.enqueue(() => this.callToolNow(tool, args, timeoutMs));
  }

  listTools(timeoutMs = 8_000): Promise<string[]> {
    return this.enqueue(async () => {
      const message = await this.request("tools/list", undefined, timeoutMs, false);
      const tools = message.result?.tools ?? [];
      return tools.map((tool) => tool.name).filter((name): name is string => Boolean(name));
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private endpoint(): string {
    return normalizeMcpUrl(this.urlOf());
  }

  private async callToolNow(name: AllowedTool, args: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const message = await this.request("tools/call", { name, arguments: args }, timeoutMs, false);
    return unwrapToolResult(message);
  }

  private async request(
    method: string,
    params: unknown,
    timeoutMs: number,
    retried: boolean,
  ): Promise<JsonRpcResponse> {
    const url = this.endpoint();
    if (this.initializedFor !== url) await this.initialize(url, timeoutMs);
    const response = await this.transport.post(
      url,
      { jsonrpc: "2.0", id: this.rpcId++, method, params },
      this.sessionId,
      timeoutMs,
    );
    if (response.status === 404 && !retried) {
      this.initializedFor = null;
      return this.request(method, params, timeoutMs, true);
    }
    const message = parseResponse(response);
    if (!message) throw new McpCallError("MCP 响应是空的");
    if (message.error) throw new McpCallError(redact(message.error.message || "MCP 调用失败"));
    return message;
  }

  private async initialize(url: string, timeoutMs: number): Promise<void> {
    const versions = ["2025-03-26", "2024-11-05"];
    let lastError: unknown;
    for (const protocolVersion of versions) {
      try {
        const response = await this.transport.post(
          url,
          {
            jsonrpc: "2.0",
            id: this.rpcId++,
            method: "initialize",
            params: {
              protocolVersion,
              capabilities: {},
              clientInfo: { name: "graphiti-ui", version: "0.1.0" },
            },
          },
          null,
          timeoutMs,
        );
        this.sessionId = response.sessionId;
        const message = parseResponse(response);
        if (message?.error) throw new McpCallError(redact(message.error.message || "initialize 失败"));
        const info = message?.result?.serverInfo;
        this.serverInfo = { name: info?.name ?? null, version: info?.version ?? null };
        await this.transport.post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, this.sessionId, timeoutMs);
        this.initializedFor = url;
        return;
      } catch (error) {
        lastError = error;
        if (!isProtocolMismatch(error)) throw error;
      }
    }
    throw lastError instanceof Error ? lastError : new McpCallError("initialize 失败");
  }
}
