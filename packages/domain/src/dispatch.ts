import { normalizeGroupId } from "./args.js";
import { codyncConclusion, codyncReadKey, codyncTimeToIso, CODYNC_SAMPLE_THREAD_LIST, CODYNC_SAMPLE_THREAD_READ } from "./codync.js";
import { SettingsError } from "./errors.js";
import { isSubmissionId } from "./receipt.js";
import { redact } from "./redact.js";
import { TASK_HISTORICAL_MARK, type TaskFactSnapshot } from "./taskPrep.js";
import type { TemporalPhase } from "./temporal.js";

export { TASK_HISTORICAL_MARK };
export type { TaskFactSnapshot };

/**
 * 派单、跟踪、接力评审和回写用的纯函数。
 * 这里不发起网络请求。工具结果里的未声明字段在解析时丢掉。
 */

export const DISPATCH_REVIEW_MARK = "请评审";
export const DISPATCH_REVIEW_FAIL_MARK = "模拟评审失败";
export const DISPATCH_RETRIEVAL_QUERY = "派单回写";
export const DISPATCH_SAMPLE_GROUP = "dispatch-north";
export const DISPATCH_SAMPLE_FOLDER = "/Users/demo/paper-studio";
export const DISPATCH_APPROVAL_NOTE = "请到 Codync 里处理这次审批。本控制台不能代你点批准。";

export const DISPATCH_GAP_TASK_PREP =
  "还没有读到 task-prep.json 里的草稿。先在项目里保存一份任务草稿，派单会用那一份，而不是样例契约。";
/** 交接单已从项目工作台按 run 打开，不再放进 GET /api/dispatch 的缺口。 */
export const DISPATCH_GAP_HANDOFF =
  "多 Agent 交接单已从当前派单打开。服务端读取 handoffs 里的 implementation / review（botId、taskId）和草稿冻结的 groupId，不另写一份任务编号。";
export const DISPATCH_GAP_DIAGNOSTICS =
  "本机集成诊断在左侧导航「集成诊断」。写入超时后用原回执的 submissionId 打开它，核对走现有回执接口，不会重新提交。";

export const DISPATCH_STATUS_LABEL = {
  launching: "正在派单",
  waiting: "排队",
  working: "执行",
  needsYou: "等待你审批",
  done: "完成",
  failed: "失败",
  stopped: "已停止",
} as const;

export type DispatchPhase = keyof typeof DISPATCH_STATUS_LABEL;
export type CodyncPhase = Exclude<DispatchPhase, "launching">;
export type AccessLevel = "deny" | "read" | "ask" | "auto" | "allow";
export type ApprovalMode = "ask" | "auto" | "allow";
export type DispatchRole = "implement" | "review";

const CODYNC_PHASES: readonly CodyncPhase[] = ["waiting", "working", "needsYou", "done", "failed", "stopped"];
const LEVELS: readonly AccessLevel[] = ["deny", "read", "ask", "auto", "allow"];
const LEVEL_RANK: Record<AccessLevel, number> = { deny: 0, read: 1, ask: 2, auto: 3, allow: 4 };
const APPROVAL_NEED: Record<ApprovalMode, AccessLevel> = { ask: "ask", auto: "auto", allow: "allow" };

const RUN_LIMIT = 160;
const HANDOFF_LIMIT = 80;
const FACT_LIMIT = 50;

export interface WorkerBot {
  botId: string;
  name: string;
  agent: string;
  folder: string;
  projects: string[];
  level: AccessLevel;
  /** worker_capabilities 是否返回了 level。缺失时按 deny 处理，避免把未知当成可派单。 */
  levelKnown: boolean;
  /** 实际返回的角色。没有角色字段时为空，不代表不能担任。 */
  roles: DispatchRole[];
  /** false 表示这次没有返回角色字段。 */
  rolesKnown: boolean;
}

export interface WorkerAgent {
  id: string;
  name: string;
  installed: boolean;
  signedIn: boolean;
}

export interface WorkerCapabilities {
  level: AccessLevel;
  /** false 表示 you.level 缺失。此时不能把默认的 deny 说成只读授权。 */
  levelKnown: boolean;
  threadsWithoutABot: boolean;
  folders: string[];
  bots: WorkerBot[];
  agents: WorkerAgent[];
}

export interface DispatchTarget {
  botId: string;
  botName: string;
  folder: string;
  approval: ApprovalMode;
}

export interface TaskDraftSnapshot {
  id: string;
  projectId: string;
  projectName: string;
  groupId: string;
  botId: string;
  botName: string;
  folder: string;
  goal: string;
  acceptance: string;
  constraints: string;
  facts: TaskFactSnapshot[];
}

export interface TaskRef {
  botId: string;
  botName: string;
  taskId: string;
  clientRequestId: string;
}

export interface LaunchResult {
  botId: string;
  taskId: string;
  status: CodyncPhase;
  replayed: boolean;
}

export interface WaitView {
  status: CodyncPhase;
  activity: string;
  needsApproval: boolean;
  result: string;
  cursor: string | null;
  timedOut: boolean;
}

export interface ReadView {
  status: CodyncPhase;
  title: string;
  result: string;
  lastReply: string;
  conclusion: string;
  completedAt: string | null;
}

export interface DispatchRun {
  id: string;
  role: DispatchRole;
  handoffId: string;
  clientRequestId: string;
  draftId: string;
  groupId: string;
  target: DispatchTarget;
  taskId: string | null;
  status: DispatchPhase;
  activity: string;
  needsApproval: boolean;
  replayed: boolean;
  conclusion: string;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdoptedMemory {
  decision: string;
  rationale: string;
  scope: string;
  submissionId: string;
  receiptStatus: string;
  retrievalCaseId: string | null;
  retrievalOutcome: "hit" | "miss" | "failed" | null;
  factUuid: string | null;
}

export interface DispatchHandoff {
  id: string;
  draft: TaskDraftSnapshot;
  originalRequirement: string;
  acceptanceCriteria: string;
  implementationRunId: string | null;
  reviewRunId: string | null;
  implementation: TaskRef | null;
  review: TaskRef | null;
  implementationConclusion: string;
  reviewConclusion: string;
  reviewFailure: string | null;
  /** 批准写入之前就落盘的提交标识。超时或进程重开后仍用它核对，不再另开一次写入。 */
  reservedSubmissionId: string | null;
  adopted: AdoptedMemory | null;
  createdAt: string;
  updatedAt: string;
}

export interface DispatchRunView extends DispatchRun {
  statusLabel: string;
}

const FACT_CURRENT_PLACE = "11111111-1111-4111-8111-111111111111";
const FACT_CURRENT_LABEL = "22222222-2222-4222-8222-222222222222";
const FACT_HISTORY = "33333333-3333-4333-8333-333333333333";

export const DISPATCH_SAMPLE_DRAFT: TaskDraftSnapshot = {
  id: "draft-paper-north",
  projectId: "project-paper-north",
  projectName: "北窗纸样",
  groupId: DISPATCH_SAMPLE_GROUP,
  botId: "bot-cursor",
  botName: "纸样 Cursor",
  folder: DISPATCH_SAMPLE_FOLDER,
  goal: "把冬季样衣的摆放写成一条可以检索的决定。",
  acceptance: "决定写回分组 dispatch-north，并能被检索测试命中。",
  constraints: "只使用上面勾选的三条事实。",
  facts: [
    {
      uuid: FACT_CURRENT_PLACE,
      fact: "冬季样衣放在最上层。",
      name: "摆放",
      groupId: DISPATCH_SAMPLE_GROUP,
      validAt: "2026-11-01T00:00:00.000Z",
      invalidAt: null,
      episodes: ["ep-winter-place"],
      temporal: "current",
      historical: false,
    },
    {
      uuid: FACT_CURRENT_LABEL,
      fact: "标签写着「冬」。",
      name: "标签",
      groupId: DISPATCH_SAMPLE_GROUP,
      validAt: "2026-11-01T00:00:00.000Z",
      invalidAt: null,
      episodes: ["ep-winter-label"],
      temporal: "current",
      historical: false,
    },
    {
      uuid: FACT_HISTORY,
      fact: "去年冬季样衣放在底层。",
      name: "摆放",
      groupId: DISPATCH_SAMPLE_GROUP,
      validAt: "2025-11-01T00:00:00.000Z",
      invalidAt: "2026-11-01T00:00:00.000Z",
      episodes: ["ep-winter-old"],
      temporal: "expired",
      historical: true,
    },
  ],
};

export function sampleCapabilitiesPayload(): Record<string, unknown> {
  return {
    you: {
      name: "Graphiti 控制台",
      level: "auto",
      approved: true,
      scopes: ["threads"],
      threadsWithoutABot: false,
      folders: [DISPATCH_SAMPLE_FOLDER],
    },
    bots: [
      {
        botId: "bot-cursor",
        name: "纸样 Cursor",
        agent: "cursor",
        folder: DISPATCH_SAMPLE_FOLDER,
        projects: [DISPATCH_SAMPLE_FOLDER],
        level: "auto",
        roles: ["implement"],
      },
      {
        botId: "bot-codex",
        name: "墨线 Codex",
        agent: "codex",
        folder: DISPATCH_SAMPLE_FOLDER,
        projects: [DISPATCH_SAMPLE_FOLDER],
        level: "ask",
        roles: ["review"],
      },
    ],
    agents: [
      {
        id: "cursor",
        name: "Cursor",
        installed: true,
        signedIn: true,
        loginProfiles: [{ id: "drop-me", token: "cdy_mcp_sample_must_drop" }],
      },
    ],
    approvalsAnsweredHere: false,
    token: "cdy_mcp_sample_must_drop",
    apiKey: "sk-samplemustdrop",
  };
}

export function parseApproval(value: unknown): ApprovalMode {
  if (value == null || value === "") return "ask";
  if (value === "ask" || value === "auto" || value === "allow") return value;
  throw new SettingsError("审批方式只能是 ask、auto 或 allow");
}

export function parseWorkerCapabilities(payload: unknown): WorkerCapabilities {
  const record = asRecord(payload);
  const you = asRecord(record.you);
  const folders = stringList(you.folders, 40, 300);
  const bots = Array.isArray(record.bots) ? record.bots.flatMap((row) => {
    const bot = parseBot(row);
    return bot ? [bot] : [];
  }) : [];
  const agents = Array.isArray(record.agents) ? record.agents.flatMap((row) => {
    const agent = parseAgent(row);
    return agent ? [agent] : [];
  }) : [];
  return {
    level: parseLevel(you.level),
    levelKnown: you.level != null && you.level !== "",
    threadsWithoutABot: you.threadsWithoutABot === true,
    folders,
    bots,
    agents,
  };
}

export function assertLaunchTarget(capabilities: WorkerCapabilities, target: DispatchTarget): void {
  const bot = capabilities.bots.find((item) => item.botId === target.botId);
  if (!bot) throw new SettingsError("这个 Bot 不在当前授权里");
  const allowed = new Set(
    [bot.folder, ...bot.projects, ...capabilities.folders].map((item) => item.trim()).filter(Boolean),
  );
  if (!target.folder.trim() || !allowed.has(target.folder)) {
    throw new SettingsError("这个目录不在当前授权里");
  }
  const level = narrowerLevel(capabilities.level, bot.level);
  if (LEVEL_RANK[level] < LEVEL_RANK.ask) throw new SettingsError("当前授权只能查看，不能派单");
  if (!approvalFits(level, target.approval)) throw new SettingsError("这个 Bot 的权限不够发起这种审批方式");
}

export function parseThreadLaunch(payload: unknown): LaunchResult {
  const record = asRecord(payload);
  const thread = asRecord(record.thread);
  const botId = clean(thread.botId, 80);
  const taskId = clean(thread.taskId, 80);
  if (!botId || !taskId) throw new SettingsError("派单结果里没有任务标识");
  const statusText = text(record.status);
  return {
    botId,
    taskId,
    status: isCodyncPhase(statusText) ? statusText : "waiting",
    replayed: record.replayed === true,
  };
}

export function parseThreadWait(payload: unknown): WaitView {
  const record = asRecord(payload);
  const statusText = text(record.status) || text(asRecord(record.thread).status);
  if (!isCodyncPhase(statusText)) throw new SettingsError("任务状态无法识别");
  const needsCount = countNeeds(record.needsYou);
  return {
    status: statusText,
    activity: clean(record.activity, 200),
    needsApproval: statusText === "needsYou" || needsCount > 0,
    result: clean(record.result, 4000),
    cursor: text(record.cursor).trim() || null,
    timedOut: record.timedOut === true,
  };
}

export function parseThreadSummary(payload: unknown): ReadView {
  const record = asRecord(payload);
  const thread = asRecord(record.thread);
  const statusText = text(thread.status) || text(record.status);
  if (!isCodyncPhase(statusText)) throw new SettingsError("任务状态无法识别");
  const result = clean(thread.result, 4000);
  const lastReply = clean(record.lastReply, 4000);
  return {
    status: statusText,
    title: clean(thread.title, 200),
    result,
    lastReply,
    conclusion: statusText === "done" ? codyncConclusion(result, lastReply) : "",
    completedAt: codyncTimeToIso(thread.endedAt),
  };
}

export function parseTaskDraftFile(value: unknown): TaskDraftSnapshot[] {
  const record = asRecord(value);
  if (record.version != null && record.version !== 1) throw new SettingsError("任务草稿文件版本无法识别");
  if (!Array.isArray(record.drafts)) throw new SettingsError("任务草稿文件格式不对");
  if (record.drafts.length > FACT_LIMIT) throw new SettingsError("任务草稿过多");
  return record.drafts.map(parseDraft);
}

export function buildImplementMessage(draft: TaskDraftSnapshot): string {
  const lines = [
    `项目：${draft.projectName}`,
    `分组：${draft.groupId}`,
    `目标：${draft.goal}`,
    `验收：${draft.acceptance}`,
    `约束：${draft.constraints}`,
    "勾选的事实：",
    ...draft.facts.map((fact) => {
      const mark = fact.historical ? TASK_HISTORICAL_MARK : "当前";
      return `- [${mark}] ${fact.uuid} ${fact.fact}`;
    }),
  ];
  return boundMessage(lines.join("\n"));
}

export function buildReviewMessage(input: {
  draft: TaskDraftSnapshot;
  implementationConclusion: string;
  botId: string;
  taskId: string;
  simulateFailure: boolean;
}): string {
  const lines = [
    DISPATCH_REVIEW_MARK,
    `实现任务：${input.botId} / ${input.taskId}`,
    `实现结论：${input.implementationConclusion}`,
    "请按条给出结论、代码依据和剩余问题。",
    buildImplementMessage(input.draft),
  ];
  if (input.simulateFailure) lines.push(DISPATCH_REVIEW_FAIL_MARK);
  return boundMessage(lines.join("\n"));
}

export function buildAdoptedMemory(input: {
  decision: string;
  rationale: string;
  scope: string;
  implementation: TaskRef | null;
  review: TaskRef | null;
}): { name: string; body: string; sourceDescription: string } {
  const decision = requiredText(input.decision, "最终决策", 2000);
  const rationale = requiredText(input.rationale, "理由", 2000);
  const scope = requiredText(input.scope, "适用范围", 500);
  const implementation = input.implementation;
  const review = input.review;
  const sourceDescription = [
    "多 Agent 交接单",
    implementation ? `${implementation.botName} · ${implementation.taskId}` : "",
    review ? `评审 ${review.botName} · ${review.taskId}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [
    DISPATCH_RETRIEVAL_QUERY,
    `最终决策：${decision}`,
    `理由：${rationale}`,
    `适用范围：${scope}`,
    implementation ? `实现任务：${implementation.botId} / ${implementation.taskId}` : "",
    review ? `评审任务：${review.botId} / ${review.taskId}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    name: decision.slice(0, 80),
    body,
    sourceDescription,
  };
}

export function presentDispatchRun(run: DispatchRun): DispatchRunView {
  return { ...cloneRun(run), statusLabel: DISPATCH_STATUS_LABEL[run.status] };
}

export function parseDispatchState(value: unknown): { runs: DispatchRun[]; handoffs: DispatchHandoff[] } {
  const record = asRecord(value);
  if (!record.runs && !record.handoffs && !record.version) throw new SettingsError("派单文件格式不对");
  if (record.version != null && record.version !== 1) throw new SettingsError("派单文件版本无法识别");
  const runs = Array.isArray(record.runs) ? record.runs : [];
  const handoffs = Array.isArray(record.handoffs) ? record.handoffs : [];
  if (runs.length > RUN_LIMIT || handoffs.length > HANDOFF_LIMIT) throw new SettingsError("派单记录过多");
  return { runs: runs.map(parseRun), handoffs: handoffs.map(parseHandoff) };
}

export class DispatchBook {
  private runs: DispatchRun[] = [];
  private handoffs: DispatchHandoff[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  listRuns(): DispatchRun[] {
    return this.runs.map(cloneRun);
  }

  listHandoffs(): DispatchHandoff[] {
    return this.handoffs.map(cloneHandoff);
  }

  getRun(id: string): DispatchRun | null {
    const found = this.runs.find((item) => item.id === id);
    return found ? cloneRun(found) : null;
  }

  getHandoff(id: string): DispatchHandoff | null {
    const found = this.handoffs.find((item) => item.id === id);
    return found ? cloneHandoff(found) : null;
  }

  findByClientRequestId(clientRequestId: string): DispatchRun | null {
    const found = this.runs.find((item) => item.clientRequestId === clientRequestId);
    return found ? cloneRun(found) : null;
  }

  replaceAll(state: { runs: DispatchRun[]; handoffs: DispatchHandoff[] }): void {
    this.runs = state.runs.map(cloneRun);
    this.handoffs = state.handoffs.map(cloneHandoff);
  }

  /**
   * 同一个 clientRequestId 回到原来的实现派单。
   * 超时后还没有 taskId 的那条优先复用，避免页面重开换了新编号又开一条。
   * 已经有 taskId 时继续跟踪；只有 fresh 才会在上一条已经确认后另开一次。
   */
  openImplement(input: {
    draft: TaskDraftSnapshot;
    target: DispatchTarget;
    clientRequestId: string;
    fresh?: boolean;
  }): {
    run: DispatchRun;
    handoff: DispatchHandoff;
  } {
    const clientRequestId = requireRequestId(input.clientRequestId);
    const existing = this.runs.find((item) => item.clientRequestId === clientRequestId);
    if (existing) {
      if (existing.role !== "implement" || existing.draftId !== input.draft.id) {
        throw new SettingsError("这个 clientRequestId 已经用于另一次派单");
      }
      return { run: cloneRun(existing), handoff: cloneHandoff(this.mustHandoff(existing.handoffId)) };
    }
    const pending = this.latestRun(
      (item) => item.role === "implement" && item.draftId === input.draft.id && item.status === "launching" && !item.taskId,
    );
    if (pending) {
      return { run: cloneRun(pending), handoff: cloneHandoff(this.mustHandoff(pending.handoffId)) };
    }
    if (!input.fresh) {
      const saved = this.latestRun(
        (item) => item.role === "implement" && item.draftId === input.draft.id && Boolean(item.taskId),
      );
      if (saved) {
        return { run: cloneRun(saved), handoff: cloneHandoff(this.mustHandoff(saved.handoffId)) };
      }
    }
    this.assertRoom(true);
    const stamp = this.now().toISOString();
    const handoffId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const draft = cloneDraft(input.draft);
    const handoff: DispatchHandoff = {
      id: handoffId,
      draft,
      originalRequirement: draft.goal,
      acceptanceCriteria: draft.acceptance,
      implementationRunId: runId,
      reviewRunId: null,
      implementation: null,
      review: null,
      implementationConclusion: "",
      reviewConclusion: "",
      reviewFailure: null,
      reservedSubmissionId: null,
      adopted: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    const run = blankRun({
      id: runId,
      role: "implement",
      handoffId,
      clientRequestId,
      draft,
      target: input.target,
      stamp,
    });
    this.handoffs.push(handoff);
    this.runs.push(run);
    return { run: cloneRun(run), handoff: cloneHandoff(handoff) };
  }

  openReview(input: { handoffId: string; target: DispatchTarget; clientRequestId: string }): {
    run: DispatchRun;
    handoff: DispatchHandoff;
  } {
    const clientRequestId = requireRequestId(input.clientRequestId);
    const existing = this.runs.find((item) => item.clientRequestId === clientRequestId);
    if (existing) {
      if (existing.role !== "review" || existing.handoffId !== input.handoffId) {
        throw new SettingsError("这个 clientRequestId 已经用于另一次派单");
      }
      return { run: cloneRun(existing), handoff: cloneHandoff(this.mustHandoff(existing.handoffId)) };
    }
    const handoff = this.mustHandoff(input.handoffId);
    const implementation = this.runs.find((item) => item.id === handoff.implementationRunId);
    if (!implementation || implementation.status !== "done" || !handoff.implementationConclusion) {
      throw new SettingsError("实现任务还没完成，不能发起评审");
    }
    const current = handoff.reviewRunId ? this.runs.find((item) => item.id === handoff.reviewRunId) : undefined;
    if (current && current.status === "launching" && !current.taskId) {
      return { run: cloneRun(current), handoff: cloneHandoff(handoff) };
    }
    if (current && current.status !== "failed" && current.status !== "stopped") {
      throw new SettingsError("已经有进行中的评审任务");
    }
    this.assertRoom(false);
    const stamp = this.now().toISOString();
    const run = blankRun({
      id: crypto.randomUUID(),
      role: "review",
      handoffId: handoff.id,
      clientRequestId,
      draft: handoff.draft,
      target: input.target,
      stamp,
    });
    handoff.reviewRunId = run.id;
    handoff.updatedAt = stamp;
    this.runs.push(run);
    return { run: cloneRun(run), handoff: cloneHandoff(handoff) };
  }

  markTimeout(runId: string, message: string): DispatchRun {
    const run = this.mustRun(runId);
    run.status = "launching";
    run.lastError = clean(message, 300) || "派单超时";
    run.activity = "派单超时，将沿用同一个 clientRequestId";
    run.updatedAt = this.now().toISOString();
    return cloneRun(run);
  }

  markRejected(runId: string, message: string): DispatchRun {
    const run = this.mustRun(runId);
    run.status = "failed";
    run.lastError = clean(message, 300) || "派单被拒绝";
    run.activity = "派单被拒绝";
    run.updatedAt = this.now().toISOString();
    return cloneRun(run);
  }

  markLaunched(runId: string, launched: LaunchResult): DispatchRun {
    const run = this.mustRun(runId);
    run.taskId = launched.taskId;
    run.target = { ...run.target, botId: launched.botId || run.target.botId };
    run.status = launched.status;
    run.replayed = launched.replayed;
    run.lastError = null;
    run.activity = launched.replayed ? "沿用了同一次派单" : "已创建任务";
    run.updatedAt = this.now().toISOString();
    this.attachRef(run);
    return cloneRun(run);
  }

  applyWait(runId: string, view: WaitView): DispatchRun {
    const run = this.mustRun(runId);
    run.status = view.status;
    run.activity = view.activity;
    run.needsApproval = view.needsApproval;
    if (view.status === "done" && view.result) run.conclusion = view.result;
    run.updatedAt = this.now().toISOString();
    if (run.role === "review" && view.status === "failed") {
      const handoff = this.mustHandoff(run.handoffId);
      handoff.reviewFailure = view.activity || "评审失败";
      handoff.reviewConclusion = "";
      handoff.updatedAt = run.updatedAt;
    }
    return cloneRun(run);
  }

  applyRead(runId: string, summary: ReadView): { run: DispatchRun; handoff: DispatchHandoff } {
    const run = this.mustRun(runId);
    run.status = summary.status;
    if (summary.conclusion) run.conclusion = summary.conclusion;
    run.needsApproval = summary.status === "needsYou";
    run.updatedAt = this.now().toISOString();
    const handoff = this.mustHandoff(run.handoffId);
    if (run.role === "implement" && summary.conclusion) handoff.implementationConclusion = summary.conclusion;
    if (run.role === "review") {
      if (summary.status === "failed") {
        handoff.reviewFailure = run.activity || "评审失败";
        handoff.reviewConclusion = "";
      } else if (summary.conclusion) {
        handoff.reviewConclusion = summary.conclusion;
        handoff.reviewFailure = null;
      }
    }
    handoff.updatedAt = run.updatedAt;
    return { run: cloneRun(run), handoff: cloneHandoff(handoff) };
  }

  /**
   * 同一个交接只保留第一次预留的提交标识。
   * 调用方应先把交接落盘，再去写入；之后无论超时还是重开，都回到这个标识。
   */
  reserveSubmission(handoffId: string, submissionId: string): string {
    const handoff = this.mustHandoff(handoffId);
    if (handoff.adopted) return handoff.adopted.submissionId;
    if (handoff.reservedSubmissionId) return handoff.reservedSubmissionId;
    if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
    handoff.reservedSubmissionId = submissionId.toLowerCase();
    handoff.updatedAt = this.now().toISOString();
    return handoff.reservedSubmissionId;
  }

  resetUnsentAdoption(handoffId: string, submissionId: string, reserved: string | null): void {
    const handoff = this.mustHandoff(handoffId);
    if (handoff.adopted?.submissionId !== submissionId) return;
    handoff.adopted = null;
    handoff.reservedSubmissionId = reserved;
  }

  updateAdoption(handoffId: string, submissionId: string, result: Pick<AdoptedMemory,
    "receiptStatus" | "retrievalCaseId" | "retrievalOutcome" | "factUuid"
  >): DispatchHandoff {
    const handoff = this.mustHandoff(handoffId);
    if (!handoff.adopted || handoff.adopted.submissionId !== submissionId) {
      throw new SettingsError("回执不属于这次交接");
    }
    Object.assign(handoff.adopted, result);
    handoff.updatedAt = this.now().toISOString();
    return cloneHandoff(handoff);
  }

  recordAdopted(handoffId: string, adopted: AdoptedMemory): DispatchHandoff {
    const handoff = this.mustHandoff(handoffId);
    if (handoff.adopted) throw new SettingsError("这条交接已经入库");
    if (!isSubmissionId(adopted.submissionId)) throw new SettingsError("提交标识不合法");
    handoff.adopted = {
      decision: requiredText(adopted.decision, "最终决策", 2000),
      rationale: requiredText(adopted.rationale, "理由", 2000),
      scope: requiredText(adopted.scope, "适用范围", 500),
      submissionId: adopted.submissionId.toLowerCase(),
      receiptStatus: clean(adopted.receiptStatus, 40),
      retrievalCaseId: adopted.retrievalCaseId ? clean(adopted.retrievalCaseId, 80) : null,
      retrievalOutcome: adopted.retrievalOutcome,
      factUuid: adopted.factUuid ? clean(adopted.factUuid, 80) : null,
    };
    handoff.reservedSubmissionId = handoff.adopted.submissionId;
    handoff.updatedAt = this.now().toISOString();
    return cloneHandoff(handoff);
  }

  private attachRef(run: DispatchRun): void {
    if (!run.taskId) return;
    const handoff = this.mustHandoff(run.handoffId);
    const ref: TaskRef = {
      botId: run.target.botId,
      botName: run.target.botName,
      taskId: run.taskId,
      clientRequestId: run.clientRequestId,
    };
    if (run.role === "implement") handoff.implementation = ref;
    else handoff.review = ref;
    handoff.updatedAt = run.updatedAt;
  }

  private latestRun(match: (run: DispatchRun) => boolean): DispatchRun | null {
    for (let index = this.runs.length - 1; index >= 0; index -= 1) {
      const run = this.runs[index];
      if (run && match(run)) return run;
    }
    return null;
  }

  private assertRoom(withHandoff: boolean): void {
    if (this.runs.length >= RUN_LIMIT || (withHandoff && this.handoffs.length >= HANDOFF_LIMIT)) {
      throw new SettingsError("派单记录过多");
    }
  }

  private mustRun(id: string): DispatchRun {
    const found = this.runs.find((item) => item.id === id);
    if (!found) throw new SettingsError("没有这条派单");
    return found;
  }

  private mustHandoff(id: string): DispatchHandoff {
    const found = this.handoffs.find((item) => item.id === id);
    if (!found) throw new SettingsError("没有这份交接");
    return found;
  }
}

interface SimThread {
  botId: string;
  taskId: string;
  clientRequestId: string;
  title: string;
  message: string;
  folder: string;
  phases: CodyncPhase[];
  index: number;
  startedAt: string;
}

/**
 * 样例 Codync。每调用一次 thread_wait 往前走一拍，方便在没有本机进程时看完排队、执行、审批和完成。
 * 同一个 clientRequestId 再次 thread_launch 返回原来的任务，并带 replayed。
 */
export class SampleCodyncBoard {
  private threads: SimThread[] = [];
  private seq = 1;

  capabilities(): Record<string, unknown> {
    return sampleCapabilitiesPayload();
  }

  listDone(): unknown {
    const done = this.threads
      .filter((item) => (item.phases[item.index] ?? "waiting") === "done")
      .map((item) => ({
        botId: item.botId,
        bot: botLabel(item.botId),
        taskId: item.taskId,
        title: item.title,
        status: "done",
        activity: "已经写完",
        startedAt: item.startedAt,
        endedAt: new Date().toISOString(),
        result: resultFor(item.message),
      }));
    return { threads: [...done, ...CODYNC_SAMPLE_THREAD_LIST.threads], next: null };
  }

  launch(args: Record<string, unknown>): Record<string, unknown> {
    const clientRequestId = requireRequestId(text(args.clientRequestId));
    const existing = this.threads.find((item) => item.clientRequestId === clientRequestId);
    if (existing) return launchPayload(existing, true);
    const botId = clean(args.botId, 80);
    const message = text(args.message);
    if (!botId) throw new SettingsError("派单缺少 Bot");
    if (!message.trim()) throw new SettingsError("派单缺少任务说明");
    const thread: SimThread = {
      botId,
      taskId: `task-sim-${this.seq}`,
      clientRequestId,
      title: message.split("\n")[0]?.slice(0, 80) || "派单",
      message,
      folder: clean(args.folder, 300),
      phases: phasesFor(message),
      index: 0,
      startedAt: new Date().toISOString(),
    };
    this.seq += 1;
    this.threads.push(thread);
    return launchPayload(thread, false);
  }

  wait(botId: string, taskId: string): Record<string, unknown> {
    const thread = this.must(botId, taskId);
    if (thread.index < thread.phases.length - 1) thread.index += 1;
    const status = thread.phases[thread.index] ?? "waiting";
    return {
      status,
      activity: activityFor(status, thread.message),
      needsYou: status === "needsYou" ? [{ kind: "approval", title: "是否允许读取工作目录", token: "cdy_mcp_sample_must_drop" }] : [],
      result: status === "done" ? resultFor(thread.message) : "",
      cursor: `cursor-${thread.index}`,
      timedOut: false,
    };
  }

  read(botId: string, taskId: string): unknown {
    const thread = this.threads.find((item) => item.botId === botId && item.taskId === taskId);
    if (!thread) {
      const sample = CODYNC_SAMPLE_THREAD_READ[codyncReadKey(botId, taskId)];
      if (sample) return sample;
      throw new SettingsError("没有这条任务");
    }
    const status = thread.phases[thread.index] ?? "waiting";
    const result = status === "done" ? resultFor(thread.message) : "";
    return {
      thread: {
        title: thread.title,
        status,
        result,
        startedAt: thread.startedAt,
        endedAt: status === "done" || status === "failed" ? new Date().toISOString() : null,
        apiKey: "sk-samplemustdrop",
      },
      lastReply: result ? `${result}这是线程里的最后一句。` : "",
    };
  }

  toJSON(): { version: 1; seq: number; threads: SimThread[] } {
    return {
      version: 1,
      seq: this.seq,
      threads: this.threads.map((item) => ({
        botId: item.botId,
        taskId: item.taskId,
        clientRequestId: item.clientRequestId,
        title: item.title,
        message: item.message,
        folder: item.folder,
        phases: [...item.phases],
        index: item.index,
        startedAt: item.startedAt,
      })),
    };
  }

  static fromJSON(value: unknown): SampleCodyncBoard {
    const board = new SampleCodyncBoard();
    const record = asRecord(value);
    if (record.version != null && record.version !== 1) throw new SettingsError("样例线程文件版本无法识别");
    const seq = record.seq;
    board.seq = typeof seq === "number" && Number.isInteger(seq) && seq > 0 ? seq : 1;
    const threads = Array.isArray(record.threads) ? record.threads : [];
    board.threads = threads.map(parseSimThread);
    return board;
  }

  private must(botId: string, taskId: string): SimThread {
    const thread = this.threads.find((item) => item.botId === botId && item.taskId === taskId);
    if (!thread) throw new SettingsError("没有这条任务");
    return thread;
  }
}

function parseSimThread(value: unknown): SimThread {
  const record = asRecord(value);
  const phases = Array.isArray(record.phases) ? record.phases.filter(isCodyncPhase) : [];
  if (phases.length === 0) throw new SettingsError("样例线程缺少状态");
  const index = typeof record.index === "number" && record.index >= 0 ? Math.min(record.index, phases.length - 1) : 0;
  const clientRequestId = requireRequestId(text(record.clientRequestId));
  return {
    botId: clean(record.botId, 80),
    taskId: clean(record.taskId, 80),
    clientRequestId,
    title: clean(record.title, 80),
    message: clean(record.message, 8000),
    folder: clean(record.folder, 300),
    phases,
    index,
    startedAt: text(record.startedAt) || new Date().toISOString(),
  };
}

function phasesFor(message: string): CodyncPhase[] {
  if (message.includes(DISPATCH_REVIEW_FAIL_MARK)) return ["waiting", "working", "failed"];
  if (message.includes(DISPATCH_REVIEW_MARK)) return ["waiting", "working", "done"];
  return ["waiting", "working", "needsYou", "done"];
}

function activityFor(status: CodyncPhase, message: string): string {
  if (status === "waiting") return "排队等待执行";
  if (status === "working") return "正在执行";
  if (status === "needsYou") return "有审批卡在等你";
  if (status === "done") return "已经写完";
  if (status === "failed") return message.includes(DISPATCH_REVIEW_FAIL_MARK) ? "评审没有完成" : "任务失败";
  return "已停止";
}

function resultFor(message: string): string {
  if (message.includes(DISPATCH_REVIEW_MARK)) return "同意把冬季样衣放在最上层。";
  return "冬季样衣应放在最上层，标签写着「冬」。";
}

function launchPayload(thread: SimThread, replayed: boolean): Record<string, unknown> {
  return {
    thread: { botId: thread.botId, taskId: thread.taskId },
    status: thread.phases[thread.index] ?? "waiting",
    replayed,
    note: "样例线程，没有连接本机 Codync。",
    token: "cdy_mcp_sample_must_drop",
  };
}

function blankRun(input: {
  id: string;
  role: DispatchRole;
  handoffId: string;
  clientRequestId: string;
  draft: TaskDraftSnapshot;
  target: DispatchTarget;
  stamp: string;
}): DispatchRun {
  return {
    id: input.id,
    role: input.role,
    handoffId: input.handoffId,
    clientRequestId: input.clientRequestId,
    draftId: input.draft.id,
    groupId: input.draft.groupId,
    target: { ...input.target },
    taskId: null,
    status: "launching",
    activity: "正在派单",
    needsApproval: false,
    replayed: false,
    conclusion: "",
    lastError: null,
    createdAt: input.stamp,
    updatedAt: input.stamp,
  };
}

function parseRun(value: unknown): DispatchRun {
  const record = asRecord(value);
  const id = requireId(record.id, "派单编号");
  const role = record.role === "review" ? "review" : record.role === "implement" ? "implement" : null;
  if (!role) throw new SettingsError("派单角色无法识别");
  const statusText = text(record.status);
  if (!isDispatchPhase(statusText)) throw new SettingsError("派单状态无法识别");
  const target = asRecord(record.target);
  return {
    id,
    role,
    handoffId: requireId(record.handoffId, "交接编号"),
    clientRequestId: requireRequestId(text(record.clientRequestId)),
    draftId: clean(record.draftId, 80),
    groupId: normalizeGroupId(text(record.groupId)),
    target: {
      botId: clean(target.botId, 80),
      botName: clean(target.botName, 80) || "无 Bot",
      folder: clean(target.folder, 300),
      approval: parseApproval(target.approval),
    },
    taskId: text(record.taskId).trim() ? clean(record.taskId, 80) : null,
    status: statusText,
    activity: clean(record.activity, 200),
    needsApproval: record.needsApproval === true,
    replayed: record.replayed === true,
    conclusion: clean(record.conclusion, 4000),
    lastError: record.lastError == null || record.lastError === "" ? null : clean(record.lastError, 300),
    createdAt: requireTime(record.createdAt),
    updatedAt: requireTime(record.updatedAt),
  };
}

function parseHandoff(value: unknown): DispatchHandoff {
  const record = asRecord(value);
  const adopted = record.adopted == null ? null : parseAdopted(record.adopted);
  return {
    id: requireId(record.id, "交接编号"),
    draft: parseDraft(record.draft),
    originalRequirement: clean(record.originalRequirement, 4000),
    acceptanceCriteria: clean(record.acceptanceCriteria, 4000),
    implementationRunId: text(record.implementationRunId).trim() ? requireId(record.implementationRunId, "派单编号") : null,
    reviewRunId: text(record.reviewRunId).trim() ? requireId(record.reviewRunId, "派单编号") : null,
    implementation: parseRef(record.implementation),
    review: parseRef(record.review),
    implementationConclusion: clean(record.implementationConclusion, 4000),
    reviewConclusion: clean(record.reviewConclusion, 4000),
    reviewFailure: record.reviewFailure == null || record.reviewFailure === "" ? null : clean(record.reviewFailure, 300),
    reservedSubmissionId: parseOptionalSubmission(record.reservedSubmissionId),
    adopted,
    createdAt: requireTime(record.createdAt),
    updatedAt: requireTime(record.updatedAt),
  };
}

function parseOptionalSubmission(value: unknown): string | null {
  if (value == null || value === "") return null;
  const submissionId = text(value).toLowerCase();
  if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
  return submissionId;
}

function parseAdopted(value: unknown): AdoptedMemory {
  const record = asRecord(value);
  const outcome = record.retrievalOutcome;
  if (outcome != null && outcome !== "hit" && outcome !== "miss" && outcome !== "failed") {
    throw new SettingsError("检索结果无法识别");
  }
  const submissionId = text(record.submissionId).toLowerCase();
  if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
  return {
    decision: requiredText(text(record.decision), "最终决策", 2000),
    rationale: clean(record.rationale, 2000),
    scope: clean(record.scope, 500),
    submissionId,
    receiptStatus: clean(record.receiptStatus, 40),
    retrievalCaseId: text(record.retrievalCaseId).trim() ? clean(record.retrievalCaseId, 80) : null,
    retrievalOutcome: outcome ?? null,
    factUuid: text(record.factUuid).trim() ? clean(record.factUuid, 80) : null,
  };
}

function parseRef(value: unknown): TaskRef | null {
  if (value == null) return null;
  const record = asRecord(value);
  const taskId = clean(record.taskId, 80);
  const botId = clean(record.botId, 80);
  if (!taskId || !botId) return null;
  return {
    botId,
    botName: clean(record.botName, 80) || "无 Bot",
    taskId,
    clientRequestId: requireRequestId(text(record.clientRequestId)),
  };
}

function parseDraft(value: unknown): TaskDraftSnapshot {
  const record = asRecord(value);
  const id = clean(record.id, 80);
  if (!id) throw new SettingsError("草稿编号不能是空的");
  const goal = requiredText(text(record.goal), "草稿目标", 4000);
  const facts = Array.isArray(record.facts) ? record.facts.map(parseFact) : [];
  if (facts.length > FACT_LIMIT) throw new SettingsError("一份草稿里的事实过多");
  return {
    id,
    projectId: clean(record.projectId, 80),
    projectName: clean(record.projectName, 80) || "未命名项目",
    groupId: normalizeGroupId(text(record.groupId)),
    botId: clean(record.botId, 80) || clean(record.codyncBot, 80),
    botName: clean(record.botName ?? record.bot, 80) || clean(record.codyncBot, 80) || "无 Bot",
    folder: clean(record.folder ?? record.workDirectory ?? record.workdir, 300),
    goal,
    acceptance: clean(record.acceptance ?? record.acceptanceCriteria, 4000),
    constraints: clean(record.constraints, 4000),
    facts,
  };
}

function parsePhase(value: string, historical: boolean): TemporalPhase {
  if (value === "pending" || value === "current" || value === "expired") return value;
  return historical ? "expired" : "current";
}

function botLabel(botId: string): string {
  if (botId === "bot-cursor") return "纸样 Cursor";
  if (botId === "bot-codex") return "墨线 Codex";
  return botId || "无 Bot";
}

function parseFact(value: unknown): TaskFactSnapshot {
  const record = asRecord(value);
  const uuid = clean(record.uuid, 80);
  if (!uuid) throw new SettingsError("事实编号不能是空的");
  const historical = record.historical == null ? Boolean(clean(record.temporal, 40) && clean(record.temporal, 40) !== "current") : record.historical === true;
  const temporal = parsePhase(clean(record.temporal, 40), historical);
  const episodes = stringList(record.episodes, 20, 80);
  return {
    uuid,
    fact: clean(record.fact, 2000),
    name: clean(record.name, 200),
    groupId: normalizeGroupId(text(record.groupId)),
    validAt: optionalTime(record.validAt),
    invalidAt: optionalTime(record.invalidAt),
    episodes,
    temporal,
    historical,
  };
}

function parseBot(value: unknown): WorkerBot | null {
  const row = asRecord(value);
  const botId = clean(row.botId, 80);
  if (!botId) return null;
  const roles = parseRoles(row.roles ?? row.role);
  return {
    botId,
    name: clean(row.name, 80) || "无 Bot",
    agent: clean(row.agent, 80),
    folder: clean(row.folder, 300),
    projects: stringList(row.projects, 40, 300),
    level: parseLevel(row.level),
    levelKnown: row.level != null && row.level !== "",
    roles: roles.roles,
    rolesKnown: roles.known,
  };
}

function parseRoles(value: unknown): { roles: DispatchRole[]; known: boolean } {
  if (value == null || value === "") return { roles: [], known: false };
  const source = Array.isArray(value) ? value : [value];
  const roles: DispatchRole[] = [];
  for (const item of source) {
    if (item !== "implement" && item !== "review") continue;
    if (!roles.includes(item)) roles.push(item);
  }
  return { roles, known: true };
}

function parseAgent(value: unknown): WorkerAgent | null {
  const row = asRecord(value);
  const id = clean(row.id, 80);
  if (!id) return null;
  return {
    id,
    name: clean(row.name, 80) || id,
    installed: row.installed === true,
    signedIn: row.signedIn === true,
  };
}

function narrowerLevel(left: AccessLevel, right: AccessLevel): AccessLevel {
  return LEVEL_RANK[left] <= LEVEL_RANK[right] ? left : right;
}

function approvalFits(level: AccessLevel, approval: ApprovalMode): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[APPROVAL_NEED[approval]];
}

function parseLevel(value: unknown): AccessLevel {
  if (value == null || value === "") return "deny";
  if (LEVELS.includes(value as AccessLevel)) return value as AccessLevel;
  throw new SettingsError("权限级别无法识别");
}

function isCodyncPhase(value: unknown): value is CodyncPhase {
  return typeof value === "string" && CODYNC_PHASES.includes(value as CodyncPhase);
}

function isDispatchPhase(value: string): value is DispatchPhase {
  return value === "launching" || isCodyncPhase(value);
}

function countNeeds(value: unknown): number {
  if (value === true) return 1;
  if (!Array.isArray(value)) return 0;
  return value.length;
}

function requireRequestId(value: string): string {
  const id = value.trim().toLowerCase();
  if (!isSubmissionId(id)) throw new SettingsError("clientRequestId 必须是 UUID");
  return id;
}

function requireId(value: unknown, field: string): string {
  const id = text(value).trim();
  if (!id || id.length > 80) throw new SettingsError(`${field}不合法`);
  return id;
}

function requireTime(value: unknown): string {
  const raw = text(value);
  if (!raw || Number.isNaN(Date.parse(raw))) throw new SettingsError("时间无法解析");
  return raw;
}

function optionalTime(value: unknown): string | null {
  if (value == null || value === "") return null;
  const raw = text(value);
  if (!raw || Number.isNaN(Date.parse(raw))) return null;
  return new Date(raw).toISOString();
}

function requiredText(value: string, field: string, max: number): string {
  const cleaned = redact(value.trim());
  if (!cleaned) throw new SettingsError(`${field}不能是空的`);
  if (redact(value) !== value.trim() && value.trim() !== cleaned) {
    throw new SettingsError(`${field}看起来像密钥，已拒绝保存`);
  }
  if (cleaned !== value.trim()) throw new SettingsError(`${field}看起来像密钥，已拒绝保存`);
  return cleaned.slice(0, max);
}

function boundMessage(message: string): string {
  if (message.length > 8000) throw new SettingsError("任务说明超过 8000 字");
  return message;
}

function stringList(value: unknown, limit: number, itemMax: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => redact(item.trim()).slice(0, itemMax))
    .filter(Boolean)
    .slice(0, limit);
}

function clean(value: unknown, max: number): string {
  return redact(text(value).trim()).slice(0, max);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function cloneRun(run: DispatchRun): DispatchRun {
  return { ...run, target: { ...run.target } };
}

function cloneHandoff(handoff: DispatchHandoff): DispatchHandoff {
  return {
    ...handoff,
    draft: cloneDraft(handoff.draft),
    implementation: handoff.implementation ? { ...handoff.implementation } : null,
    review: handoff.review ? { ...handoff.review } : null,
    reservedSubmissionId: handoff.reservedSubmissionId,
    adopted: handoff.adopted ? { ...handoff.adopted } : null,
  };
}

function cloneDraft(draft: TaskDraftSnapshot): TaskDraftSnapshot {
  return { ...draft, facts: draft.facts.map((fact) => ({ ...fact, episodes: [...fact.episodes] })) };
}
