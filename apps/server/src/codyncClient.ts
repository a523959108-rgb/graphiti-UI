import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { assertLoopbackUrl, parseMcpBody, redact, SampleCodyncBoard, stripSensitive, ToolDeniedError } from "@graphiti-ui/domain";
import type { JsonRpcResponse } from "@graphiti-ui/domain";
import { CODYNC_SAMPLE_THREAD_LIST, CODYNC_SAMPLE_THREAD_READ, codyncReadKey } from "@graphiti-ui/domain";

/**
 * 本机 Codync 客户端。导入和派单共用这一份。
 * 实时传输是 MCP stdio，新版本用逐行 JSON，显式旧命令沿用 Content-Length。
 * 令牌只放进子进程环境变量 CODYNC_MCP_TOKEN，不进入参数、数据文件、日志或 HTTP 响应。
 * 导入调用 thread_list（status: done）和 thread_read（view: summary）。
 * 派单再调用 worker_capabilities、thread_launch 和 thread_wait。
 * 不调用 thread_send、thread_steer、thread_interrupt、routine_run、workflow_run。
 */

function installedCodync(): string {
  if (process.platform === "darwin") {
    const binary = "Codync.app/Contents/Resources/codync-host";
    for (const apps of ["/Applications", path.join(homedir(), "Applications")]) {
      const candidate = path.join(apps, binary);
      if (existsSync(candidate)) return candidate;
    }
  }
  return "codync-host";
}
const PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export type CodyncTransport = "stdio" | "sample" | "http";

/** 导入侧只用这四个成员。测试里的假客户端可以不实现派单。 */
export interface CodyncImportCaller {
  readonly transport: CodyncTransport;
  probe(): Promise<unknown>;
  listDone(cursor?: string): Promise<unknown>;
  read(botId: string, taskId: string): Promise<unknown>;
}
type CodyncTool = "thread_list" | "thread_read" | "worker_capabilities" | "thread_launch" | "thread_wait";

const ALLOWED_TOOLS = new Set<string>(["thread_list", "thread_read", "worker_capabilities", "thread_launch", "thread_wait"]);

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
}

interface CodyncState {
  env: NodeJS.ProcessEnv;
  spawn: CodyncSpawn;
  fetchImpl: typeof fetch;
  fixed: CodyncTransport | null;
}

const states = new WeakMap<CodyncCaller, CodyncState>();

export class CodyncCaller {
  constructor(options: CodyncCallerOptions = {}) {
    states.set(this, {
      env: options.env ?? process.env,
      spawn: options.spawn ?? defaultSpawn,
      fetchImpl: options.fetchImpl ?? fetch,
      fixed: options.transport ?? null,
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
    assertCodyncTool("worker_capabilities");
    if (this.transport === "sample") return Promise.resolve(stripSensitive(dispatchBoard().capabilities()));
    return run(requireState(this), "worker_capabilities", 8_000);
  }

  launch(args: Record<string, unknown>): Promise<unknown> {
    assertCodyncTool("thread_launch");
    if (this.transport === "sample") {
      const result = stripSensitive(dispatchBoard().launch(args));
      return notifyDispatchSample().then(() => result);
    }
    return run(requireState(this), "thread_launch", 20_000, args);
  }

  wait(botId: string, taskId: string, timeoutSecs = 0): Promise<unknown> {
    assertCodyncTool("thread_wait");
    const timeout = Math.min(50, Math.max(0, Math.round(timeoutSecs)));
    if (this.transport === "sample") {
      const result = stripSensitive(dispatchBoard().wait(botId, taskId));
      return notifyDispatchSample().then(() => result);
    }
    return run(requireState(this), "thread_wait", Math.min(60_000, (timeout + 5) * 1000), {
      botId,
      taskId,
      timeoutSecs: timeout,
    });
  }
}

/** 派单样例线程。导入的 list/read 样例不走这里。 */
let dispatchBoardRef = new SampleCodyncBoard();
let dispatchBoardAfter: (() => Promise<void>) | null = null;

export function bindDispatchSample(board: SampleCodyncBoard, after?: () => Promise<void>): void {
  dispatchBoardRef = board;
  dispatchBoardAfter = after ?? null;
}

export function assertCodyncTool(name: string): string {
  if (!ALLOWED_TOOLS.has(name)) throw new ToolDeniedError(name);
  return name;
}

function dispatchBoard(): SampleCodyncBoard {
  return dispatchBoardRef;
}

function notifyDispatchSample(): Promise<void> {
  return dispatchBoardAfter ? dispatchBoardAfter() : Promise.resolve();
}

function readDispatchSample(botId: string, taskId: string): unknown | undefined {
  const found = dispatchBoardRef.toJSON().threads.some((item) => item.botId === botId && item.taskId === taskId);
  if (!found) return undefined;
  return dispatchBoardRef.read(botId, taskId);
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
  if (transportOf(state) === "sample") return sampleList(cursor);
  const args: Record<string, unknown> = { status: "done" };
  const page = cursor?.trim();
  if (page) args.cursor = page;
  return run(state, "thread_list", 20_000, args);
}

async function readThread(state: CodyncState, botId: string, taskId: string): Promise<unknown> {
  if (transportOf(state) === "sample") {
    const simulated = readDispatchSample(botId, taskId);
    if (simulated !== undefined) return stripSensitive(simulated);
    return sampleRead(botId, taskId);
  }
  return run(state, "thread_read", 20_000, { botId, taskId, view: "summary" });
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
  if (raw == null || raw.trim() === "") return [installedCodync(), "mcp", "network"];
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
  const lines = argv.includes("network") || state.env.CODYNC_MCP_FRAMING === "ndjson";
  const reader = new FrameReader(lines);
  const send = (payload: unknown) => writeFrame(child, payload, lines);
  child.stdout.on("data", (chunk) => reader.push(asBuffer(chunk)));
  child.stdout.on("end", () => reader.finish());
  child.stderr?.on("data", () => undefined);
  child.on("error", () => reader.fail(new CodyncUnavailable()));
  const timer = setTimeout(() => {
    reader.fail(new CodyncUnavailable());
    safeKill(child);
  }, timeoutMs);
  try {
    let id = 1;
    let ready = false;
    for (const protocolVersion of PROTOCOL_VERSIONS) {
      const requestId = id;
      id += 1;
      send(initializeRequest(requestId, protocolVersion));
      const message = await reader.wait(requestId);
      if (message.error && isProtocolMismatch(message.error.message)) continue;
      if (message.error) throw new CodyncUnavailable();
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      ready = true;
      break;
    }
    if (!ready) throw new CodyncUnavailable();
    if (!tool) return undefined;
    const requestId = id;
    send(toolRequest(requestId, tool, args));
    return rawToolPayload(await reader.wait(requestId));
  } catch (error) {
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
    } catch {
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

function isToolError(error: unknown): boolean {
  return error instanceof Error && (error.name === "CodyncToolError" || error.name === "CodyncPermissionError");
}

function toolError(message: string): Error {
  const error = new Error(redact(message) || "Codync 工具调用失败");
  error.name = /unauthori[sz]ed|forbidden|permission denied|not permitted|not allowed|未授权|权限不足/i.test(message) ? "CodyncPermissionError" : "CodyncToolError";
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

function writeFrame(child: CodyncChild, payload: unknown, lines: boolean): void {
  try {
    child.stdin.write(lines ? JSON.stringify(payload) + "\n" : encodeFrame(payload));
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
  constructor(private readonly lines: boolean) {}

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
      if (this.lines) {
        const end = this.buffer.indexOf(10);
        if (end > MAX_FRAME_BYTES || (end === -1 && this.buffer.length > MAX_FRAME_BYTES)) throw new CodyncUnavailable();
        if (end === -1) return;
        const line = this.buffer.subarray(0, end).toString("utf8").trim();
        this.buffer = this.buffer.subarray(end + 1);
        if (line) this.deliver(JSON.parse(line) as JsonRpcResponse);
        continue;
      }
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
