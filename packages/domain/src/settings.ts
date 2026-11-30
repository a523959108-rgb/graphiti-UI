import { SettingsError } from "./errors.js";
import { assertLoopbackUrl } from "./loopback.js";
import { redact } from "./redact.js";
import { DEFAULT_SETTINGS, type Settings } from "./types.js";

const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export function assertLogPath(filePath: string): void {
  if (!filePath) return;
  const posix = filePath.startsWith("/");
  const windows = /^[A-Za-z]:[\\/]/.test(filePath);
  if (!posix && !windows) throw new SettingsError("日志路径必须是绝对路径");
  const base = filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  if (base === ".env" || base.startsWith(".env.") || base.endsWith(".env")) {
    throw new SettingsError("不会读取 .env 文件");
  }
}

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function cleanLabel(value: unknown, field: string): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > 80) throw new SettingsError(`${field} 过长`);
  assertClean(trimmed, field);
  return trimmed;
}

function asRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SettingsError("设置必须是对象");
  }
  return input as Record<string, unknown>;
}

export function parseSettings(input: unknown): Settings {
  const raw = asRecord(input);
  const mcpUrl = typeof raw.mcpUrl === "string" && raw.mcpUrl.trim() ? raw.mcpUrl.trim() : DEFAULT_SETTINGS.mcpUrl;
  assertClean(mcpUrl, "MCP 地址");
  let parsed: URL;
  try {
    parsed = assertLoopbackUrl(mcpUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP 地址不合法";
    throw new SettingsError(message);
  }
  assertClean(parsed.toString(), "MCP 地址");

  const groupId = typeof raw.groupId === "string" && raw.groupId.trim() ? raw.groupId.trim() : DEFAULT_SETTINGS.groupId;
  if (!GROUP_ID.test(groupId)) throw new SettingsError("group_id 只允许字母、数字、点、下划线和短横线");
  assertClean(groupId, "group_id");

  const logFilePath = typeof raw.logFilePath === "string" ? raw.logFilePath.trim() : "";
  assertLogPath(logFilePath);
  assertClean(logFilePath, "日志路径");

  if (!Array.isArray(raw.startCommand) && raw.startCommand != null && raw.startCommand !== "") {
    throw new SettingsError("启动命令必须是参数数组");
  }
  const startSource = Array.isArray(raw.startCommand) ? raw.startCommand : [];
  if (startSource.length > 20) throw new SettingsError("启动命令最多 20 个参数");
  const startCommand = startSource.map((item, index) => {
    if (typeof item !== "string" || !item.trim()) throw new SettingsError(`启动命令的第 ${index + 1} 项是空的`);
    if (item.length > 500) throw new SettingsError("启动命令的某一项过长");
    if (/[\r\n]/.test(item)) throw new SettingsError("启动命令的参数不能包含换行");
    const trimmed = item.trim();
    assertClean(trimmed, "启动命令");
    return trimmed;
  });

  const mode = raw.mode ?? DEFAULT_SETTINGS.mode;
  if (mode !== "live" && mode !== "sample") throw new SettingsError("模式只能是 live 或 sample");

  const embeddingDimensions = cleanLabel(raw.embeddingDimensions, "向量维度");
  if (embeddingDimensions && !/^\d{1,6}$/.test(embeddingDimensions)) {
    throw new SettingsError("向量维度必须是数字");
  }

  return {
    mcpUrl: parsed.toString(),
    groupId,
    logFilePath,
    startCommand,
    mode,
    modelLabel: cleanLabel(raw.modelLabel, "抽取模型"),
    embedderLabel: cleanLabel(raw.embedderLabel, "向量模型"),
    embeddingDimensions,
  };
}
