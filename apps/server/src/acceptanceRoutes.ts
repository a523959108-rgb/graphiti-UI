import { SettingsError } from "@graphiti-ui/domain";
import type { Hono } from "hono";
import {
  ACCEPTANCE_FIXTURES,
  ACCEPTANCE_STATE_DIR,
  AcceptanceUsageError,
  acceptanceFailureMessage,
  createLiveClients,
  renderAcceptanceReport,
  runAcceptance,
  validateAcceptanceTarget,
  type AcceptanceFixture,
  type AcceptanceRunInput,
  type LiveClients,
} from "./liveAcceptance.js";
import type { LogBuffer } from "./logBuffer.js";

/**
 * 把 `npm run accept:codync` 收成诊断页能调用的窄接口。
 * 只接受来源、夹具、模式、测试 Bot 和测试分组。不接受命令、地址或凭证。
 * 夹具不创建实机客户端。写入仍走 liveAcceptance 里的回执、超时核对和导入去重。
 */

const MAX_BODY_BYTES = 4096;
const ALLOWED_KEYS = new Set(["source", "fixture", "mode", "targetBotId", "groupId"]);
const FIXTURE_SET = new Set<string>(ACCEPTANCE_FIXTURES);

export interface AcceptanceRouteDeps {
  logs: LogBuffer;
  now: () => Date;
  /** 测试用来拦住实机连接。缺省才使用当前进程的环境。 */
  env?: NodeJS.ProcessEnv;
  openLive?: (env: NodeJS.ProcessEnv, options: { persist: boolean }) => Promise<LiveClients>;
}

function textBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AcceptanceUsageError("验收请求必须是对象。");
  }
  const body = value as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new AcceptanceUsageError("验收只接受来源、夹具、模式、测试 Bot 和测试分组。");
    }
    if (typeof body[key] !== "string") throw new AcceptanceUsageError("验收字段只能是文本。");
  }
  return body;
}

function fixtureOf(value: string): AcceptanceFixture {
  if (!FIXTURE_SET.has(value)) {
    throw new AcceptanceUsageError("夹具只能是 unconfigured、read-only、permission、timeout、duplicate 或 redaction。");
  }
  return value as AcceptanceFixture;
}

export function parseAcceptanceRequest(value: unknown, now: string): AcceptanceRunInput {
  const body = textBody(value);
  const source = body.source;
  if (source !== "fixture" && source !== "live") {
    throw new AcceptanceUsageError("来源只能是 fixture 或 live。");
  }
  if (source === "fixture") {
    if ("mode" in body || "targetBotId" in body || "groupId" in body) {
      throw new AcceptanceUsageError("样例只接受夹具名称，不会连接服务，也不会写入。");
    }
    if (typeof body.fixture !== "string") throw new AcceptanceUsageError("样例必须给出夹具名称。");
    return { source: "fixture", fixture: fixtureOf(body.fixture), now };
  }
  if ("fixture" in body) throw new AcceptanceUsageError("本机验收不要同时指定夹具。");
  const mode = body.mode === undefined ? "read" : body.mode;
  if (mode !== "read" && mode !== "write") throw new AcceptanceUsageError("模式只能是 read 或 write。");
  const target = validateAcceptanceTarget(mode, typeof body.targetBotId === "string" ? body.targetBotId : "", typeof body.groupId === "string" ? body.groupId : "");
  return { source: "live", mode, targetBotId: target.bot, groupId: target.group, now };
}

export function mountAcceptanceRoutes(app: Hono, deps: AcceptanceRouteDeps): void {
  app.post("/api/integration/acceptance", async (c) => {
    const declared = Number(c.req.header("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return c.json({ error: "验收请求过大。" }, 400);
    }
    let raw = "";
    try {
      raw = await c.req.text();
    } catch (error) {
      const message = acceptanceFailureMessage(error);
      deps.logs.push("Codync 验收", false, message);
      return c.json({ error: message }, 400);
    }
    if (raw.length > MAX_BODY_BYTES) return c.json({ error: "验收请求过大。" }, 400);

    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      const input = parseAcceptanceRequest(parsed, deps.now().toISOString());
      const report =
        input.source === "fixture"
          ? await runAcceptance(input)
          : await runAcceptance({
              ...input,
              clients: await (deps.openLive ?? createLiveClients)(deps.env ?? process.env, {
                persist: input.mode === "write",
              }),
              stateDir: input.mode === "write" ? ACCEPTANCE_STATE_DIR : null,
            });
      const note = report.fixture
        ? `夹具 ${report.fixture} ${report.outcomeLabel}`
        : `本机 ${report.mode === "write" ? "写入" : "只读"} ${report.outcomeLabel}`;
      deps.logs.push("Codync 验收", report.ok, note);
      return c.json({ report, text: renderAcceptanceReport(report) });
    } catch (error) {
      const message = error instanceof SyntaxError ? "验收请求不是合法的 JSON。" : acceptanceFailureMessage(error);
      const status = error instanceof AcceptanceUsageError || error instanceof SettingsError || error instanceof SyntaxError ? 400 : 500;
      deps.logs.push("Codync 验收", false, message);
      return c.json({ error: message }, status);
    }
  });
}
