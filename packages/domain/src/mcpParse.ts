import { McpCallError } from "./errors.js";
import { redact, stripSensitive } from "./redact.js";

export interface JsonRpcError {
  code?: number;
  message?: string;
  data?: unknown;
}

export interface McpContent {
  type?: string;
  text?: string;
}

export interface McpToolResult {
  content?: McpContent[];
  structuredContent?: unknown;
  isError?: boolean;
  serverInfo?: { name?: string; version?: string };
  tools?: { name?: string }[];
  protocolVersion?: string;
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: McpToolResult;
  error?: JsonRpcError;
}

export function parseMcpBody(contentType: string | null, body: string): JsonRpcResponse {
  const trimmed = body.trim();
  if (!trimmed) throw new McpCallError("MCP 响应是空的");
  const header = contentType ?? "";
  const looksLikeSse =
    header.includes("text/event-stream") || trimmed.startsWith("event:") || trimmed.startsWith("data:");
  if (looksLikeSse) return parseSseMessage(trimmed);
  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    throw new McpCallError("MCP 响应不是 JSON");
  }
}

export function parseSseMessage(body: string): JsonRpcResponse {
  const events = body.split(/\r?\n\r?\n/);
  const payloads: string[] = [];
  for (const event of events) {
    const lines = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (lines.length > 0) payloads.push(lines.join("\n"));
  }
  for (let index = payloads.length - 1; index >= 0; index -= 1) {
    const payload = payloads[index]?.trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      return JSON.parse(payload) as JsonRpcResponse;
    } catch {
      continue;
    }
  }
  throw new McpCallError("SSE 里没有 JSON-RPC 消息");
}

export function unwrapToolResult(message: JsonRpcResponse): unknown {
  if (message.error) {
    throw new McpCallError(redact(message.error.message || "MCP 调用失败"));
  }
  const result = message.result;
  if (!result) throw new McpCallError("MCP 响应缺少 result");
  if (result.isError) {
    const text = result.content?.map((item) => item.text ?? "").join("\n") || "工具返回错误";
    throw new McpCallError(redact(text));
  }
  let payload: unknown;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    payload = stripSensitive(result.structuredContent);
  } else {
    const text = result.content?.find((item) => item.type === "text" && item.text)?.text;
    if (typeof text === "string") {
      const trimmed = text.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          payload = stripSensitive(JSON.parse(trimmed) as unknown);
        } catch {
          return { text: redact(text) };
        }
      } else {
        return { text: redact(text) };
      }
    } else {
      payload = stripSensitive(result);
    }
  }
  return finalizeToolPayload(payload);
}

const DIRECT_PAYLOAD_KEYS = ["facts", "nodes", "episodes", "edges", "uuid", "fact", "edge", "status"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 实时 MCP 有两种成功形状：payload 本身，或 `structuredContent: { result: payload }`。
 * 外层已经带事实、节点、片段、边或状态字段时保持原样。
 */
function liftResultEnvelope(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const inner = value.result;
  if (!isRecord(inner)) return value;
  if (DIRECT_PAYLOAD_KEYS.some((key) => key in value)) return value;
  return inner;
}

function finalizeToolPayload(value: unknown): unknown {
  const checked = rejectToolError(value);
  const lifted = liftResultEnvelope(checked);
  return lifted === checked ? checked : rejectToolError(lifted);
}

/** Graphiti 失败时常常仍以普通结果返回 `{error}`，不能当成成功。 */
function rejectToolError(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const error = value.error;
  if (typeof error !== "string" || !error.trim()) return value;
  throw new McpCallError(redact(error));
}
