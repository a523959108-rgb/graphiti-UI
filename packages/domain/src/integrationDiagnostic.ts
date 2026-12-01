import { redact } from "./redact.js";

/**
 * Graphiti 与 Codync 的本机集成诊断。
 *
 * 领域层只根据探测快照下结论，不发起网络请求，也不启动进程。
 * 快照由可替换的 IntegrationProbe 提供。派单 Agent 的 Codync 客户端以后实现这个接口即可，诊断规则不用改。
 * 诊断允许的工具都是只读的。出现写入、派单或未列入的工具时，整次结果作废。
 */

export const DIAGNOSTIC_READ_ONLY_TOOLS = [
  "initialize",
  "notifications/initialized",
  "tools/list",
  "get_status",
  "search_nodes",
  "search_memory_facts",
  "get_episodes",
  "get_episode_entities",
  "get_entity_edge",
  "worker_capabilities",
  "thread_list",
  "thread_read",
  "thread_wait",
  "routine_list",
  "workflow_list",
] as const;

export type DiagnosticReadOnlyTool = (typeof DIAGNOSTIC_READ_ONLY_TOOLS)[number];

/** 这些调用会写入、派单或改状态。诊断探针不得使用。 */
export const DIAGNOSTIC_FORBIDDEN_TOOLS = [
  "add_memory",
  "clear_graph",
  "delete_episode",
  "delete_entity_edge",
  "build_communities",
  "summarize_saga",
  "add_triplet",
  "thread_launch",
  "thread_send",
  "thread_steer",
  "thread_interrupt",
  "thread_pending",
  "routine_run",
  "workflow_run",
] as const;

export const DIAGNOSTIC_FACT_QUERY = "集成诊断";
export const CODYNC_STDIO_COMMAND = "codync-host";
export const CODYNC_STDIO_ARGS = ["mcp", "network"] as const;
export const INTEGRATION_SAMPLE_TARGET = "sample-dispatch";

const READ_ONLY = new Set<string>(DIAGNOSTIC_READ_ONLY_TOOLS);
const READ_LEVELS = new Set(["read", "ask", "auto", "allow"]);
const DISPATCH_LEVELS = new Set(["ask", "auto", "allow"]);

export const DIAGNOSTIC_NEXT = {
  ready:
    "Graphiti 与 Codync 都已通过只读诊断，目标 Bot 可以读取并派单。下一步把探测接口换成派单 Agent 的 Codync 客户端。本页不会发起派单。",
  tasksEmpty: "目标 Bot 的可见线程是 0 条。thread_list 已成功返回，这是空任务列表。有新的派单之后再查看。",
  codyncOffline:
    "Codync 的 MCP 握手没有完成。在 Mac 上确认 codync-host 服务正在运行，然后只重试这次只读诊断。",
  commandMissing: "找不到 Codync 的本机 stdio 命令。在 Mac 上确认 codync-host 位于 PATH。诊断不会安装或启动它。",
  credential:
    "Codync 拒绝了当前凭证。在 Codync 的 MCP access 里重新签发令牌，只写入本机环境后再诊断。不要把令牌贴进页面、摘要或仓库。",
  botPermission:
    "已经连上 Codync，但 worker_capabilities 的授权 Bot 里没有目标 Bot。在 MCP access 里把这个 Bot 授权给本应用后再诊断。",
  readOnly:
    "可以读取该 Bot 的线程。当前级别不能派单。若需要派单，把该 Bot 的级别调到 ask、auto 或 allow。诊断本身只调用只读工具。",
  graphitiOffline:
    "Graphiti MCP 没有完成握手。确认 127.0.0.1:8765 上已有共享服务后再诊断。本控制台不会另起写入进程。",
  graphitiQuery: "Graphiti 已握手，只读查询没有成功。看脱敏后的说明，确认分组可用后再试。诊断不会改用 add_memory。",
  violation: "这次探测调用了写入、派单或未列入的工具。诊断已中止，不能把条目当成通过。",
  skipped: "前面的只读步骤尚未通过，这一项没有调用。",
  unwired:
    "本机探测尚未接到 Codync 客户端。样例诊断可以继续使用。把派单 Agent 的客户端实现为 IntegrationProbe，创建应用时传入 integrationProbe，再选用本机探测。",
} as const;

export type DiagnosticKind =
  | "ready"
  | "empty"
  | "permission"
  | "credential"
  | "offline"
  | "skipped"
  | "failed"
  | "violation";

export type IntegrationOutcome =
  | "ready"
  | "codync-offline"
  | "graphiti-offline"
  | "graphiti-query"
  | "credential"
  | "bot-permission"
  | "read-only"
  | "probe-violation"
  | "unwired";

export type DiagnosticTone = "ok" | "warn" | "danger";

export interface ProbeFailureInput {
  message: string;
  httpStatus?: number | null;
  /** 客户端已经分好类时使用。只接受 offline、credential、permission。 */
  code?: string | null;
}

export interface ServiceHandshakeObservation {
  attempted: boolean;
  ok: boolean;
  protocolVersion: string | null;
  serverName: string | null;
  serverVersion: string | null;
  failure?: ProbeFailureInput;
}

export interface GraphitiQueryObservation {
  tool: string;
  attempted: boolean;
  ok: boolean;
  count: number | null;
  failure?: ProbeFailureInput;
}

export interface CodyncCommandObservation {
  command: string;
  args: string[];
  available: boolean;
  resolvedPath: string | null;
  detail: string;
}

export interface CodyncBotObservation {
  botId: string;
  name: string;
  folder: string;
  level: string;
}

export interface CodyncCapabilitiesObservation {
  ok: boolean;
  accessLevel: string | null;
  folders: string[];
  bots: CodyncBotObservation[];
  failure?: ProbeFailureInput;
}

export interface CodyncTaskObservation {
  ok: boolean;
  count: number | null;
  failure?: ProbeFailureInput;
}

export interface IntegrationProbeSnapshot {
  checkedAt: string;
  targetBotId: string;
  groupId: string;
  source: "sample" | "live";
  scenario: string | null;
  /** 为真时表示本机客户端还没接上，不能把「命令不可用」说成服务断开。 */
  unwired?: boolean;
  toolsCalled: string[];
  graphiti: {
    handshake: ServiceHandshakeObservation;
    query: GraphitiQueryObservation;
  };
  codync: {
    command: CodyncCommandObservation;
    handshake: ServiceHandshakeObservation;
    capabilities: CodyncCapabilitiesObservation | null;
    tasks: CodyncTaskObservation | null;
  };
}

export interface IntegrationProbeRequest {
  targetBotId: string;
  groupId: string;
  now: string;
}

/** 可替换的探测接口。实现只能调用 DIAGNOSTIC_READ_ONLY_TOOLS 里的工具。 */
export interface IntegrationProbe {
  collect(request: IntegrationProbeRequest): Promise<IntegrationProbeSnapshot>;
}

export interface DiagnosticCheck {
  id: string;
  title: string;
  kind: DiagnosticKind;
  label: string;
  detail: string;
  nextStep: string;
}

export interface DiagnosticBotView {
  botId: string;
  name: string;
  folder: string;
  level: string;
  target: boolean;
  canRead: boolean;
  canDispatch: boolean;
}

export interface IntegrationDiagnosis {
  checkedAt: string;
  checkedAtLabel: string;
  targetBotId: string;
  groupId: string;
  source: "sample" | "live";
  scenario: string | null;
  sourceNote: string;
  accepted: boolean;
  outcome: IntegrationOutcome;
  outcomeLabel: string;
  tone: DiagnosticTone;
  nextStep: string;
  readOnly: true;
  toolsCalled: string[];
  forbiddenTools: string[];
  graphiti: {
    handshake: DiagnosticCheck;
    query: DiagnosticCheck;
  };
  codync: {
    command: DiagnosticCheck;
    handshake: DiagnosticCheck;
    bots: DiagnosticBotView[];
    workingDirectory: DiagnosticCheck;
    read: DiagnosticCheck;
    dispatch: DiagnosticCheck;
    tasks: DiagnosticCheck;
  };
  summary: string;
}

export interface LevelAccess {
  canRead: boolean;
  canDispatch: boolean;
}

const KIND_LABEL: Record<DiagnosticKind, string> = {
  ready: "通过",
  empty: "空任务列表",
  permission: "权限不足",
  credential: "凭证失效",
  offline: "服务断开",
  skipped: "未检查",
  failed: "未成功",
  violation: "诊断已中止",
};

const OUTCOME_LABEL: Record<IntegrationOutcome, string> = {
  ready: "全部就绪",
  "codync-offline": "Codync 离线",
  "graphiti-offline": "Graphiti 未连上",
  "graphiti-query": "Graphiti 只读查询未成功",
  credential: "凭证失效",
  "bot-permission": "无目标 Bot 权限",
  "read-only": "可读取但不可派单",
  "probe-violation": "诊断已中止",
  unwired: "本机探测尚未接线",
};

export function accessFromLevel(level: string): LevelAccess {
  const normalized = level.trim().toLowerCase();
  return {
    canRead: READ_LEVELS.has(normalized),
    canDispatch: DISPATCH_LEVELS.has(normalized),
  };
}

export function classifyProbeFailure(failure: ProbeFailureInput | undefined): "offline" | "credential" | "permission" {
  const code = failure?.code?.trim();
  if (code === "offline" || code === "credential" || code === "permission") return code;
  const status = failure?.httpStatus ?? null;
  if (status === 401) return "credential";
  if (status === 403) return "permission";
  if (status === 502 || status === 503 || status === 504) return "offline";
  const text = (failure?.message ?? "").toLowerCase();
  if (
    /unauthorized|invalid[_ ]token|token (expired|revoked|invalid)|authentication (failed|required)|凭证失效|令牌无效|令牌已失效|未登录/.test(
      text,
    )
  ) {
    return "credential";
  }
  if (/forbidden|access denied|not allowed|permission|insufficient|权限不足|不允许/.test(text)) return "permission";
  return "offline";
}

export function redactDiagnosticText(input: string): string {
  const token = /\bcdy(?:_[a-z0-9]+)+_[A-Za-z0-9_-]{4,}\b/gi;
  const home = /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|\\Users\\[^\\\s]+)/g;
  return redact(input).replace(token, "[已隐藏]").replace(home, "~");
}

export function forbiddenDiagnosticTools(tools: readonly string[]): string[] {
  const found: string[] = [];
  for (const tool of tools) {
    if (!READ_ONLY.has(tool) && !found.includes(tool)) found.push(tool);
  }
  return found;
}

export function formatDiagnosticTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return redactDiagnosticText(iso);
  const text = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${text}（北京时间）`;
}

function failureDetail(failure: ProbeFailureInput | undefined, fallback: string): string {
  const message = redactDiagnosticText(failure?.message ?? "").trim();
  const status = failure?.httpStatus;
  const statusText = typeof status === "number" ? `HTTP ${status}` : "";
  if (message && statusText && !message.includes(statusText)) return `${statusText}。${message}`;
  return message || statusText || fallback;
}

function check(
  id: string,
  title: string,
  kind: DiagnosticKind,
  label: string,
  detail: string,
  nextStep: string,
): DiagnosticCheck {
  return {
    id,
    title,
    kind,
    label,
    detail: redactDiagnosticText(detail),
    nextStep: redactDiagnosticText(nextStep),
  };
}

function skipped(id: string, title: string, detail: string, nextStep: string = DIAGNOSTIC_NEXT.skipped): DiagnosticCheck {
  return check(id, title, "skipped", KIND_LABEL.skipped, detail, nextStep);
}

function fromFailure(
  id: string,
  title: string,
  failure: ProbeFailureInput | undefined,
  nextStep: string,
): DiagnosticCheck {
  const kind = classifyProbeFailure(failure);
  return check(id, title, kind, KIND_LABEL[kind], failureDetail(failure, KIND_LABEL[kind]), nextStep);
}

function nextForTransport(kind: "offline" | "credential" | "permission", side: "graphiti" | "codync"): string {
  if (kind === "credential") return DIAGNOSTIC_NEXT.credential;
  if (kind === "permission") return side === "graphiti" ? DIAGNOSTIC_NEXT.graphitiQuery : DIAGNOSTIC_NEXT.botPermission;
  return side === "graphiti" ? DIAGNOSTIC_NEXT.graphitiOffline : DIAGNOSTIC_NEXT.codyncOffline;
}

function handshakeCheck(id: string, title: string, observed: ServiceHandshakeObservation, side: "graphiti" | "codync"): DiagnosticCheck {
  if (!observed.attempted) {
    const detail = side === "codync" ? "Codync 命令不可用，没有发起 MCP 握手。" : "没有发起 MCP 握手。";
    return skipped(id, title, detail);
  }
  if (!observed.ok) {
    const kind = classifyProbeFailure(observed.failure);
    return fromFailure(id, title, observed.failure, nextForTransport(kind, side));
  }
  const protocol = observed.protocolVersion ? `协议 ${observed.protocolVersion}` : "协议版本未返回";
  const server = [observed.serverName, observed.serverVersion].filter(Boolean).join(" ");
  const detail = server ? `${protocol}，${server}` : protocol;
  return check(id, title, "ready", "已握手", detail, "");
}

function presentBots(bots: CodyncBotObservation[], targetBotId: string): DiagnosticBotView[] {
  return bots.map((bot) => {
    const access = accessFromLevel(bot.level);
    return {
      botId: redactDiagnosticText(bot.botId),
      name: redactDiagnosticText(bot.name) || "未命名 Bot",
      folder: redactDiagnosticText(bot.folder),
      level: redactDiagnosticText(bot.level.trim() || "未返回"),
      target: bot.botId === targetBotId,
      canRead: access.canRead,
      canDispatch: access.canDispatch,
    };
  });
}

function findTarget(bots: DiagnosticBotView[]): DiagnosticBotView | null {
  return bots.find((bot) => bot.target) ?? null;
}

function diagnoseAccepted(snapshot: IntegrationProbeSnapshot): IntegrationDiagnosis {
  const targetBotId = redactDiagnosticText(snapshot.targetBotId);
  const graphitiHandshake = handshakeCheck("graphiti-handshake", "MCP 握手", snapshot.graphiti.handshake, "graphiti");
  const graphitiQuery = diagnoseGraphitiQuery(snapshot.graphiti.query, graphitiHandshake.kind);
  const command = diagnoseCommand(snapshot.codync.command);
  const codyncHandshake =
    command.kind === "ready"
      ? handshakeCheck("codync-handshake", "MCP 握手", snapshot.codync.handshake, "codync")
      : skipped("codync-handshake", "MCP 握手", "stdio 命令不可用，没有发起 MCP 握手。");

  const capabilities = snapshot.codync.capabilities;
  const capabilitiesFailed = !capabilities || !capabilities.ok;
  const bots = capabilities?.ok ? presentBots(capabilities.bots, snapshot.targetBotId) : [];
  const target = findTarget(bots);
  const directory = diagnoseDirectory(snapshot, capabilitiesFailed, target);
  const read = diagnoseRead(snapshot, capabilities, capabilitiesFailed, target);
  const dispatch = diagnoseDispatch(snapshot, capabilities, capabilitiesFailed, target);
  const tasks = diagnoseTasks(snapshot.codync.tasks, codyncHandshake.kind, capabilitiesFailed);

  const outcome = pickOutcome({
    graphitiHandshake,
    graphitiQuery,
    command,
    codyncHandshake,
    capabilities,
    target,
    read,
    dispatch,
    tasks,
  });
  const nextStep = overallNextStep(outcome, command, tasks);
  const draft = baseDiagnosis(snapshot, targetBotId, true, [], outcome, nextStep);
  draft.graphiti = { handshake: graphitiHandshake, query: graphitiQuery };
  draft.codync = {
    command,
    handshake: codyncHandshake,
    bots,
    workingDirectory: directory,
    read,
    dispatch,
    tasks,
  };
  draft.summary = buildSummary(draft);
  return draft;
}

function diagnoseGraphitiQuery(observed: GraphitiQueryObservation, handshakeKind: DiagnosticKind): DiagnosticCheck {
  if (!observed.attempted || handshakeKind !== "ready") {
    return skipped("graphiti-query", "只读查询", "MCP 握手尚未通过，没有调用 search_memory_facts。");
  }
  if (!READ_ONLY.has(observed.tool)) {
    return check(
      "graphiti-query",
      "只读查询",
      "violation",
      KIND_LABEL.violation,
      `查询工具 ${observed.tool} 不在只读名单里。`,
      DIAGNOSTIC_NEXT.violation,
    );
  }
  if (!observed.ok) {
    const kind = classifyProbeFailure(observed.failure);
    const label = kind === "offline" ? KIND_LABEL.offline : kind === "credential" ? KIND_LABEL.credential : kind === "permission" ? KIND_LABEL.permission : "未成功";
    const mapped: DiagnosticKind = kind === "offline" || kind === "credential" || kind === "permission" ? kind : "failed";
    return check(
      "graphiti-query",
      "只读查询",
      mapped,
      label,
      failureDetail(observed.failure, "只读查询没有成功。"),
      kind === "credential" ? DIAGNOSTIC_NEXT.credential : DIAGNOSTIC_NEXT.graphitiQuery,
    );
  }
  const count = observed.count ?? 0;
  return check(
    "graphiti-query",
    "只读查询",
    "ready",
    "查询成功",
    `${observed.tool} 成功，返回 ${count} 条。没有展示事实正文。`,
    "",
  );
}

function diagnoseCommand(observed: CodyncCommandObservation): DiagnosticCheck {
  const rendered = [observed.command, ...observed.args].filter(Boolean).join(" ");
  if (!observed.available) {
    const detail = observed.detail
      ? `${rendered || CODYNC_STDIO_COMMAND} 不可用。${observed.detail}`
      : `${rendered || CODYNC_STDIO_COMMAND} 不在 PATH 里。`;
    return check("codync-command", "stdio 命令", "offline", "命令不可用", detail, DIAGNOSTIC_NEXT.commandMissing);
  }
  const path = observed.resolvedPath ? `路径 ${observed.resolvedPath}。` : "没有返回解析路径。";
  const detail = observed.detail ? `${rendered} 可用。${path}${observed.detail}` : `${rendered} 可用。${path}`;
  return check("codync-command", "stdio 命令", "ready", "命令可用", detail, "");
}

function blockedBeforeCapabilities(snapshot: IntegrationProbeSnapshot, id: string, title: string): DiagnosticCheck | null {
  if (!snapshot.codync.command.available) {
    return skipped(id, title, "stdio 命令不可用，没有读取 worker_capabilities。");
  }
  if (!snapshot.codync.handshake.ok) {
    return skipped(id, title, "MCP 握手尚未通过，没有读取 worker_capabilities。");
  }
  if (!snapshot.codync.capabilities) {
    return skipped(id, title, "没有拿到 worker_capabilities。");
  }
  return null;
}

function diagnoseDirectory(
  snapshot: IntegrationProbeSnapshot,
  capabilitiesFailed: boolean,
  target: DiagnosticBotView | null,
): DiagnosticCheck {
  const blocked = blockedBeforeCapabilities(snapshot, "codync-directory", "工作目录");
  if (blocked && !snapshot.codync.capabilities) return blocked;
  if (capabilitiesFailed) {
    return fromFailure(
      "codync-directory",
      "工作目录",
      snapshot.codync.capabilities?.failure,
      nextForTransport(classifyProbeFailure(snapshot.codync.capabilities?.failure), "codync"),
    );
  }
  if (!target) {
    return check(
      "codync-directory",
      "工作目录",
      "permission",
      "权限不足",
      "授权 Bot 里没有目标 Bot，没有工作目录。",
      DIAGNOSTIC_NEXT.botPermission,
    );
  }
  if (!target.folder) {
    const fallback = snapshot.codync.capabilities?.folders.find((folder) => folder.trim()) ?? "";
    if (!fallback) {
      return check("codync-directory", "工作目录", "failed", "未返回", "目标 Bot 已授权，worker_capabilities 没有返回工作目录。", "");
    }
    return check(
      "codync-directory",
      "工作目录",
      "ready",
      "已返回",
      `目标 Bot 没有单独的目录，使用凭证允许的目录 ${fallback}。`,
      "",
    );
  }
  return check("codync-directory", "工作目录", "ready", "已返回", target.folder, "");
}

function diagnoseRead(
  snapshot: IntegrationProbeSnapshot,
  capabilities: CodyncCapabilitiesObservation | null,
  capabilitiesFailed: boolean,
  target: DiagnosticBotView | null,
): DiagnosticCheck {
  const blocked = blockedBeforeCapabilities(snapshot, "codync-read", "读取能力");
  if (blocked && !capabilities) return blocked;
  if (capabilitiesFailed) {
    return fromFailure(
      "codync-read",
      "读取能力",
      capabilities?.failure,
      nextForTransport(classifyProbeFailure(capabilities?.failure), "codync"),
    );
  }
  if (!target) {
    return check("codync-read", "读取能力", "permission", "权限不足", "授权 Bot 里没有目标 Bot，不能读取它的线程。", DIAGNOSTIC_NEXT.botPermission);
  }
  if (!target.canRead) {
    return check(
      "codync-read",
      "读取能力",
      "permission",
      "权限不足",
      `目标 Bot 的级别是 ${target.level}，不能读取线程。`,
      DIAGNOSTIC_NEXT.botPermission,
    );
  }
  return check("codync-read", "读取能力", "ready", "可以读取", `目标 Bot 的级别是 ${target.level}。`, "");
}

function diagnoseDispatch(
  snapshot: IntegrationProbeSnapshot,
  capabilities: CodyncCapabilitiesObservation | null,
  capabilitiesFailed: boolean,
  target: DiagnosticBotView | null,
): DiagnosticCheck {
  const blocked = blockedBeforeCapabilities(snapshot, "codync-dispatch", "派单能力");
  if (blocked && !capabilities) return blocked;
  if (capabilitiesFailed) {
    return fromFailure(
      "codync-dispatch",
      "派单能力",
      capabilities?.failure,
      nextForTransport(classifyProbeFailure(capabilities?.failure), "codync"),
    );
  }
  if (!target) {
    return check("codync-dispatch", "派单能力", "permission", "权限不足", "授权 Bot 里没有目标 Bot，不能向它派单。", DIAGNOSTIC_NEXT.botPermission);
  }
  if (!target.canDispatch) {
    return check(
      "codync-dispatch",
      "派单能力",
      "permission",
      "不可派单",
      `目标 Bot 的级别是 ${target.level}。读取可用，派单需要 ask、auto 或 allow。`,
      DIAGNOSTIC_NEXT.readOnly,
    );
  }
  return check("codync-dispatch", "派单能力", "ready", "可以派单", `目标 Bot 的级别是 ${target.level}。这次诊断没有派单。`, "");
}

function diagnoseTasks(
  observed: CodyncTaskObservation | null,
  handshakeKind: DiagnosticKind,
  capabilitiesFailed: boolean,
): DiagnosticCheck {
  if (handshakeKind !== "ready" || capabilitiesFailed || !observed) {
    return skipped("codync-tasks", "任务列表", "未调用 thread_list。要等 Codync 握手和 worker_capabilities 都通过后再查看线程。");
  }
  if (!observed.ok) {
    const kind = classifyProbeFailure(observed.failure);
    const next = kind === "credential" ? DIAGNOSTIC_NEXT.credential : kind === "permission" ? DIAGNOSTIC_NEXT.botPermission : DIAGNOSTIC_NEXT.codyncOffline;
    return check(
      "codync-tasks",
      "任务列表",
      kind,
      KIND_LABEL[kind],
      `${failureDetail(observed.failure, KIND_LABEL[kind])} 线程条数未知。`,
      next,
    );
  }
  const count = observed.count ?? 0;
  if (count === 0) {
    return check("codync-tasks", "任务列表", "empty", "空任务列表", "thread_list 成功，可见线程 0 条。", DIAGNOSTIC_NEXT.tasksEmpty);
  }
  return check("codync-tasks", "任务列表", "ready", `可见线程 ${count} 条`, `thread_list 成功，可见线程 ${count} 条。没有展示线程正文。`, "");
}

function pickOutcome(input: {
  graphitiHandshake: DiagnosticCheck;
  graphitiQuery: DiagnosticCheck;
  command: DiagnosticCheck;
  codyncHandshake: DiagnosticCheck;
  capabilities: CodyncCapabilitiesObservation | null;
  target: DiagnosticBotView | null;
  read: DiagnosticCheck;
  dispatch: DiagnosticCheck;
  tasks: DiagnosticCheck;
}): IntegrationOutcome {
  if (
    input.graphitiHandshake.kind === "credential" ||
    input.graphitiQuery.kind === "credential" ||
    input.codyncHandshake.kind === "credential" ||
    input.read.kind === "credential" ||
    input.tasks.kind === "credential"
  ) {
    return "credential";
  }
  if (input.command.kind === "offline" || input.codyncHandshake.kind === "offline" || input.read.kind === "offline") {
    return "codync-offline";
  }
  if (input.graphitiHandshake.kind === "offline") return "graphiti-offline";
  if (input.graphitiQuery.kind !== "ready") return "graphiti-query";
  if (!input.target || input.read.kind === "permission" || input.tasks.kind === "permission") return "bot-permission";
  if (input.dispatch.kind === "permission") return "read-only";
  return "ready";
}

function overallNextStep(outcome: IntegrationOutcome, command: DiagnosticCheck, tasks: DiagnosticCheck): string {
  if (outcome === "credential") return DIAGNOSTIC_NEXT.credential;
  if (outcome === "codync-offline") {
    return command.kind === "offline" ? DIAGNOSTIC_NEXT.commandMissing : DIAGNOSTIC_NEXT.codyncOffline;
  }
  if (outcome === "graphiti-offline") return DIAGNOSTIC_NEXT.graphitiOffline;
  if (outcome === "graphiti-query") return DIAGNOSTIC_NEXT.graphitiQuery;
  if (outcome === "bot-permission") return DIAGNOSTIC_NEXT.botPermission;
  if (outcome === "read-only") return DIAGNOSTIC_NEXT.readOnly;
  if (tasks.kind === "empty") return `${DIAGNOSTIC_NEXT.ready}${DIAGNOSTIC_NEXT.tasksEmpty}`;
  return DIAGNOSTIC_NEXT.ready;
}

function toneOf(outcome: IntegrationOutcome): DiagnosticTone {
  if (outcome === "ready") return "ok";
  if (outcome === "read-only" || outcome === "bot-permission" || outcome === "unwired") return "warn";
  return "danger";
}

function sourceNote(snapshot: IntegrationProbeSnapshot): string {
  if (snapshot.unwired) return "本机探测接口尚未接到 Codync 客户端。";
  if (snapshot.source === "sample") return "样例探测，没有连接本机 Graphiti 或 Codync。";
  return "本机探测。只调用了只读工具。";
}

function baseDiagnosis(
  snapshot: IntegrationProbeSnapshot,
  targetBotId: string,
  accepted: boolean,
  forbiddenTools: string[],
  outcome: IntegrationOutcome,
  nextStep: string,
): IntegrationDiagnosis {
  const blank = skipped("unused", "未使用", "未使用");
  return {
    checkedAt: snapshot.checkedAt,
    checkedAtLabel: formatDiagnosticTime(snapshot.checkedAt),
    targetBotId,
    groupId: redactDiagnosticText(snapshot.groupId),
    source: snapshot.source,
    scenario: snapshot.scenario,
    sourceNote: sourceNote(snapshot),
    accepted,
    outcome,
    outcomeLabel: OUTCOME_LABEL[outcome],
    tone: toneOf(outcome),
    nextStep: redactDiagnosticText(nextStep),
    readOnly: true,
    toolsCalled: snapshot.toolsCalled.map((tool) => redactDiagnosticText(tool)),
    forbiddenTools: forbiddenTools.map((tool) => redactDiagnosticText(tool)),
    graphiti: { handshake: blank, query: blank },
    codync: {
      command: blank,
      handshake: blank,
      bots: [],
      workingDirectory: blank,
      read: blank,
      dispatch: blank,
      tasks: blank,
    },
    summary: "",
  };
}

function line(title: string, item: DiagnosticCheck): string {
  const step = item.nextStep ? ` 下一步：${item.nextStep}` : "";
  return `- ${title}：${item.label}。${item.detail}${step}`;
}

function buildSummary(report: IntegrationDiagnosis): string {
  const bots = report.codync.bots.length
    ? report.codync.bots
        .map((bot) => {
          const mark = bot.target ? "，目标" : "";
          const read = bot.canRead ? "可读取" : "不可读取";
          const dispatch = bot.canDispatch ? "可派单" : "不可派单";
          return `${bot.name}（${bot.botId}，${bot.folder || "无目录"}，${bot.level}，${read}，${dispatch}${mark}）`;
        })
        .join("；")
    : "无";
  const tools = report.toolsCalled.length ? report.toolsCalled.join("、") : "无";
  const text = [
    "Graphiti 与 Codync 本机集成诊断",
    `检查时间：${report.checkedAtLabel}`,
    `来源：${report.sourceNote}`,
    `目标 Bot：${report.targetBotId}`,
    `分组：${report.groupId}`,
    `结论：${report.outcomeLabel}`,
    `下一步：${report.nextStep}`,
    "",
    "Graphiti",
    line("MCP 握手", report.graphiti.handshake),
    line("只读查询", report.graphiti.query),
    "",
    "Codync",
    line("stdio 命令", report.codync.command),
    line("MCP 握手", report.codync.handshake),
    `- 授权 Bot：${bots}`,
    line("工作目录", report.codync.workingDirectory),
    line("读取能力", report.codync.read),
    line("派单能力", report.codync.dispatch),
    line("任务列表", report.codync.tasks),
    "",
    `本次工具：${tools}`,
    "说明：诊断只调用只读工具，不会派单，也不会写入 Graphiti。",
  ].join("\n");
  return redactDiagnosticText(text);
}

function violationDiagnosis(snapshot: IntegrationProbeSnapshot, forbiddenTools: string[]): IntegrationDiagnosis {
  const targetBotId = redactDiagnosticText(snapshot.targetBotId);
  const detail = `探测调用了不允许的工具：${forbiddenTools.join("、")}。`;
  const blocked = check("probe", "探测", "violation", KIND_LABEL.violation, detail, DIAGNOSTIC_NEXT.violation);
  const draft = baseDiagnosis(snapshot, targetBotId, false, forbiddenTools, "probe-violation", DIAGNOSTIC_NEXT.violation);
  draft.graphiti = { handshake: blocked, query: blocked };
  draft.codync = {
    command: blocked,
    handshake: blocked,
    bots: [],
    workingDirectory: blocked,
    read: blocked,
    dispatch: blocked,
    tasks: blocked,
  };
  draft.summary = buildSummary(draft);
  return draft;
}

function unwiredDiagnosis(snapshot: IntegrationProbeSnapshot): IntegrationDiagnosis {
  const targetBotId = redactDiagnosticText(snapshot.targetBotId);
  const draft = baseDiagnosis(snapshot, targetBotId, true, [], "unwired", DIAGNOSTIC_NEXT.unwired);
  const pending = (id: string, title: string) => skipped(id, title, "本机 Codync 客户端尚未接到诊断。", "");
  draft.graphiti = {
    handshake: skipped("graphiti-handshake", "MCP 握手", "本机探测尚未接线，没有连接 Graphiti。", ""),
    query: skipped("graphiti-query", "只读查询", "本机探测尚未接线，没有查询 Graphiti。", ""),
  };
  draft.codync = {
    command: pending("codync-command", "stdio 命令"),
    handshake: pending("codync-handshake", "MCP 握手"),
    bots: [],
    workingDirectory: pending("codync-directory", "工作目录"),
    read: pending("codync-read", "读取能力"),
    dispatch: pending("codync-dispatch", "派单能力"),
    tasks: pending("codync-tasks", "任务列表"),
  };
  draft.summary = buildSummary(draft);
  return draft;
}

export function diagnoseIntegration(snapshot: IntegrationProbeSnapshot): IntegrationDiagnosis {
  if (snapshot.unwired) return unwiredDiagnosis(snapshot);
  const forbidden = [
    ...forbiddenDiagnosticTools(snapshot.toolsCalled),
    ...(!snapshot.graphiti.query.attempted || READ_ONLY.has(snapshot.graphiti.query.tool) ? [] : [snapshot.graphiti.query.tool]),
  ];
  const unique = forbidden.filter((tool, index) => forbidden.indexOf(tool) === index);
  if (unique.length > 0) return violationDiagnosis(snapshot, unique);
  return diagnoseAccepted(snapshot);
}
