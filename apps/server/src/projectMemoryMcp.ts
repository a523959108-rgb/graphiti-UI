import { pathToFileURL } from "node:url";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  createProjectMemorySample,
  parseProjectMemoryStartup,
  projectMemoryToolDefinitions,
  redact,
  SettingsError,
  stripSensitive,
  PROJECT_MEMORY_TOOLS,
  type ProjectMemoryToolName,
} from "@graphiti-ui/domain";
import { fetchTransport, McpClient } from "./mcpClient.js";
import { assertNoGroupOverride, createProjectMemoryService, type ProjectMemoryService } from "./projectMemory.js";

const SERVER_INFO = { name: "graphiti-project-memory", version: "0.1.0" };
const PROTOCOL_VERSIONS = new Set(["2025-03-26", "2024-11-05"]);

type Framing = "lines" | "headers";

export class McpFrameParser {
  framing: Framing | null = null;
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    if (!this.framing) {
      const first = this.buffer.toString("ascii", 0, 64).trimStart()[0];
      if (!first) return messages;
      this.framing = first.toLowerCase() === "c" ? "headers" : "lines";
    }
    while (this.buffer.length > 0) {
      if (this.framing === "lines") {
        const end = this.buffer.indexOf(10);
        if (end === -1) break;
        const line = this.buffer.subarray(0, end).toString("utf8").trim();
        this.buffer = this.buffer.subarray(end + 1);
        if (line) messages.push(JSON.parse(line) as unknown);
        continue;
      }
      const separator = this.buffer.indexOf("\r\n\r\n");
      if (separator === -1) break;
      const header = this.buffer.subarray(0, separator).toString("utf8");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) throw new Error("MCP 帧缺少 Content-Length");
      const length = Number(match[1]);
      const start = separator + 4;
      if (this.buffer.length < start + length) break;
      const body = this.buffer.subarray(start, start + length).toString("utf8");
      this.buffer = this.buffer.subarray(start + length);
      messages.push(JSON.parse(body) as unknown);
    }
    return messages;
  }
}

export function encodeMcpMessage(payload: unknown, framing: Framing = "headers"): Buffer {
  if (framing === "lines") return Buffer.from(JSON.stringify(payload) + "\n");
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
  return Buffer.concat([header, body]);
}

export function startProjectMemoryMcp(input: Readable, output: Writable, service: ProjectMemoryService): void {
  const parser = new McpFrameParser();
  const reply = (message: unknown) => output.write(encodeMcpMessage(message, parser.framing ?? "lines"));
  let chain = Promise.resolve();
  input.on("data", (chunk: Buffer | string) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let messages: unknown[];
    try {
      messages = parser.push(bytes);
    } catch {
      reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "无法解析 MCP 消息" } });
      return;
    }
    for (const message of messages) {
      chain = chain
        .then(async () => {
          const response = await dispatchProjectMemory(message, service);
          if (response) reply(response);
        })
        .catch(() => undefined);
    }
  });
}

export async function dispatchProjectMemory(message: unknown, service: ProjectMemoryService): Promise<unknown | null> {
  const record = asRecord(message);
  const id = record.id ?? null;
  const method = typeof record.method === "string" ? record.method : "";
  const hasId = Object.prototype.hasOwnProperty.call(record, "id");
  if (!method) {
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "不是合法的 JSON-RPC 请求" } };
  }
  if (!hasId || method.startsWith("notifications/")) return null;
  try {
    if (method === "initialize") {
      const params = asRecord(record.params);
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.has(requested) ? requested : "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "只读连接器。分组在启动时绑定，三个工具都不接受分组参数。返回事实、有效期、事实 UUID 和来源 UUID。读不到片段正文时保留来源 UUID 和范围说明。",
        },
      };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: projectMemoryToolDefinitions() } };
    }
    if (method === "tools/call") {
      const params = asRecord(record.params);
      const name = typeof params.name === "string" ? params.name : "";
      const args = asRecord(params.arguments);
      const result = await callProjectTool(name, args, service);
      return { jsonrpc: "2.0", id, result };
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `不支持的方法 ${method}` } };
  } catch (error) {
    const text = redact(error instanceof Error ? error.message : "请求失败");
    return { jsonrpc: "2.0", id, error: { code: -32603, message: text } };
  }
}

async function callProjectTool(name: string, args: Record<string, unknown>, service: ProjectMemoryService) {
  if (!isProjectTool(name)) return toolError(`没有这个只读工具：${name}`);
  try {
    assertNoGroupOverride(args, service.groupId);
    if (name === "query_project_memory") {
      if (args.limit !== undefined && typeof args.limit !== "number") throw new SettingsError("limit 必须是数字");
      const project = typeof args.project === "string" ? args.project : "";
      return toolOk(await service.query(project, typeof args.limit === "number" ? args.limit : undefined));
    }
    if (name === "get_project_fact") {
      const uuid = typeof args.uuid === "string" ? args.uuid : "";
      return toolOk(await service.getFact(uuid));
    }
    return toolOk(await service.trace(args.uuids));
  } catch (error) {
    return toolError(redact(error instanceof Error ? error.message : "请求失败"));
  }
}

function isProjectTool(name: string): name is ProjectMemoryToolName {
  return (PROJECT_MEMORY_TOOLS as readonly string[]).includes(name);
}

function toolOk(value: unknown) {
  return toolPayload(value, false);
}

function toolError(message: string) {
  return toolPayload({ ok: false, error: message }, true);
}

function toolPayload(value: unknown, isError: boolean) {
  const safe = stripSensitive(value);
  return {
    content: [{ type: "text", text: JSON.stringify(safe) }],
    structuredContent: safe,
    isError,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

async function main(): Promise<void> {
  const startup = parseProjectMemoryStartup(process.env);
  const mcp = new McpClient(fetchTransport(fetch), () => startup.mcpUrl);
  const service = createProjectMemoryService({
    groupId: startup.groupId,
    mode: startup.mode,
    sample: createProjectMemorySample(),
    callTool: (name, args, timeoutMs) => mcp.callTool(name, args, timeoutMs),
    now: () => new Date(),
  });
  process.stderr.write(
    `graphiti-project-memory 已启动，模式 ${startup.mode}，分组 ${startup.groupId}。只读，请求不能改分组。\n`,
  );
  startProjectMemoryMcp(process.stdin, process.stdout, service);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  main().catch((error: unknown) => {
    const message = redact(error instanceof Error ? error.message : "启动失败");
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
