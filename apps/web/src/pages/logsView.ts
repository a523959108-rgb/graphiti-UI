import { redact } from "@graphiti-ui/domain";

export interface LogEntry {
  id: number;
  at: string;
  action: string;
  ok: boolean;
  summary: string;
}

export interface LogFile {
  path: string;
  text: string;
  error: string | null;
}

export interface LogResponse {
  entries: LogEntry[];
  file: LogFile;
}

export type LogOutcome = "all" | "ok" | "fail";

export interface LogFilters {
  keyword: string;
  action: string;
  outcome: LogOutcome;
}

export const EMPTY_LOG_FILTERS: LogFilters = { keyword: "", action: "", outcome: "all" };

const LOCAL_PATH =
  /(?:[A-Za-z]:[\\/](?:[^\\/\s"'<>|*?]+[\\/])*[^\\/\s"'<>|*?]+|\/(?:Users|home|root|var|tmp|opt|private|Volumes|usr|etc|Library)(?:\/[^/\s"'<>|]+)+)/g;

/** 去掉本机绝对路径，只留文件名。密钥和令牌再走一遍现有脱敏。 */
export function presentLogText(input: string): string {
  const concealed = input.replace(LOCAL_PATH, (match) => {
    const base = match.split(/[\\/]/).filter(Boolean).at(-1) ?? "路径";
    return `…/${base}`;
  });
  return redact(concealed);
}

export function logFiltersActive(filters: LogFilters): boolean {
  return filters.keyword.trim() !== "" || filters.action !== "" || filters.outcome !== "all";
}

export function operationActions(entries: LogEntry[]): string[] {
  const seen = new Set<string>();
  for (const entry of entries) seen.add(presentLogText(entry.action));
  return [...seen].sort((left, right) => left.localeCompare(right, "zh"));
}

function resultLabel(ok: boolean): "成功" | "失败" {
  return ok ? "成功" : "失败";
}

function haystack(entry: LogEntry, formatTime: (iso: string) => string): string {
  return [formatTime(entry.at), resultLabel(entry.ok), presentLogText(entry.action), presentLogText(entry.summary)]
    .join("\n")
    .toLowerCase();
}

/** 关键字、动作、成功或失败同时生效，不改原数组和筛选条件。 */
export function filterOperationLogs(
  entries: LogEntry[],
  filters: LogFilters,
  formatTime: (iso: string) => string,
): LogEntry[] {
  const keyword = filters.keyword.trim().toLowerCase();
  const action = filters.action;
  return entries.filter((entry) => {
    if (action && presentLogText(entry.action) !== action) return false;
    if (filters.outcome === "ok" && !entry.ok) return false;
    if (filters.outcome === "fail" && entry.ok) return false;
    if (!keyword) return true;
    return haystack(entry, formatTime).includes(keyword);
  });
}

export function operationExportText(entries: LogEntry[], formatTime: (iso: string) => string): string {
  const lines = entries.map((entry) =>
    [formatTime(entry.at), resultLabel(entry.ok), presentLogText(entry.action), presentLogText(entry.summary)].join("\t"),
  );
  const header = [
    "范围：当前筛选的操作记录",
    "说明：以下文本已脱敏。密钥、令牌和 .env 赋值显示为「已隐藏」。不含外部日志，不含本机完整路径。",
    `命中：${entries.length}`,
  ];
  const body = lines.length === 0 ? ["（没有命中的操作记录）"] : ["时间\t结果\t动作\t摘要", ...lines];
  return presentLogText([...header, ...body].join("\n"));
}

export interface ExternalLogView {
  configured: boolean;
  fileName: string | null;
  status: "missing" | "ready" | "failed";
  statusLabel: string;
  tone: "neutral" | "success" | "danger";
  scopeNote: string;
  body: string;
  error: string | null;
}

export function describeExternalLog(file: LogFile): ExternalLogView {
  const configured = file.path.trim().length > 0;
  const base = file.path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  const fileName = base ? presentLogText(base) : null;
  const body = presentLogText(file.text);
  const error = file.error ? presentLogText(file.error) : null;
  if (!configured) {
    return {
      configured,
      fileName: null,
      status: "missing",
      statusLabel: "未配置",
      tone: "neutral",
      scopeNote: "没有配置外部日志。导出只说明范围，不含操作记录，也不含本机路径。",
      body: "",
      error: null,
    };
  }
  if (error) {
    return {
      configured,
      fileName,
      status: "failed",
      statusLabel: "读取失败",
      tone: "danger",
      scopeNote: fileName
        ? `读取失败。页面和导出只保留文件名 ${fileName}，不保留完整路径。`
        : "读取失败。页面和导出不保留完整路径。",
      body,
      error,
    };
  }
  return {
    configured,
    fileName,
    status: "ready",
    statusLabel: "已读取尾段",
    tone: "success",
    scopeNote: fileName
      ? `下面是服务端返回的尾段。文件名 ${fileName}。完整路径不出现在页面和导出里。`
      : "下面是服务端返回的尾段。完整路径不出现在页面和导出里。",
    body,
    error: null,
  };
}

export function externalExportText(file: LogFile): string {
  const view = describeExternalLog(file);
  const lines = [
    "范围：外部日志尾段",
    "说明：只包含服务端已返回并再次脱敏的尾段。不含操作记录，不含本机完整路径。",
    `文件名：${view.fileName ?? "未配置"}`,
  ];
  if (!view.configured) lines.push("（没有配置外部日志文件）");
  else if (view.error) {
    lines.push(`读取说明：${view.error}`);
    if (view.body) lines.push(view.body);
  } else lines.push(view.body || "（尾段是空的）");
  return presentLogText(lines.join("\n"));
}

export function logDownloadName(kind: "operations" | "external"): string {
  return kind === "operations" ? "操作记录-当前筛选.txt" : "外部日志尾段.txt";
}

/** 刷新失败时留下已加载的响应；成功时换成新的。筛选不在这里。 */
export function applyLogLoad(
  current: LogResponse | null,
  result: { ok: true; data: LogResponse } | { ok: false },
): LogResponse | null {
  if (result.ok) return result.data;
  return current;
}
