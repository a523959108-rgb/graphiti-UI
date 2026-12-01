import { spawn } from "node:child_process";
import { assertLoopbackUrl, isSubmitTimeout, parseMcpBody, redact, ToolDeniedError } from "@graphiti-ui/domain";
import type { JsonRpcResponse, SampleCodyncBoard } from "@graphiti-ui/domain";
import { CODYNC_SAMPLE_THREAD_LIST, CODYNC_SAMPLE_THREAD_READ, codyncReadKey } from "@graphiti-ui/domain";

/**
 * 本机 Codync 的只读客户端。
 * 实时传输是 MCP stdio，按 Content-Length 分帧。
 * 令牌只放进子进程环境变量 CODYNC_MCP_TOKEN，不进入参数、数据文件、日志或 HTTP 响应。
 * 只调用 thread_list（status: done）和 thread_read（view: summary）。
 */

const DEFAULT_ARGV = ["codync-host", "mcp"] as const;
const PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export type CodyncTransport = "stdio" | "sample" | "http";

/**
 * 导入侧必须有这四个成员。测试里的假客户端不必实现派单。
 * capabilities 可选：实时批量导入只在客户端提供它时才查授权。
 */
export interface CodyncImportCaller {
  readonly transport: CodyncTransport;
  probe(): Promise<unknown>;
  listDone(cursor?: string): Promise<unknown>;
  read(botId: string, taskId: string): Promise<unknown>;
  capabilities?(): Promise<unknown>;
}

const CODYNC_TOOLS = ["worker_capabilities", "thread_list", "thread_read", "thread_launch", "thread_wait"] as const;
type CodyncTool = (typeof CODYNC_TOOLS)[number];

/** 派单只开放这五个工具。导入仍只用 thread_list 和 thread_read。 */
export function assertCodyncTool(name: string): CodyncTool {
  if ((CODYNC_TOOLS as readonly string[]).includes(name)) return name as CodyncTool;
  throw new ToolDeniedError(name);
}

export class CodyncUnavailable extends Error {
  constructor(message = "Codync 未连接") {
    super(message || "Codync 未连接");
    this.name = "CodyncUnavailable";
  }
}

export interface CodyncByteStream {
  on(event: "data", listener: (chunk: Buffer | Uint8Array | string) => void): void;
  on(event: "end", listener: () => void): void;
}

export interface CodyncChild {
  stdin: { write(chunk: Uint8Array | string): boolean; end(): void };
  stdout: CodyncByteStream;
  stderr?: CodyncByteStream;
  killed?: boolean;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}

export interface CodyncSpawnOptions {
  shell: false;
  env: NodeJS.ProcessEnv;
  stdio: ["pipe", "pipe", "pipe"];
}

export type CodyncSpawn = (command: string, args: string[], options: CodyncSpawnOptions) => CodyncChild;

export interface CodyncCallerOptions {
  transport?: CodyncTransport;
  env?: NodeJS.ProcessEnv;
  spawn?: CodyncSpawn;
  fetchImpl?: typeof fetch;
  /** 测试注入。设置后不再走样例板或本机进程。 */
  invoke?: (name: string, args: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
  /** 样例派单的可变线程。导入用的已完成样例仍从共用列表读取。 */
  sampleBoard?: SampleCodyncBoard;
  onSampleMutation?: () => Promise<void>;
}

interface CodyncState {
  env: NodeJS.ProcessEnv;
  spawn: CodyncSpawn;
  fetchImpl: typeof fetch;
  fixed: CodyncTransport | null;
  invoke: CodyncCallerOptions["invoke"] | null;
  sampleBoard: SampleCodyncBoard | null;
  onSampleMutation: (() => Promise<void>) | null;
}

const states = new WeakMap<CodyncCaller, CodyncState>();

export class CodyncCaller {
  constructor(options: CodyncCallerOptions = {}) {
    states.set(this, {
      env: options.env ?? process.env,
      spawn: options.spawn ?? defaultSpawn,
      fetchImpl: options.fetchImpl ?? fetch,
      fixed: options.transport ?? null,
      invoke: options.invoke ?? null,
      sampleBoard: options.sampleBoard ?? null,
      onSampleMutation: options.onSampleMutation ?? null,
    });
  }

  get transport(): CodyncTransport {
    return transportOf(states.get(this));
  }

  probe(): Promise<unknown> {
    return run(requireState(this), null, 8_000);
  }

  listDone(cursor?: string): Promise<unknown> {
    return loadDonePage(requireState(this), cursor);
  }

  read(botId: string, taskId: string): Promise<unknown> {
    return readThread(requireState(this), botId, taskId);
  }

  capabilities(): Promise<unknown> {
    return callTool(requireState(this), "worker_capabilities", {}, 8_000);
  }

  launch(args: Record<string, unknown>): Promise<unknown> {
    return callTool(requireState(this), "thread_launch", args, 20_000);
  }

  wait(botId: string, taskId: string, timeoutSecs = 0): Promise<unknown> {
    const timeout = Number.isFinite(timeoutSecs) && timeoutSecs > 0 ? timeoutSecs : 0;
    return callTool(
      requireState(this),
      "thread_wait",
      { botId, taskId, timeoutSecs: timeout },
      Math.min(60_000, (timeout + 5) * 1000),
    );
  }
}

function requireState(caller: CodyncCaller): CodyncState {
  const state = states.get(caller);
  if (!state) throw new CodyncUnavailable();
  return state;
}

function transportOf(state: CodyncState | undefined): CodyncTransport {
  if (!state) return "stdio";
  if (state.fixed) return state.fixed;
  if (state.env.CODYNC_MCP_URL?.trim()) return "http";
  return "stdio";
}

function defaultSpawn(command: string, args: string[], options: CodyncSpawnOptions): CodyncChild {
  return spawn(command, args, {
    shell: false,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  }) as unknown as CodyncChild;
}

async function loadDonePage(state: CodyncState, cursor?: string): Promise<unknown> {
  const args: Record<string, unknown> = { status: "done" };
  const page = cursor?.trim();
  if (page) args.cursor = page;
  return callTool(state, "thread_list", args, 20_000);
}

async function readThread(state: CodyncState, botId: string, taskId: string): Promise<unknown> {
  return callTool(state, "thread_read", { botId, taskId, view: "summary" }, 20_000);
}

async function callTool(
  state: CodyncState,
  name: CodyncTool,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  assertCodyncTool(name);
  if (state.invoke) return state.invoke(name, args, timeoutMs);
  if (transportOf(state) === "sample") return sampleTool(state, name, args);
  return run(state, name, timeoutMs, args);
}

async function sampleTool(state: CodyncState, name: CodyncTool, args: Record<string, unknown>): Promise<unknown> {
  const board = state.sampleBoard;
  const cursor = typeof args.cursor === "string" ? args.cursor : undefined;
  let result: unknown;
  if (name === "thread_list") result = board && !cursor?.trim() ? board.listDone() : sampleList(cursor);
  else if (name === "thread_read") {
    result = board
      ? board.read(textArg(args.botId), textArg(args.taskId))
      : sampleRead(textArg(args.botId), textArg(args.taskId));
  } else if (!board) throw new CodyncUnavailable();
  else if (name === "worker_capabilities") result = board.capabilities();
  else if (name === "thread_launch") result = board.launch(args);
  else if (name === "thread_wait") result = board.wait(textArg(args.botId), textArg(args.taskId));
  else throw new ToolDeniedError(name);
  if (state.onSampleMutation && (name === "thread_launch" || name === "thread_wait")) await state.onSampleMutation();
  return result;
}

function textArg(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function run(
  state: CodyncState,
  tool: CodyncTool | null,
  timeoutMs: number,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const transport = transportOf(state);
  if (transport === "sample") return undefined;
  assertConfiguredUrl(state);
  if (transport === "http") return httpCall(state, tool, args, timeoutMs);
  return stdioCall(state, tool, args, timeoutMs);
}

function sampleList(cursor?: string): unknown {
  if (cursor?.trim()) return { threads: [], next: null };
  return CODYNC_SAMPLE_THREAD_LIST;
}

function sampleRead(botId: string, taskId: string): unknown {
  const raw = CODYNC_SAMPLE_THREAD_READ[codyncReadKey(botId, taskId)];
  if (!raw) {
    const error = new Error("没有这条已完成的任务");
    error.name = "CodyncToolError";
    throw error;
  }
  return raw;
}

function assertConfiguredUrl(state: CodyncState): void {
  const raw = state.env.CODYNC_MCP_URL?.trim();
  if (!raw) {
    if (transportOf(state) === "http") throw new CodyncUnavailable();
    return;
  }
  const url = assertLoopbackUrl(raw);
  const token = state.env.CODYNC_MCP_TOKEN;
  if (token && `${url.username}${url.password}${url.search}${url.hash}`.includes(token)) {
    throw new CodyncUnavailable();
  }
}

function endpoint(state: CodyncState): string {
  const raw = state.env.CODYNC_MCP_URL?.trim() ?? "";
  if (!raw) throw new CodyncUnavailable();
  return assertLoopbackUrl(raw).toString();
}

function readArgv(env: NodeJS.ProcessEnv): string[] {
  const raw = env.CODYNC_MCP_ARGV;
  if (raw == null || raw.trim() === "") return [...DEFAULT_ARGV];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CodyncUnavailable();
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((item) => typeof item !== "string" || !item)) {
    throw new CodyncUnavailable();
  }
  return parsed as string[];
}

function assertTokenStaysOutOfArgv(argv: readonly string[], token: string | undefined): void {
  if (!token) return;
  if (argv.some((arg) => arg.includes(token))) throw new CodyncUnavailable();
}

function childEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  if (typeof source.CODYNC_MCP_TOKEN === "string") env.CODYNC_MCP_TOKEN = source.CODYNC_MCP_TOKEN;
  return env;
}

async function stdioCall(
  state: CodyncState,
  tool: CodyncTool | null,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  const argv = readArgv(state.env);
  assertTokenStaysOutOfArgv(argv, state.env.CODYNC_MCP_TOKEN);
  const command = argv[0];
  if (!command) throw new CodyncUnavailable();
  let child: CodyncChild;
  try {
    child = state.spawn(command, argv.slice(1), {
      shell: false,
      env: childEnv(state.env),
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    throw new CodyncUnavailable();
  }
  if (!child.stdin || !child.stdout) {
    safeKill(child);
    throw new CodyncUnavailable();
  }
  const reader = new FrameReader();
  child.stdout.on("data", (chunk) => reader.push(asBuffer(chunk)));
  child.stdout.on("end", () => reader.finish());
  child.stderr?.on("data", () => undefined);
  child.on("error", () => reader.fail(new CodyncUnavailable()));
  const timer = setTimeout(() => {
    reader.fail(timeoutError());
    safeKill(child);
  }, timeoutMs);
  try {
    let id = 1;
    let ready = false;
    for (const protocolVersion of PROTOCOL_VERSIONS) {
      const requestId = id;
      id += 1;
      writeFrame(child, initializeRequest(requestId, protocolVersion));
      const message = await reader.wait(requestId);
      if (message.error && isProtocolMismatch(message.error.message)) continue;
      if (message.error) throw new CodyncUnavailable();
      writeFrame(child, { jsonrpc: "2.0", method: "notifications/initialized" });
      ready = true;
      break;
    }
    if (!ready) throw new CodyncUnavailable();
    if (!tool) return undefined;
    const requestId = id;
    writeFrame(child, toolRequest(requestId, tool, args));
    return rawToolPayload(await reader.wait(requestId));
  } catch (error) {
    if (tool === "thread_launch" && isSubmitTimeout(error)) throw error;
    if (error instanceof CodyncUnavailable || isToolError(error)) throw error;
    throw new CodyncUnavailable();
  } finally {
    clearTimeout(timer);
    safeKill(child);
  }
}

async function httpCall(
  state: CodyncState,
  tool: CodyncTool | null,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  const url = endpoint(state);
  let sessionId: string | null = null;
  let rpcId = 1;
  const post = async (body: unknown, waitForBody: boolean): Promise<JsonRpcResponse | null> => {
    let response: Response;
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      if (sessionId) headers["mcp-session-id"] = sessionId;
      response = await state.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      if (tool === "thread_launch" && isSubmitTimeout(error)) throw error;
      throw new CodyncUnavailable();
    }
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const text = await response.text();
    if (response.status >= 300) throw new CodyncUnavailable();
    if (!waitForBody && !text.trim()) return null;
    if (!text.trim()) throw new CodyncUnavailable();
    try {
      return parseMcpBody(response.headers.get("content-type"), text);
    } catch {
      throw new CodyncUnavailable();
    }
  };
  let ready = false;
  for (const protocolVersion of PROTOCOL_VERSIONS) {
    const message = await post(initializeRequest(rpcId, protocolVersion), true);
    rpcId += 1;
    if (message?.error && isProtocolMismatch(message.error.message)) continue;
    if (!message || message.error) throw new CodyncUnavailable();
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, false);
    ready = true;
    break;
  }
  if (!ready) throw new CodyncUnavailable();
  if (!tool) return undefined;
  const message = await post(toolRequest(rpcId, tool, args), true);
  if (!message) throw new CodyncUnavailable();
  return rawToolPayload(message);
}

function initializeRequest(id: number, protocolVersion: string): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "graphiti-ui", version: "0.1.0" },
    },
  };
}

function toolRequest(id: number, name: CodyncTool, args: Record<string, unknown>): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

function isProtocolMismatch(message: string | undefined): boolean {
  return /protocol version|unsupported protocol/i.test(message ?? "");
}

function timeoutError(): Error {
  const error = new Error("The operation was aborted due to timeout");
  error.name = "TimeoutError";
  return error;
}

function isToolError(error: unknown): boolean {
  return error instanceof Error && error.name === "CodyncToolError";
}

function toolError(message: string): Error {
  const error = new Error(redact(message) || "Codync 工具调用失败");
  error.name = "CodyncToolError";
  return error;
}

function rawToolPayload(message: JsonRpcResponse): unknown {
  if (message.error) throw toolError(message.error.message || "MCP 调用失败");
  const result = message.result;
  if (!result) throw new CodyncUnavailable();
  if (result.isError) {
    const text = result.content?.map((item) => item.text ?? "").join("\n") || "工具返回错误";
    throw toolError(text);
  }
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return liftPayload(result.structuredContent);
  }
  const text = result.content?.find((item) => typeof item.text === "string")?.text;
  if (typeof text === "string") {
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return liftPayload(JSON.parse(trimmed) as unknown);
      } catch {
        return { text };
      }
    }
    return { text };
  }
  return result;
}

function liftPayload(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.error === "string" && record.error.trim()) throw toolError(record.error);
  if ("thread" in record || "threads" in record || "lastReply" in record) return record;
  if (record.result && typeof record.result === "object") return liftPayload(record.result);
  return record;
}

function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8"), body]);
}

function writeFrame(child: CodyncChild, payload: unknown): void {
  try {
    child.stdin.write(encodeFrame(payload));
  } catch {
    throw new CodyncUnavailable();
  }
}

function safeKill(child: CodyncChild): void {
  if (child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // 进程已经不在了。
  }
}

function asBuffer(chunk: Buffer | Uint8Array | string): Buffer {
  if (typeof chunk === "string") return Buffer.from(chunk);
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}

interface FrameWaiter {
  id: number;
  resolve: (message: JsonRpcResponse) => void;
  reject: (error: Error) => void;
}

class FrameReader {
  private buffer = Buffer.alloc(0);
  private failed: Error | null = null;
  private readonly pending = new Map<number, JsonRpcResponse>();
  private readonly waiters: FrameWaiter[] = [];

  push(chunk: Buffer): void {
    if (this.failed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    try {
      this.drain();
    } catch (error) {
      this.fail(error instanceof CodyncUnavailable ? error : new CodyncUnavailable());
    }
  }

  finish(): void {
    if (this.failed) return;
    try {
      this.drain();
    } catch (error) {
      this.fail(error instanceof CodyncUnavailable ? error : new CodyncUnavailable());
      return;
    }
    if (this.waiters.length > 0) this.fail(new CodyncUnavailable());
  }

  fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    const waiting = this.waiters.splice(0);
    for (const waiter of waiting) waiter.reject(error);
  }

  wait(id: number): Promise<JsonRpcResponse> {
    if (this.failed) return Promise.reject(this.failed);
    const existing = this.pending.get(id);
    if (existing) {
      this.pending.delete(id);
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ id, resolve, reject });
    });
  }

  private drain(): void {
    while (!this.failed) {
      const header = readHeader(this.buffer);
      if (!header) return;
      if (this.buffer.length < header.next + header.length) return;
      const body = this.buffer.subarray(header.next, header.next + header.length).toString("utf8");
      this.buffer = this.buffer.subarray(header.next + header.length);
      let message: JsonRpcResponse;
      try {
        message = JSON.parse(body) as JsonRpcResponse;
      } catch {
        throw new CodyncUnavailable();
      }
      this.deliver(message);
    }
  }

  private deliver(message: JsonRpcResponse): void {
    const id = numericId(message.id);
    if (id == null) return;
    const index = this.waiters.findIndex((waiter) => waiter.id === id);
    if (index >= 0) {
      const waiter = this.waiters.splice(index, 1)[0];
      waiter?.resolve(message);
      return;
    }
    this.pending.set(id, message);
  }
}

function readHeader(buffer: Buffer): { length: number; next: number } | null {
  const crlf = buffer.indexOf("\r\n\r\n");
  const lf = buffer.indexOf("\n\n");
  if (crlf < 0 && lf < 0) return null;
  const useCrlf = crlf >= 0 && (lf < 0 || crlf <= lf);
  const index = useCrlf ? crlf : lf;
  const header = buffer.subarray(0, index).toString("utf8");
  const match = /content-length:\s*(\d+)/i.exec(header);
  if (!match?.[1]) throw new CodyncUnavailable();
  const length = Number(match[1]);
  if (!Number.isFinite(length) || length > MAX_FRAME_BYTES) throw new CodyncUnavailable();
  return { length, next: index + (useCrlf ? 4 : 2) };
}

function numericId(id: unknown): number | null {
  if (typeof id === "number" && Number.isInteger(id)) return id;
  if (typeof id === "string" && /^\d+$/.test(id)) return Number(id);
  return null;
}
