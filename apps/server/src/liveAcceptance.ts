import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  DEFAULT_SETTINGS,
  INTEGRATION_SAMPLE_HOME,
  RECEIPT_STATUS_LABEL,
  SampleMemory,
  SettingsError,
  assertLoopbackUrl,
  codyncSourceDescription,
  diagnoseIntegration,
  findCodyncImport,
  formatDiagnosticTime,
  normalizeGroupId,
  normalizeMcpUrl,
  redactDiagnosticText,
  type DiagnosticCheck,
  type IntegrationDiagnosis,
  type IntegrationProbe,
  type ReceiptStatus,
} from "@graphiti-ui/domain";
import { CodyncCaller } from "./codyncClient.js";
import { CodyncStore } from "./codyncStore.js";
import {
  collectFromPorts,
  createConfiguredIntegrationProbe,
  type CodyncReadPort,
  type CommandLookup,
  type DiagnosticCodyncReads,
  type DiagnosticGraphitiReads,
  type GraphitiReadPort,
} from "./integrationProbe.js";
import { LogBuffer } from "./logBuffer.js";
import { fetchTransport, McpClient } from "./mcpClient.js";
import { mountReceiptRoutes, submitMemory, type MemoryReceiptDeps } from "./memoryReceipt.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

/**
 * 可重跑的本机验收。
 * 默认只读，复用集成诊断的探针。写入必须同时给出测试 Bot 和独立分组，
 * 合成结论走现有的 submitMemory，重复提交走现有的导入记录。
 * 报告只保留步骤结论，不保留凭证、任务正文或家目录。
 */

export const ACCEPTANCE_FIXTURES = ["unconfigured", "read-only", "permission", "timeout", "duplicate", "redaction"] as const;
export type AcceptanceFixture = (typeof ACCEPTANCE_FIXTURES)[number];

export const ACCEPTANCE_NOW = "2026-12-01T02:00:00.000Z";
export const ACCEPTANCE_TEST_BOT = "accept-bot";
export const ACCEPTANCE_TEST_GROUP = "accept-codync";
export const ACCEPTANCE_SYNTHETIC_NAME = "Codync 联调验收";
export const ACCEPTANCE_SYNTHETIC_BODY = "合成结论：Codync 联调验收只用来确认回执。";
export const ACCEPTANCE_SYNTHETIC_TASK = "accept-synthetic";
export const ACCEPTANCE_REDACTION_SECRET = "cdy_mcp_acceptSecretValueDoNotKeep";
export const ACCEPTANCE_REDACTION_TASK = "任务正文样例不应出现在验收输出";

const DUPLICATE_MESSAGE = "这条结论已经导入过这一分组，返回已有回执。";
export const ACCEPTANCE_STATE_DIR = "apps/server/data/codync-acceptance";
const FIXTURE_CHOICES = "unconfigured、read-only、permission、timeout、duplicate 或 redaction";
const OMIT = [ACCEPTANCE_SYNTHETIC_BODY, ACCEPTANCE_REDACTION_TASK, ACCEPTANCE_REDACTION_SECRET];

export class AcceptanceUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AcceptanceUsageError";
  }
}

export interface AcceptanceStep {
  id: string;
  title: string;
  status: "pass" | "fail" | "skip";
  label: string;
  detail: string;
}

export interface AcceptanceWrite {
  attempted: boolean;
  duplicate: boolean;
  resubmitted: boolean;
  submissionId: string | null;
  receiptFound: boolean;
  receiptStatus: ReceiptStatus | null;
  writerCalls: number;
  memoryTools: string[];
}

export interface AcceptanceReport {
  checkedAt: string;
  mode: "read" | "write";
  source: "fixture" | "live";
  fixture: AcceptanceFixture | null;
  targetBotId: string;
  groupId: string;
  outcome: string;
  outcomeLabel: string;
  ok: boolean;
  steps: AcceptanceStep[];
  toolsCalled: string[];
  write: AcceptanceWrite | null;
  /** 只在实机写入时出现，是仓库内的相对目录，不是本机绝对路径。 */
  stateDir: string | null;
  summary: string;
}

export interface LiveClients {
  env: NodeJS.ProcessEnv;
  graphiti: DiagnosticGraphitiReads;
  codync: DiagnosticCodyncReads;
  lookupCommand?: (command: string) => CommandLookup;
  memory: MemoryReceiptDeps;
  imports: CodyncStore;
  /** 测试用来替换探针。未设置时用现有的只读探针。 */
  probe?: IntegrationProbe;
}

export interface AcceptanceRunInput {
  source: "fixture" | "live";
  fixture?: AcceptanceFixture;
  mode?: "read" | "write";
  targetBotId?: string;
  groupId?: string;
  now?: string;
  clients?: LiveClients;
  /** 实机写入把回执放进仓库内的相对目录。夹具不落盘。 */
  stateDir?: string | null;
}

interface ParsedArgs {
  help: boolean;
  json: boolean;
  write: boolean;
  fixture: string;
  bot: string;
  group: string;
}

const FIXTURE_SET = new Set<string>(ACCEPTANCE_FIXTURES);

export function parseAcceptanceArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { help: false, json: false, write: false, fixture: "", bot: "", group: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--write") parsed.write = true;
    else if (arg === "--fixture") parsed.fixture = takeValue(argv, (index += 1));
    else if (arg === "--bot") parsed.bot = takeValue(argv, (index += 1));
    else if (arg === "--group") parsed.group = takeValue(argv, (index += 1));
    else throw new AcceptanceUsageError("不能识别的参数。验收只接受 --fixture、--write、--bot、--group、--json 和 --help。");
  }
  return parsed;
}

export function acceptanceHelp(): string {
  return [
    "用法",
    "  npm run accept:codync -- [--json]",
    "  npm run accept:codync -- --fixture <unconfigured|read-only|permission|timeout|duplicate|redaction> [--json]",
    "  npm run accept:codync -- --write --bot <测试 Bot> --group <独立测试分组> [--json]",
    "",
    "默认只读：检查 Graphiti 与 Codync 的配置、握手和目标 Bot 能力。不写入，不派单。",
    "--fixture 使用内置夹具，不连接本机服务。",
    "--write 把一条合成结论送进现有的记忆回写，再提交一次，确认回执还在且没有重新写入。",
    "写入分组不能是 main。令牌只留在环境变量里。",
  ].join("\n");
}

export async function runAcceptance(input: AcceptanceRunInput): Promise<AcceptanceReport> {
  const now = input.now ?? new Date().toISOString();
  if (input.source === "fixture") {
    if (!input.fixture || !isFixture(input.fixture)) {
      throw new AcceptanceUsageError(`夹具只能是 ${FIXTURE_CHOICES}。`);
    }
    return runFixture(input.fixture, now);
  }
  if (!input.clients) throw new AcceptanceUsageError("实机验收没有可用的客户端，不会连接服务。");
  const mode = input.mode === "write" ? "write" : "read";
  const bot = mode === "write" ? requiredBot(input.targetBotId ?? "") : optionalBot(input.targetBotId ?? "");
  const group = mode === "write" ? requiredGroup(input.groupId ?? "") : optionalGroup(input.groupId ?? "");
  return runLive({ ...input, clients: input.clients, mode, bot, group, now });
}

export function renderAcceptanceReport(report: AcceptanceReport): string {
  const lines = [
    "Codync 实机验收",
    `时间：${formatDiagnosticTime(report.checkedAt)}`,
    `模式：${report.mode === "write" ? "写入" : "只读"}`,
    `来源：${report.fixture ? `夹具 ${report.fixture}` : "本机"}`,
    `目标 Bot：${report.targetBotId || "未指定"}`,
    `分组：${report.groupId || "未指定"}`,
    `结果：${report.outcomeLabel}`,
    "",
  ];
  report.steps.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.title}`, `   ${item.label}`, `   ${item.detail}`, "");
  });
  if (report.stateDir) lines.push(`回执目录：${report.stateDir}`, "");
  lines.push(report.summary);
  return lines.join("\n");
}

export async function runCli(
  argv: string[],
  hooks: {
    env?: NodeJS.ProcessEnv;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
  } = {},
): Promise<number> {
  const stdout = hooks.stdout ?? ((line) => console.log(line));
  const stderr = hooks.stderr ?? ((line) => console.error(line));
  try {
    const args = parseAcceptanceArgs(argv);
    if (args.help) {
      stdout(acceptanceHelp());
      return 0;
    }
    if (args.fixture && args.write) {
      throw new AcceptanceUsageError("夹具不会连接外部服务。实机写入不要同时使用 --fixture。");
    }
    const now = new Date().toISOString();
    if (!args.fixture && args.write) {
      requiredBot(args.bot);
      requiredGroup(args.group);
    }
    if (!args.fixture && !args.write) {
      optionalBot(args.bot);
      optionalGroup(args.group);
    }
    const report = args.fixture
      ? await runAcceptance({ source: "fixture", fixture: fixtureOf(args.fixture), now })
      : await runAcceptance({
          source: "live",
          mode: args.write ? "write" : "read",
          targetBotId: args.bot,
          groupId: args.group,
          now,
          clients: await createLiveClients(hooks.env ?? process.env, { persist: args.write }),
          stateDir: args.write ? ACCEPTANCE_STATE_DIR : null,
        });
    stdout(args.json ? `${JSON.stringify(report, null, 2)}\n` : renderAcceptanceReport(report));
    return report.ok ? 0 : 1;
  } catch (error) {
    stderr(safeError(error));
    return error instanceof AcceptanceUsageError ? 2 : 1;
  }
}

export async function createLiveClients(
  env: NodeJS.ProcessEnv,
  options: { persist: boolean },
): Promise<LiveClients> {
  const url = liveGraphitiUrl(env);
  const mcp = new McpClient(fetchTransport(fetch), () => url);
  const settings = new SettingsStore(null);
  await settings.save({ ...DEFAULT_SETTINGS, mcpUrl: url, logFilePath: "", startCommand: [], mode: "live" });
  const dir = options.persist ? acceptanceStateDirectory() : null;
  if (dir) await mkdir(dir, { recursive: true });
  const receipts = new ReceiptStore(dir ? path.join(dir, "receipts.json") : null);
  const imports = new CodyncStore(dir ? path.join(dir, "codync-imports.json") : null);
  await receipts.load();
  await imports.load();
  return {
    env,
    graphiti: mcp,
    codync: new CodyncCaller({ env }),
    memory: { settings, logs: new LogBuffer(), mcp, sample: new SampleMemory(), now: () => new Date(), receipts },
    imports,
  };
}

async function runFixture(fixture: AcceptanceFixture, now: string): Promise<AcceptanceReport> {
  if (fixture === "unconfigured") return finish(unconfiguredReport(now), true);
  if (fixture === "redaction") return finish(await redactionReport(now), true);
  if (fixture === "permission") {
    const diagnosis = await diagnosePorts(permissionPorts(), ACCEPTANCE_TEST_BOT, ACCEPTANCE_TEST_GROUP, now);
    const report = readReport(diagnosis, now, "fixture", fixture, true);
    const bot = report.steps.find((item) => item.id === "bot-capability");
    const write = report.steps.find((item) => item.id === "write");
    return finish(
      report,
      diagnosis.outcome === "bot-permission" &&
        bot?.status === "fail" &&
        write?.status === "skip" &&
        !diagnosis.toolsCalled.includes("add_memory") &&
        !diagnosis.toolsCalled.includes("thread_launch"),
    );
  }
  const level = fixture === "read-only" ? "read" : "allow";
  const tasks = fixture === "read-only" ? 0 : 1;
  const diagnosis = await diagnosePorts(fixturePorts(level, tasks), ACCEPTANCE_TEST_BOT, ACCEPTANCE_TEST_GROUP, now);
  if (fixture === "read-only") {
    return finish(
      readReport(diagnosis, now, "fixture", fixture, true),
      diagnosis.outcome === "read-only" && !diagnosis.toolsCalled.includes("add_memory") && !diagnosis.toolsCalled.includes("thread_launch"),
    );
  }
  const timeout = fixture === "timeout";
  const harness = await memoryHarness({ timeout, now });
  const written = await writeSynthetic(harness.deps, harness.imports, ACCEPTANCE_TEST_BOT, ACCEPTANCE_TEST_GROUP);
  return finish(
    writeReport({
      diagnosis,
      now,
      source: "fixture",
      fixture,
      bot: ACCEPTANCE_TEST_BOT,
      group: ACCEPTANCE_TEST_GROUP,
      written,
      stateDir: null,
    }),
    timeout
      ? written.receiptFound && written.receiptStatus === "unconfirmed" && written.duplicate && !written.resubmitted && written.writerCalls === 1
      : written.receiptFound && written.receiptStatus === "matched" && written.duplicate && !written.resubmitted && written.writerCalls === 1,
  );
}

async function runLive(input: {
  clients: LiveClients;
  mode: "read" | "write";
  bot: string;
  group: string;
  now: string;
  stateDir?: string | null;
}): Promise<AcceptanceReport> {
  const config = inspectGraphiti(input.clients.env);
  if (config.state !== "ready") {
    return finish(rejectedGraphiti(input.now, config.detail, input.mode, input.bot, input.group), false);
  }
  const probe =
    input.clients.probe ??
    createConfiguredIntegrationProbe({
      graphiti: input.clients.graphiti,
      codync: input.clients.codync,
      env: input.clients.env,
      lookupCommand: input.clients.lookupCommand,
    });
  const snapshot = await probe.collect({
    targetBotId: input.bot || "accept-unspecified",
    groupId: input.group || "main",
    now: input.now,
  });
  const diagnosis = diagnoseIntegration(snapshot);
  if (input.mode === "read") {
    const softened = softenUnspecified(diagnosis, Boolean(input.bot));
    return finish(readReport(softened, input.now, "live", null, Boolean(input.bot)), liveReadOk(softened));
  }
  if (diagnosis.outcome === "probe-violation") {
    return finish(violationReport(diagnosis, input.now, input.bot, input.group, input.stateDir ?? null), false);
  }
  if (!botCanWrite(diagnosis, input.bot)) {
    return finish(
      refusedReport(diagnosis, input.now, input.bot, input.group, input.stateDir ?? null),
      false,
    );
  }
  const written = await writeSynthetic(input.clients.memory, input.clients.imports, input.bot, input.group);
  const succeeded =
    written.receiptFound &&
    written.duplicate &&
    !written.resubmitted &&
    written.writerCalls <= 1 &&
    (written.receiptStatus === "queued" || written.receiptStatus === "matched");
  return finish(
    writeReport({
      diagnosis,
      now: input.now,
      source: "live",
      fixture: null,
      bot: input.bot,
      group: input.group,
      written,
      stateDir: input.stateDir ?? null,
    }),
    succeeded,
  );
}

function readReport(
  diagnosis: IntegrationDiagnosis,
  now: string,
  source: "fixture" | "live",
  fixture: AcceptanceFixture | null,
  explicitBot: boolean,
): AcceptanceReport {
  return baseReport({
    now,
    mode: "read",
    source,
    fixture,
    bot: explicitBot ? diagnosis.targetBotId : "",
    group: diagnosis.groupId,
    outcome: diagnosis.outcome,
    toolsCalled: diagnosis.toolsCalled,
    steps: readSteps(diagnosis, explicitBot),
    write: null,
    stateDir: null,
    summary: readSummary(diagnosis.outcome),
  });
}

function writeReport(input: {
  diagnosis: IntegrationDiagnosis;
  now: string;
  source: "fixture" | "live";
  fixture: AcceptanceFixture | null;
  bot: string;
  group: string;
  written: AcceptanceWrite;
  stateDir: string | null;
}): AcceptanceReport {
  const outcome = input.written.receiptStatus === "unconfirmed" ? "timeout" : input.written.duplicate ? "duplicate" : "failed";
  return baseReport({
    now: input.now,
    mode: "write",
    source: input.source,
    fixture: input.fixture,
    bot: input.bot,
    group: input.group,
    outcome,
    toolsCalled: input.diagnosis.toolsCalled,
    steps: [...diagnosticSteps(input.diagnosis, true), writeStep(input.written)],
    write: input.written,
    stateDir: input.stateDir,
    summary: writeSummary(input.written),
  });
}

function unconfiguredReport(now: string): AcceptanceReport {
  return baseReport({
    now,
    mode: "read",
    source: "fixture",
    fixture: "unconfigured",
    bot: "",
    group: "",
    outcome: "unconfigured",
    toolsCalled: [],
    steps: [
      step("graphiti-config", "Graphiti 配置", "fail", "未配置", "没有提供回环上的 Graphiti 地址，没有发起握手。"),
      step("graphiti-handshake", "Graphiti 握手", "skip", "未检查", "配置未完成，没有发起握手。"),
      step("graphiti-query", "Graphiti 只读查询", "skip", "未检查", "配置未完成，没有调用 search_memory_facts。"),
      step("codync-config", "Codync 配置", "fail", "未配置", "没有可用的本机命令，也没有回环地址。不会安装或启动 codync-host。"),
      step("codync-handshake", "Codync 握手", "skip", "未检查", "配置未完成，没有发起握手。"),
      step("bot-capability", "目标 Bot 能力", "skip", "未检查", "配置未完成，没有调用 worker_capabilities。"),
      step("tasks", "已完成任务", "skip", "未检查", "配置未完成，没有调用 thread_list。"),
      skippedWrite("未配置，没有写入。"),
    ],
    write: null,
    stateDir: null,
    summary: "未配置。没有发起握手，也没有写入。",
  });
}

function rejectedGraphiti(now: string, detail: string, mode: "read" | "write", bot: string, group: string): AcceptanceReport {
  return baseReport({
    now,
    mode,
    source: "live",
    fixture: null,
    bot,
    group,
    outcome: "unconfigured",
    toolsCalled: [],
    steps: [
      step("graphiti-config", "Graphiti 配置", "fail", "未配置", detail),
      step("graphiti-handshake", "Graphiti 握手", "skip", "未检查", "地址不可用，没有发起握手。"),
      step("graphiti-query", "Graphiti 只读查询", "skip", "未检查", "地址不可用，没有查询。"),
      step("codync-config", "Codync 配置", "skip", "未检查", "Graphiti 地址不可用，这次没有继续连接 Codync。"),
      step("codync-handshake", "Codync 握手", "skip", "未检查", "没有发起握手。"),
      step("bot-capability", "目标 Bot 能力", "skip", "未检查", "没有调用 worker_capabilities。"),
      step("tasks", "已完成任务", "skip", "未检查", "没有调用 thread_list。"),
      skippedWrite("地址不可用，没有写入。"),
    ],
    write: null,
    stateDir: null,
    summary: "未配置。没有连接服务，也没有写入。",
  });
}

async function redactionReport(now: string): Promise<AcceptanceReport> {
  const diagnosis = diagnoseIntegration({
    checkedAt: now,
    targetBotId: ACCEPTANCE_TEST_BOT,
    groupId: ACCEPTANCE_TEST_GROUP,
    source: "sample",
    scenario: "redaction",
    toolsCalled: ["initialize"],
    graphiti: {
      handshake: {
        attempted: true,
        ok: false,
        protocolVersion: null,
        serverName: null,
        serverVersion: null,
        failure: {
          message: `握手失败 CODYNC_MCP_TOKEN=${ACCEPTANCE_REDACTION_SECRET} Bearer ${ACCEPTANCE_REDACTION_SECRET} /Users/ada/Developer/app ${ACCEPTANCE_REDACTION_TASK}`,
        },
      },
      query: { tool: "search_memory_facts", attempted: false, ok: false, count: null },
    },
    codync: {
      command: {
        command: "codync-host",
        args: ["mcp"],
        available: true,
        resolvedPath: "/home/ada/bin/codync-host",
        detail: ACCEPTANCE_REDACTION_TASK,
      },
      handshake: {
        attempted: true,
        ok: false,
        protocolVersion: null,
        serverName: null,
        serverVersion: null,
        failure: { message: `目录 /home/ada/codync 凭证 ${ACCEPTANCE_REDACTION_SECRET}` },
      },
      capabilities: null,
      tasks: null,
    },
  });
  const report = readReport(diagnosis, now, "fixture", "redaction", true);
  report.summary = "脱敏夹具。报告里不应留下凭证、任务正文或家目录。";
  return report;
}

function violationReport(
  diagnosis: IntegrationDiagnosis,
  now: string,
  bot: string,
  group: string,
  stateDir: string | null,
): AcceptanceReport {
  return baseReport({
    now,
    mode: "write",
    source: "live",
    fixture: null,
    bot,
    group,
    outcome: "probe-violation",
    toolsCalled: diagnosis.toolsCalled,
    steps: [
      step("graphiti-config", "Graphiti 配置", "fail", "探测越界", diagnosis.graphiti.handshake.detail),
      step("graphiti-handshake", "Graphiti 握手", "skip", "未检查", "探测越界，后面的步骤作废。"),
      step("graphiti-query", "Graphiti 只读查询", "skip", "未检查", "探测越界，没有继续。"),
      step("codync-config", "Codync 配置", "skip", "未检查", "探测越界，没有继续。"),
      step("codync-handshake", "Codync 握手", "skip", "未检查", "探测越界，没有继续。"),
      step("bot-capability", "目标 Bot 能力", "skip", "未检查", "探测越界，没有读取能力。"),
      step("tasks", "已完成任务", "skip", "未检查", "探测越界，没有列出任务。"),
      skippedWrite("探测越界，没有写入。"),
    ],
    write: null,
    stateDir,
    summary: "探测调用了只读名单之外的工具。没有写入。",
  });
}

function refusedReport(
  diagnosis: IntegrationDiagnosis,
  now: string,
  bot: string,
  group: string,
  stateDir: string | null,
): AcceptanceReport {
  return baseReport({
    now,
    mode: "write",
    source: "live",
    fixture: null,
    bot,
    group,
    outcome: "refused",
    toolsCalled: diagnosis.toolsCalled,
    steps: [...diagnosticSteps(diagnosis, true), skippedWrite("目标 Bot 尚未通过授权或握手。没有写入。")],
    write: emptyWrite(),
    stateDir,
    summary: "没有写入。先让只读检查通过，并确认目标 Bot 在授权列表里。",
  });
}

function readSteps(diagnosis: IntegrationDiagnosis, explicitBot: boolean): AcceptanceStep[] {
  const steps = [...diagnosticSteps(diagnosis, explicitBot), skippedWrite("只读模式不会写入，也不会派单。")];
  if (!explicitBot) {
    const tasks = steps.find((item) => item.id === "tasks");
    if (tasks && tasks.status === "pass") {
      tasks.status = "skip";
      tasks.label = "未指定目标";
      tasks.detail = "没有指定目标 Bot，不把线程条数说成空任务列表。";
    }
  }
  return steps;
}

function diagnosticSteps(diagnosis: IntegrationDiagnosis, explicitBot: boolean): AcceptanceStep[] {
  const command = diagnosis.codync.command;
  const configured = command.kind === "ready";
  return [
    step(
      "graphiti-config",
      "Graphiti 配置",
      diagnosis.graphiti.handshake.kind === "skipped" ? "fail" : "pass",
      diagnosis.graphiti.handshake.kind === "skipped" ? "未配置" : "已配置",
      diagnosis.graphiti.handshake.kind === "skipped"
        ? "没有发起 Graphiti 握手。"
        : "使用回环地址。输出不包含完整地址。",
    ),
    mapCheck("graphiti-handshake", "Graphiti 握手", diagnosis.graphiti.handshake),
    mapCheck("graphiti-query", "Graphiti 只读查询", diagnosis.graphiti.query),
    step(
      "codync-config",
      "Codync 配置",
      configured ? "pass" : "fail",
      configured ? "已配置" : "未配置",
      configured ? command.detail : "Codync 命令或地址不可用。没有安装或启动它。",
    ),
    mapCheck("codync-handshake", "Codync 握手", diagnosis.codync.handshake),
    botStep(diagnosis, explicitBot),
    mapCheck("tasks", "已完成任务", diagnosis.codync.tasks),
  ];
}

function botStep(diagnosis: IntegrationDiagnosis, explicitBot: boolean): AcceptanceStep {
  if (diagnosis.codync.handshake.kind !== "ready") {
    return step("bot-capability", "目标 Bot 能力", "skip", "未检查", "握手尚未通过，没有调用 worker_capabilities。");
  }
  if (!explicitBot) {
    return step(
      "bot-capability",
      "目标 Bot 能力",
      "pass",
      "未指定目标",
      `授权 Bot ${diagnosis.codync.bots.length} 个。未指定目标 Bot，不展示名称和目录。`,
    );
  }
  const target = diagnosis.codync.bots.find((bot) => bot.target);
  if (!target) {
    return step("bot-capability", "目标 Bot 能力", "fail", "权限不足", "已经连上，但授权列表里没有这个目标 Bot。没有展示其他 Bot 的目录。");
  }
  const folder = target.folder ? `工作目录 ${target.folder}。` : "没有单独的工作目录。";
  return step(
    "bot-capability",
    "目标 Bot 能力",
    target.canRead ? "pass" : "fail",
    target.canDispatch ? "可派单" : target.canRead ? "只读" : "不可用",
    `级别 ${target.level}。${target.canRead ? "可以读取" : "不能读取"}，${target.canDispatch ? "可以派单" : "不能派单"}。${folder}这次检查没有派单。`,
  );
}

function writeStep(written: AcceptanceWrite): AcceptanceStep {
  const status = written.receiptFound && written.duplicate && !written.resubmitted ? "pass" : "fail";
  const receipt = written.receiptStatus ? RECEIPT_STATUS_LABEL[written.receiptStatus] : "没有回执";
  const detail = written.duplicate
    ? `${DUPLICATE_MESSAGE}提交标识 ${written.submissionId ?? ""}。回执${written.receiptFound ? "已找到" : "没有找到"}，状态 ${receipt}。这次新写入 ${written.writerCalls} 次，没有重新写入。`
    : `回执${written.receiptFound ? "已找到" : "没有找到"}，状态 ${receipt}。没有把结论正文放进报告。`;
  return step("write", "合成结论", status, written.duplicate ? "重复提交返回已有回执" : "未完成", detail);
}

function skippedWrite(detail: string): AcceptanceStep {
  return step("write", "合成结论", "skip", "未执行", detail);
}

function readSummary(outcome: string): string {
  if (outcome === "read-only") return "目标 Bot 可以读取，不能派单。没有写入。";
  if (outcome === "ready") return "只读检查通过。没有写入。";
  return `${labelOf(outcome)}。只读检查结束，没有写入。`;
}

function writeSummary(written: AcceptanceWrite): string {
  if (written.receiptFound && written.duplicate && !written.resubmitted) {
    const receipt = written.receiptStatus ? RECEIPT_STATUS_LABEL[written.receiptStatus] : "没有状态";
    return `已找到回执 ${written.submissionId ?? ""}，状态 ${receipt}。重复提交返回同一条回执，没有重新写入。`;
  }
  return "写入没有完成。没有自动重新提交。";
}

async function writeSynthetic(
  deps: MemoryReceiptDeps,
  imports: CodyncStore,
  botId: string,
  groupId: string,
): Promise<AcceptanceWrite> {
  const memoryTools: string[] = [];
  const watched: MemoryReceiptDeps = { ...deps, mcp: watchMcp(deps.mcp, memoryTools) };
  let writerCalls = 0;
  try {
    const first = await submitOnce(watched, imports, botId, groupId, () => {
      writerCalls += 1;
    });
    await findReceipt(watched, first.submissionId);
    const second = await submitOnce(watched, imports, botId, groupId, () => {
      writerCalls += 1;
    });
    const found = await findReceipt(watched, second.submissionId);
    return {
      attempted: true,
      duplicate: second.duplicate,
      resubmitted: found.resubmitted || second.resubmitted,
      submissionId: second.submissionId,
      receiptFound: found.found,
      receiptStatus: found.status,
      writerCalls,
      memoryTools,
    };
  } catch {
    return {
      attempted: true,
      duplicate: false,
      resubmitted: false,
      submissionId: null,
      receiptFound: false,
      receiptStatus: null,
      writerCalls,
      memoryTools,
    };
  }
}

async function submitOnce(
  deps: MemoryReceiptDeps,
  imports: CodyncStore,
  botId: string,
  groupId: string,
  onWrite: () => void,
): Promise<{ duplicate: boolean; resubmitted: boolean; submissionId: string }> {
  const existing = findCodyncImport(imports.list(), botId, ACCEPTANCE_SYNTHETIC_TASK, groupId);
  if (existing) return { duplicate: true, resubmitted: false, submissionId: existing.submissionId };
  onWrite();
  const result = await submitMemory(deps, {
    name: ACCEPTANCE_SYNTHETIC_NAME,
    body: ACCEPTANCE_SYNTHETIC_BODY,
    groupId,
    source: "text",
    sourceDescription: codyncSourceDescription("验收 Bot"),
  });
  const receipt = submissionFrom(result.payload);
  if (!receipt) throw new AcceptanceUsageError("写入回执缺失");
  await imports.save({
    botId,
    taskId: ACCEPTANCE_SYNTHETIC_TASK,
    botName: "验收 Bot",
    completedAt: "",
    groupId: receipt.groupId || groupId,
    submissionId: receipt.submissionId,
    title: ACCEPTANCE_SYNTHETIC_NAME,
  });
  return { duplicate: false, resubmitted: false, submissionId: receipt.submissionId };
}

async function findReceipt(
  deps: MemoryReceiptDeps,
  submissionId: string,
): Promise<{ found: boolean; status: ReceiptStatus | null; resubmitted: boolean }> {
  const app = new Hono();
  mountReceiptRoutes(app, deps);
  const response = await app.request(`/api/receipts/${submissionId}/check`, { method: "POST" });
  if (response.status === 404) return { found: false, status: null, resubmitted: false };
  const body = (await response.json()) as { resubmitted?: unknown; receipt?: { status?: unknown; submissionId?: unknown } };
  const status = body.receipt?.status;
  const id = body.receipt?.submissionId;
  const known = status === "queued" || status === "matched" || status === "unconfirmed" ? status : null;
  return {
    found: response.status === 200 && id === submissionId && known !== null,
    status: known,
    resubmitted: body.resubmitted === true,
  };
}

async function memoryHarness(input: { timeout: boolean; now: string }): Promise<{ deps: MemoryReceiptDeps; imports: CodyncStore }> {
  const settings = new SettingsStore(null);
  await settings.save({
    ...DEFAULT_SETTINGS,
    mcpUrl: "http://127.0.0.1:9/mcp",
    groupId: ACCEPTANCE_TEST_GROUP,
    logFilePath: "",
    startCommand: [],
    mode: "live",
  });
  const receipts = new ReceiptStore(null, () => new Date(input.now));
  const imports = new CodyncStore(null);
  const deps: MemoryReceiptDeps = {
    settings,
    logs: new LogBuffer(() => new Date(input.now)),
    mcp: fakeMcp(receipts, input.timeout),
    sample: new SampleMemory(),
    now: () => new Date(input.now),
    receipts,
  };
  return { deps, imports };
}

function fakeMcp(receipts: ReceiptStore, timeout: boolean): McpClient {
  return {
    info: () => ({ name: "graphiti", version: "0" }),
    listTools: () => Promise.resolve(["search_memory_facts", "add_memory", "get_episodes"]),
    callTool: (name: string) => {
      if (name === "add_memory") {
        if (timeout) {
          const error = new Error("The operation was aborted due to timeout");
          error.name = "TimeoutError";
          throw error;
        }
        return Promise.resolve({ message: "queued" });
      }
      if (name === "get_episodes") {
        if (timeout) return Promise.resolve({ episodes: [] });
        const receipt = receipts.book.list()[0];
        if (!receipt) return Promise.resolve({ episodes: [] });
        return Promise.resolve({
          episodes: [
            {
              uuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
              name: "验收片段",
              content: "",
              created_at: ACCEPTANCE_NOW,
              source: "text",
              source_description: `submission:${receipt.submissionId}`,
              group_id: receipt.groupId,
            },
          ],
        });
      }
      return Promise.resolve({});
    },
  } as unknown as McpClient;
}

function permissionPorts(): { graphiti: GraphitiReadPort; codync: CodyncReadPort } {
  const ports = fixturePorts("read", 0);
  return {
    graphiti: ports.graphiti,
    codync: {
      inspectCommand: () => ports.codync.inspectCommand(),
      handshake: () => ports.codync.handshake(),
      async workerCapabilities() {
        return {
          ok: true,
          accessLevel: "read",
          folders: [INTEGRATION_SAMPLE_HOME],
          bots: [{ botId: "other-bot", name: "其他 Bot", folder: INTEGRATION_SAMPLE_HOME, level: "read" }],
        };
      },
      async listTasks() {
        return { ok: false, count: null, failure: { code: "permission", message: "权限不足" } };
      },
    },
  };
}

function fixturePorts(level: "read" | "allow", tasks: number): { graphiti: GraphitiReadPort; codync: CodyncReadPort } {
  return {
    graphiti: {
      async handshake() {
        return {
          attempted: true,
          ok: true,
          protocolVersion: "2025-03-26",
          serverName: "graphiti",
          serverVersion: "0",
        };
      },
      async searchFacts() {
        return { ok: true, count: 1 };
      },
    },
    codync: {
      async inspectCommand() {
        return {
          command: "codync-host",
          args: ["mcp"],
          available: true,
          resolvedPath: null,
          detail: "夹具里的命令，没有启动进程。",
        };
      },
      async handshake() {
        return { ok: true, protocolVersion: "2025-03-26", serverName: "codync", serverVersion: "fixture" };
      },
      async workerCapabilities() {
        return {
          ok: true,
          accessLevel: level,
          folders: [INTEGRATION_SAMPLE_HOME],
          bots: [
            {
              botId: ACCEPTANCE_TEST_BOT,
              name: "验收 Bot",
              folder: INTEGRATION_SAMPLE_HOME,
              level,
            },
          ],
        };
      },
      async listTasks() {
        return { ok: true, count: tasks };
      },
    },
  };
}

async function diagnosePorts(
  ports: { graphiti: GraphitiReadPort; codync: CodyncReadPort },
  bot: string,
  group: string,
  now: string,
): Promise<IntegrationDiagnosis> {
  return diagnoseIntegration(await collectFromPorts(ports, { targetBotId: bot, groupId: group, now }));
}

function softenUnspecified(diagnosis: IntegrationDiagnosis, explicitBot: boolean): IntegrationDiagnosis {
  if (explicitBot || diagnosis.outcome !== "bot-permission") return diagnosis;
  if (diagnosis.graphiti.handshake.kind !== "ready" || diagnosis.codync.handshake.kind !== "ready") return diagnosis;
  return { ...diagnosis, outcome: "ready", outcomeLabel: labelOf("ready") };
}

function botCanWrite(diagnosis: IntegrationDiagnosis, botId: string): boolean {
  if (diagnosis.outcome === "probe-violation") return false;
  if (diagnosis.graphiti.handshake.kind !== "ready" || diagnosis.codync.handshake.kind !== "ready") return false;
  const target = diagnosis.codync.bots.find((bot) => bot.target);
  return Boolean(target && target.botId === botId && target.canRead);
}

function finish(report: AcceptanceReport, expectedOk: boolean): AcceptanceReport {
  const scrubbed = scrubReport(report);
  const residue = hasSensitiveResidue(JSON.stringify(scrubbed));
  const redaction = step(
    "redaction",
    "脱敏",
    residue ? "fail" : "pass",
    residue ? "未通过" : "已脱敏",
    residue ? "输出里还有不应出现的内容，已停止。" : "凭证、任务正文和家目录没有进入这份报告。",
  );
  return { ...scrubbed, steps: [...scrubbed.steps, redaction], ok: !residue && expectedOk };
}

function scrubReport(report: AcceptanceReport): AcceptanceReport {
  return {
    ...report,
    targetBotId: scrubText(report.targetBotId),
    groupId: scrubText(report.groupId),
    outcome: scrubText(report.outcome),
    outcomeLabel: scrubText(report.outcomeLabel),
    summary: scrubText(report.summary),
    toolsCalled: report.toolsCalled.map((item) => scrubText(item)),
    steps: report.steps.map((item) => ({
      ...item,
      title: scrubText(item.title),
      label: scrubText(item.label),
      detail: scrubText(item.detail),
    })),
    write: report.write
      ? {
          ...report.write,
          submissionId: report.write.submissionId ? scrubText(report.write.submissionId) : null,
          memoryTools: report.write.memoryTools.map((item) => scrubText(item)),
        }
      : null,
  };
}

function scrubText(input: string): string {
  let text = redactDiagnosticText(input);
  for (const literal of OMIT) {
    if (literal) text = text.split(literal).join("[已省略]");
  }
  return text;
}

function hasSensitiveResidue(text: string): boolean {
  if (/\/Users\/|\/home\/|\\Users\\|cdy_mcp_/i.test(text)) return true;
  return OMIT.some((item) => item.length > 0 && text.includes(item));
}

function baseReport(input: {
  now: string;
  mode: "read" | "write";
  source: "fixture" | "live";
  fixture: AcceptanceFixture | null;
  bot: string;
  group: string;
  outcome: string;
  toolsCalled: string[];
  steps: AcceptanceStep[];
  write: AcceptanceWrite | null;
  stateDir: string | null;
  summary: string;
}): AcceptanceReport {
  return {
    checkedAt: input.now,
    mode: input.mode,
    source: input.source,
    fixture: input.fixture,
    targetBotId: input.bot,
    groupId: input.group,
    outcome: input.outcome,
    outcomeLabel: labelOf(input.outcome),
    ok: false,
    steps: input.steps,
    toolsCalled: input.toolsCalled,
    write: input.write,
    stateDir: input.stateDir,
    summary: input.summary,
  };
}

function mapCheck(id: string, title: string, check: DiagnosticCheck): AcceptanceStep {
  const status = check.kind === "ready" || check.kind === "empty" ? "pass" : check.kind === "skipped" ? "skip" : "fail";
  return step(id, title, status, check.label, check.detail);
}

function step(
  id: string,
  title: string,
  status: AcceptanceStep["status"],
  label: string,
  detail: string,
): AcceptanceStep {
  return { id, title, status, label, detail };
}

function emptyWrite(): AcceptanceWrite {
  return {
    attempted: false,
    duplicate: false,
    resubmitted: false,
    submissionId: null,
    receiptFound: false,
    receiptStatus: null,
    writerCalls: 0,
    memoryTools: [],
  };
}

function labelOf(outcome: string): string {
  const labels: Record<string, string> = {
    unconfigured: "未配置",
    ready: "只读检查通过",
    "read-only": "只读",
    timeout: "写入超时",
    duplicate: "重复提交返回已有回执",
    refused: "未写入",
    failed: "未通过",
    credential: "凭证失效",
    "codync-offline": "Codync 离线",
    "graphiti-offline": "Graphiti 离线",
    "graphiti-query": "只读查询失败",
    "bot-permission": "无目标 Bot 权限",
    "probe-violation": "探测越界",
    unwired: "尚未接线",
  };
  return labels[outcome] ?? "未通过";
}

function liveReadOk(diagnosis: IntegrationDiagnosis): boolean {
  return diagnosis.outcome === "ready" || diagnosis.outcome === "read-only";
}

function inspectGraphiti(env: NodeJS.ProcessEnv): { state: "ready" | "rejected"; detail: string } {
  const raw = env.GRAPHITI_MCP_URL;
  if (raw == null || raw.trim() === "") {
    return { state: "ready", detail: "沿用控制台默认的回环地址。" };
  }
  try {
    assertLoopbackUrl(raw.trim());
    return { state: "ready", detail: "GRAPHITI_MCP_URL 是回环地址。" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("用户名") || message.includes("密码")) {
      return { state: "rejected", detail: "Graphiti 地址里带有凭证，验收不会连接。" };
    }
    return { state: "rejected", detail: "Graphiti 地址不是回环，验收不会连接。" };
  }
}

function liveGraphitiUrl(env: NodeJS.ProcessEnv): string {
  const raw = env.GRAPHITI_MCP_URL?.trim() ?? "";
  if (!raw) return DEFAULT_SETTINGS.mcpUrl;
  try {
    return normalizeMcpUrl(raw);
  } catch {
    return DEFAULT_SETTINGS.mcpUrl;
  }
}

function watchMcp(mcp: McpClient, calls: string[]): McpClient {
  return {
    info: () => mcp.info(),
    listTools: (timeout?: number) => mcp.listTools(timeout),
    callTool: (name: string, args: Record<string, unknown>, timeout?: number) => {
      calls.push(name);
      return mcp.callTool(name, args, timeout);
    },
  } as McpClient;
}

function submissionFrom(payload: Record<string, unknown>): { submissionId: string; groupId: string } | null {
  const receipt = payload.receipt;
  if (!receipt || typeof receipt !== "object") return null;
  const record = receipt as Record<string, unknown>;
  const submissionId = typeof record.submissionId === "string" ? record.submissionId : "";
  const groupId = typeof record.groupId === "string" ? record.groupId : "";
  if (!submissionId) return null;
  return { submissionId, groupId };
}

function acceptanceStateDirectory(): string {
  return path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), ACCEPTANCE_STATE_DIR);
}

export function acceptanceFailureMessage(error: unknown): string {
  return safeError(error);
}

export function validateAcceptanceTarget(mode: "read" | "write", bot: string, group: string): { bot: string; group: string } {
  if (mode === "write") return { bot: requiredBot(bot), group: requiredGroup(group) };
  return { bot: optionalBot(bot), group: optionalGroup(group) };
}

function requiredBot(value: string): string {
  const bot = value.trim();
  if (!bot) throw new AcceptanceUsageError("写入必须同时给出测试 Bot 和独立测试分组。");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(bot)) {
    throw new AcceptanceUsageError("目标 Bot 标识只允许字母、数字、点、下划线和短横线。");
  }
  return bot;
}

function optionalBot(value: string): string {
  const bot = value.trim();
  if (!bot) return "";
  return requiredBot(bot);
}

function requiredGroup(value: string): string {
  const raw = value.trim();
  if (!raw) throw new AcceptanceUsageError("写入必须同时给出测试 Bot 和独立测试分组。");
  let group = "";
  try {
    group = normalizeGroupId(raw);
  } catch (error) {
    if (error instanceof SettingsError) throw new AcceptanceUsageError("分组只允许字母、数字、点、下划线和短横线。");
    throw error;
  }
  if (group === "main") throw new AcceptanceUsageError("写入模式需要独立测试分组，不能使用默认分组 main。");
  return group;
}

function optionalGroup(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  try {
    return normalizeGroupId(raw);
  } catch (error) {
    if (error instanceof SettingsError) throw new AcceptanceUsageError("分组只允许字母、数字、点、下划线和短横线。");
    throw error;
  }
}

function fixtureOf(value: string): AcceptanceFixture {
  if (!isFixture(value)) throw new AcceptanceUsageError(`夹具只能是 ${FIXTURE_CHOICES}。`);
  return value;
}

function isFixture(value: string): value is AcceptanceFixture {
  return FIXTURE_SET.has(value);
}

function takeValue(argv: string[], index: number): string {
  const value = argv[index];
  if (!value || value.startsWith("--")) throw new AcceptanceUsageError("缺少参数值。");
  return value;
}

function safeError(error: unknown): string {
  if (!(error instanceof Error)) return "验收没有完成。";
  const text = scrubText(error.message);
  if (hasSensitiveResidue(text) || text !== error.message) return text.includes("[已隐藏]") || text.includes("[已省略]") ? text : "验收没有完成。";
  return text || "验收没有完成。";
}
