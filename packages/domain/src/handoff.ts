import {
  DISPATCH_APPROVAL_NOTE,
  DISPATCH_STATUS_LABEL,
  type DispatchHandoff,
  type DispatchPhase,
  type DispatchRole,
  type DispatchRun,
  type TaskDraftSnapshot,
} from "./dispatch.js";
import { SettingsError } from "./errors.js";
import { redact } from "./redact.js";
import { isSubmissionId } from "./receipt.js";
import type { TemporalPhase } from "./temporal.js";

/**
 * 多 Agent 交接单。
 * 一张单子记下实现方的原始需求、验收标准、实现结论、提交引用和待评审问题。
 * 评审按问题逐条给出结论、代码依据和剩余问题。
 * 双方一致可以直接生成记忆草稿；有分歧时草稿保留双方依据和最终选择；
 * 评审失败时不生成草稿，实现结果仍留在单子上。
 * 确认草稿不在这里写图谱，只拼出交给现有 add_memory 的正文。
 */

export type HandoffScenario = "agree" | "diverge" | "failed";
export type HandoffDisposition = "adopt" | "recheck" | "defer";

export const HANDOFF_DISPOSITION_LABEL: Record<HandoffDisposition, string> = {
  adopt: "采纳",
  recheck: "需复查",
  defer: "暂缓",
};

export const HANDOFF_RULE =
  "交接单记下实现方的原始需求、验收标准、实现结论、提交 SHA 或 PR 链接，以及待评审问题。评审提示要求逐条给出结论、代码依据和剩余问题。对照页两边都标出 Agent 和来源任务。意见可以标成采纳、需复查或暂缓。双方一致时可以直接生成记忆草稿；有分歧时草稿保留双方依据和最终选择；评审失败时显示失败，并留下实现结果以便继续接力。确认草稿仍走现有 add_memory，提交标识放在 source_description 开头。";

export const HANDOFF_SAMPLE_NOTE =
  "这三份是虚构样例，用来模拟 Cursor 已经做完的任务。不会连接 127.0.0.1:8765。确认草稿在样例模式下只留在本进程内存里，不会发送到 Graphiti。";

export const HANDOFF_SAMPLE_IDS = {
  agree: "sample-handoff-agree",
  diverge: "sample-handoff-diverge",
  failed: "sample-handoff-failed",
} as const;

const SAMPLE_AT = "2026-11-30T08:00:00.000Z";
const SHEET_LIMIT = 50;
const QUESTION_LIMIT = 12;
const TITLE_MAX = 80;
const AGENT_MAX = 80;
const TASK_MAX = 120;
const BLOCK_MAX = 4000;
const COMMIT_MAX = 500;
const QUESTION_MAX = 500;
const OPINION_MAX = 2000;
const FAILURE_MAX = 1000;
const DRAFT_MAX = 2000;
const TASK_REF_MAX = 220;

const SHEET_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const QUESTION_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

export interface HandoffQuestion {
  id: string;
  text: string;
}

export interface HandoffOpinion {
  questionId: string;
  conclusion: string;
  evidence: string;
  remaining: string;
  agrees: boolean;
  disposition: HandoffDisposition | null;
}

export interface HandoffReview {
  agent: string;
  taskId: string;
  status: "recorded" | "failed";
  failure: string;
  opinions: HandoffOpinion[];
}

export interface HandoffWrite {
  questionId: string;
  submissionId: string;
  submittedAt: string;
}

/** 草稿里和分组一致、并且能写进交接单的已复核引用。 */
export interface HandoffCitation {
  uuid: string;
  fact: string;
  name: string;
  groupId: string;
  historical: boolean;
  temporal: TemporalPhase;
  episodes: string[];
}

/** 打开时从派单冻结下来的身份。再次打开不改这些字段，页面上的阶段用实时 context。 */
export interface HandoffOrigin {
  dispatchHandoffId: string;
  openedFromRunId: string;
  draftId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  stage: DispatchPhase;
  role: DispatchRole;
  implementation: { botId: string; botName: string; taskId: string };
  review: { botId: string; botName: string; taskId: string } | null;
  citations: HandoffCitation[];
}

export interface RunHandoffSource {
  run: DispatchRun;
  collaboration: DispatchHandoff;
  implementRun: DispatchRun | null;
  reviewRun: DispatchRun | null;
}

export interface HandoffRunContext {
  runId: string;
  role: DispatchRole;
  roleLabel: string;
  phase: DispatchPhase;
  phaseLabel: string;
  needsApproval: boolean;
  approvalNote: string | null;
  draftId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  goal: string;
  implementation: { botId: string; botName: string; taskId: string } | null;
  review: { botId: string; botName: string; taskId: string } | null;
  sourceTask: string;
  citations: HandoffCitation[];
}

export interface HandoffRunView {
  handoff: HandoffSheet | null;
  created: boolean;
  context: HandoffRunContext;
  blocker: string | null;
}

export interface HandoffSheet {
  id: string;
  scenario: HandoffScenario | "custom";
  title: string;
  agent: string;
  taskId: string;
  requirements: string;
  acceptance: string;
  conclusions: string;
  commitRef: string;
  questions: HandoffQuestion[];
  review: HandoffReview | null;
  writes: HandoffWrite[];
  /** 样例单没有来源。从派单打开的单子记下冻结的分组、任务和引用。 */
  origin: HandoffOrigin | null;
  updatedAt: string;
}

export interface HandoffSampleMeta {
  scenario: HandoffScenario;
  id: string;
  title: string;
}

export interface HandoffPromptInput {
  agent: string;
  taskId: string;
  requirements: string;
  acceptance: string;
  conclusions: string;
  commitRef: string;
  questions: readonly { id: string; text: string }[];
}

export interface HandoffComparisonRow {
  questionId: string;
  question: string;
  opinion: HandoffOpinion | null;
  agrees: boolean | null;
  disposition: HandoffDisposition | null;
  canDraft: boolean;
  divergent: boolean;
}

export interface HandoffComparison {
  implementation: { agent: string; taskId: string };
  review: { agent: string; taskId: string; status: "recorded" | "failed"; failure: string } | null;
  failed: boolean;
  rows: HandoffComparisonRow[];
}

export interface HandoffMemoryDraft {
  questionId: string;
  name: string;
  decision: string;
  reason: string;
  scope: string;
  implementationTask: string;
  reviewTask: string;
  divergent: boolean;
  implementationEvidence: string;
  reviewEvidence: string;
  finalChoice: string;
  body: string;
  sourceDescription: string;
}

export function isHandoffScenario(value: string): value is HandoffScenario {
  return value === "agree" || value === "diverge" || value === "failed";
}

export function listHandoffSamples(): HandoffSampleMeta[] {
  return (["agree", "diverge", "failed"] as const).map((scenario) => {
    const sheet = createHandoffSample(scenario);
    return { scenario, id: sheet.id, title: sheet.title };
  });
}

export function createHandoffSample(scenario: HandoffScenario, at = SAMPLE_AT): HandoffSheet {
  if (scenario === "agree") return agreeSample(at);
  if (scenario === "diverge") return divergeSample(at);
  return failedSample(at);
}

/** 按当前编辑内容生成评审提示。每一条都要求结论、代码依据和剩余问题。 */
export function buildHandoffReviewPrompt(input: HandoffPromptInput): string {
  const agent = cleanLine(input.agent, "实现方", AGENT_MAX);
  const taskId = cleanLine(input.taskId, "来源任务", TASK_MAX);
  const requirements = cleanBlock(input.requirements, "原始需求", BLOCK_MAX);
  const acceptance = cleanBlock(input.acceptance, "验收标准", BLOCK_MAX);
  const conclusions = cleanBlock(input.conclusions, "实现结论", BLOCK_MAX);
  const commitRef = cleanLine(input.commitRef, "提交", COMMIT_MAX);
  const questions = parseQuestions(input.questions);
  const listed = questions.map((question, index) => `${index + 1}. ${question.id} ${question.text}`).join("\n");
  const template = questions
    .map((question) => `问题 ${question.id}\n结论：\n代码依据：\n剩余问题：`)
    .join("\n\n");
  return [
    "请评审下面这张多 Agent 交接单。",
    "对每一个待评审问题逐条给出结论、代码依据和剩余问题。三条都要写。没有剩余问题时，剩余问题写「无」。",
    "请在回复里写上你的 Agent 名称和来源任务 ID。不要沿用实现方的任务编号。",
    "不要改工作台主导航，也不要连接 127.0.0.1:8765。",
    "",
    `实现方：${agent}`,
    `来源任务：${taskId}`,
    "",
    "原始需求：",
    requirements,
    "",
    "验收标准：",
    acceptance,
    "",
    "实现结论：",
    conclusions,
    "",
    "提交：",
    commitRef,
    "",
    "待评审问题：",
    listed,
    "",
    "请按下面的格式回复，不要省略任何一条。",
    "",
    template,
  ].join("\n");
}

export function buildHandoffComparison(sheet: HandoffSheet): HandoffComparison {
  const current = presentHandoff(sheet);
  const review = current.review;
  return {
    implementation: { agent: current.agent, taskId: current.taskId },
    review: review
      ? { agent: review.agent, taskId: review.taskId, status: review.status, failure: review.failure }
      : null,
    failed: review?.status === "failed",
    rows: current.questions.map((question) => {
      const opinion = review?.status === "recorded" ? findOpinion(review, question.id) : null;
      return {
        questionId: question.id,
        question: question.text,
        opinion,
        agrees: opinion ? opinion.agrees : null,
        disposition: opinion?.disposition ?? null,
        canDraft: handoffCanDraft(current, question.id),
        divergent: Boolean(opinion && !opinion.agrees),
      };
    }),
  };
}

export function handoffCanDraft(sheet: HandoffSheet, questionId: string): boolean {
  const review = sheet.review;
  if (!review || review.status !== "recorded") return false;
  const opinion = findOpinion(review, questionId);
  if (!opinion) return false;
  if (opinion.disposition === "recheck" || opinion.disposition === "defer") return false;
  if (opinion.agrees) return true;
  return opinion.disposition === "adopt";
}

export function buildHandoffMemoryDraft(sheet: HandoffSheet, input: unknown): HandoffMemoryDraft {
  const current = presentHandoff(sheet);
  const record = asRecord(input, "记忆草稿");
  const questionId = cleanLine(record.questionId, "问题", 40);
  if (!handoffCanDraft(current, questionId)) {
    if (current.review?.status === "failed") throw new SettingsError("评审失败，不能生成记忆草稿");
    const opinion = current.review ? findOpinion(current.review, questionId) : null;
    if (opinion && !opinion.agrees && opinion.disposition !== "adopt") {
      throw new SettingsError("双方有分歧，先把这条意见标为采纳，再生成草稿");
    }
    if (opinion?.disposition === "recheck" || opinion?.disposition === "defer") {
      throw new SettingsError("标成需复查或暂缓的意见不能生成记忆草稿");
    }
    throw new SettingsError("这条意见还不能生成记忆草稿");
  }
  const review = current.review;
  if (!review) throw new SettingsError("还没有评审");
  const opinion = findOpinion(review, questionId);
  if (!opinion) throw new SettingsError("没有这条评审意见");
  const question = current.questions.find((item) => item.id === questionId);
  if (!question) throw new SettingsError("没有这个待评审问题");
  const divergent = !opinion.agrees;
  const implementationEvidence = current.conclusions;
  const reviewEvidence = `结论：${opinion.conclusion}\n代码依据：${opinion.evidence}\n剩余问题：${opinion.remaining}`;
  const defaultChoice = opinion.conclusion;
  const finalChoice = divergent ? cleanBlock(orFallback(record.finalChoice, defaultChoice), "最终选择", DRAFT_MAX) : "";
  const decision = cleanBlock(
    orFallback(record.decision, divergent ? finalChoice : opinion.conclusion),
    "最终决策",
    DRAFT_MAX,
  );
  const reason = cleanBlock(
    orFallback(
      record.reason,
      divergent
        ? `双方对「${question.text}」不一致。采纳这条评审意见时，实现依据和评审依据都保留。剩余问题：${opinion.remaining}`
        : `双方对「${question.text}」一致。代码依据：${opinion.evidence}`,
    ),
    "理由",
    DRAFT_MAX,
  );
  const scope = cleanBlock(orFallback(record.scope, current.acceptance), "适用范围", DRAFT_MAX);
  const implementationTask = cleanLine(
    record.implementationTask ?? taskRef(current.agent, current.taskId),
    "实现任务",
    TASK_REF_MAX,
  );
  const reviewTask = cleanLine(record.reviewTask ?? taskRef(review.agent, review.taskId), "评审任务", TASK_REF_MAX);
  const draft: HandoffMemoryDraft = {
    questionId,
    name: clip(`交接 ${current.title} ${questionId}`, 200),
    decision,
    reason,
    scope,
    implementationTask,
    reviewTask,
    divergent,
    implementationEvidence,
    reviewEvidence,
    finalChoice,
    body: "",
    sourceDescription: clip(
      `多 Agent 交接单 ${current.agent} ${current.taskId} 对照 ${review.agent} ${review.taskId}`,
      240,
    ),
  };
  draft.body = composeMemoryBody(question.text, draft);
  return draft;
}

export function presentHandoff(sheet: HandoffSheet): HandoffSheet {
  return {
    id: sheet.id,
    scenario: sheet.scenario,
    title: sheet.title,
    agent: sheet.agent,
    taskId: sheet.taskId,
    requirements: sheet.requirements,
    acceptance: sheet.acceptance,
    conclusions: sheet.conclusions,
    commitRef: sheet.commitRef,
    questions: sheet.questions.map((question) => ({ id: question.id, text: question.text })),
    review: sheet.review ? presentReview(sheet.review) : null,
    writes: sheet.writes.map((item) => ({
      questionId: item.questionId,
      submissionId: item.submissionId,
      submittedAt: item.submittedAt,
    })),
    origin: sheet.origin ? presentOrigin(sheet.origin) : null,
    updatedAt: sheet.updatedAt,
  };
}

export function parseHandoffs(value: unknown): HandoffSheet[] {
  const record = asRecord(value, "交接单文件");
  if ("version" in record && record.version !== 1) throw new SettingsError("交接单文件版本无法识别");
  const list = record.handoffs;
  if (!Array.isArray(list)) throw new SettingsError("交接单文件格式不对");
  if (list.length > SHEET_LIMIT) throw new SettingsError("交接单过多");
  const byId = new Map<string, HandoffSheet>();
  for (const item of list) {
    const sheet = parseSheet(item);
    byId.set(sheet.id, sheet);
  }
  return [...byId.values()].map((item) => presentHandoff(item));
}

export class HandoffBook {
  private items: HandoffSheet[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  list(): HandoffSheet[] {
    return this.items.map((item) => presentHandoff(item));
  }

  get(id: string): HandoffSheet | null {
    const found = this.items.find((item) => item.id === id);
    return found ? presentHandoff(found) : null;
  }

  replaceAll(sheets: readonly HandoffSheet[]): void {
    this.items = sheets.map((item) => presentHandoff(item));
  }

  materialize(scenario: string): HandoffSheet {
    if (!isHandoffScenario(scenario)) throw new SettingsError("没有这个交接样例");
    return this.upsert(createHandoffSample(scenario, this.now().toISOString()));
  }

  updateImplementation(id: string, input: unknown): HandoffSheet {
    const current = this.require(id);
    const record = asRecord(input, "交接单");
    const questions = parseQuestions(record.questions);
    const kept = new Set(questions.map((question) => question.id));
    const review = current.review ? dropMissingOpinions(current.review, kept) : null;
    return this.upsert({
      ...current,
      scenario: current.scenario,
      title: cleanLine(record.title ?? current.title, "标题", TITLE_MAX),
      agent: cleanLine(record.agent, "实现方", AGENT_MAX),
      taskId: cleanLine(record.taskId, "来源任务", TASK_MAX),
      requirements: cleanBlock(record.requirements, "原始需求", BLOCK_MAX),
      acceptance: cleanBlock(record.acceptance, "验收标准", BLOCK_MAX),
      conclusions: cleanBlock(record.conclusions, "实现结论", BLOCK_MAX),
      commitRef: cleanLine(record.commitRef, "提交", COMMIT_MAX),
      questions,
      review,
      writes: current.writes.filter((item) => kept.has(item.questionId)),
      origin: current.origin,
      updatedAt: this.now().toISOString(),
    });
  }

  recordReview(id: string, input: unknown): HandoffSheet {
    const current = this.require(id);
    const review = parseReview(input, current.questions);
    return this.upsert({ ...current, review, updatedAt: this.now().toISOString() });
  }

  setDisposition(id: string, questionId: string, input: unknown): HandoffSheet {
    const current = this.require(id);
    if (!current.review || current.review.status !== "recorded") {
      throw new SettingsError("评审没有完成，不能标记意见");
    }
    const key = cleanLine(questionId, "问题", 40);
    if (!current.review.opinions.some((item) => item.questionId === key)) {
      throw new SettingsError("没有这条评审意见");
    }
    const disposition = parseDisposition(asRecord(input, "评审意见").disposition);
    const review: HandoffReview = {
      ...current.review,
      opinions: current.review.opinions.map((item) => (item.questionId === key ? { ...item, disposition } : item)),
    };
    return this.upsert({ ...current, review, updatedAt: this.now().toISOString() });
  }

  findByDispatch(dispatchHandoffId: string): HandoffSheet | null {
    const id = sheetIdForDispatch(dispatchHandoffId);
    const found = this.items.find((item) => item.id === id || item.origin?.dispatchHandoffId === dispatchHandoffId);
    return found ? presentHandoff(found) : null;
  }

  previewFromDispatch(source: RunHandoffSource): HandoffRunView {
    const context = handoffRunContext(source);
    const existing = this.findByDispatch(source.collaboration.id);
    if (existing) return { handoff: existing, created: false, context, blocker: null };
    return { handoff: null, created: false, context, blocker: runHandoffBlocker(source) };
  }

  /** 已有这张单就原样返回。请求里的身份和分组不参与。 */
  openFromDispatch(source: RunHandoffSource): HandoffRunView {
    const context = handoffRunContext(source);
    const existing = this.findByDispatch(source.collaboration.id);
    if (existing) return { handoff: existing, created: false, context, blocker: null };
    const blocker = runHandoffBlocker(source);
    if (blocker) throw new SettingsError(blocker);
    const built = buildSheetFromDispatch(source, this.now().toISOString());
    const [sheet] = parseHandoffs({ version: 1, handoffs: [built] });
    if (!sheet) throw new SettingsError("交接单没有建成");
    return { handoff: this.upsert(sheet), created: true, context, blocker: null };
  }

  rememberWrite(id: string, questionId: string, submissionId: string, submittedAt?: string): HandoffSheet {
    const current = this.require(id);
    if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
    const key = cleanLine(questionId, "问题", 40);
    const write: HandoffWrite = {
      questionId: key,
      submissionId: submissionId.toLowerCase(),
      submittedAt: submittedAt ?? this.now().toISOString(),
    };
    const writes = [...current.writes.filter((item) => item.submissionId !== write.submissionId), write];
    return this.upsert({ ...current, writes, updatedAt: this.now().toISOString() });
  }

  private require(id: string): HandoffSheet {
    const found = this.items.find((item) => item.id === id);
    if (!found) throw new SettingsError("没有这张交接单");
    return presentHandoff(found);
  }

  private upsert(sheet: HandoffSheet): HandoffSheet {
    const next = presentHandoff(sheet);
    const index = this.items.findIndex((item) => item.id === next.id);
    if (index >= 0) this.items[index] = next;
    else {
      if (this.items.length >= SHEET_LIMIT) throw new SettingsError("交接单过多");
      this.items.push(next);
    }
    return presentHandoff(next);
  }
}

function composeMemoryBody(question: string, draft: HandoffMemoryDraft): string {
  const lines = [
    `待评审问题：${question}`,
    `最终决策：${draft.decision}`,
    `理由：${draft.reason}`,
    `适用范围：${draft.scope}`,
    `实现任务：${draft.implementationTask}`,
    `评审任务：${draft.reviewTask}`,
  ];
  if (draft.divergent) {
    lines.push(`实现依据：${draft.implementationEvidence}`, `评审依据：${draft.reviewEvidence}`, `最终选择：${draft.finalChoice}`);
  }
  return lines.join("\n");
}

function taskRef(agent: string, taskId: string): string {
  return `${agent}（${taskId}）`;
}

function findOpinion(review: HandoffReview, questionId: string): HandoffOpinion | null {
  return review.opinions.find((item) => item.questionId === questionId) ?? null;
}

function dropMissingOpinions(review: HandoffReview, kept: ReadonlySet<string>): HandoffReview {
  return { ...review, opinions: review.opinions.filter((item) => kept.has(item.questionId)) };
}

function agreeSample(at: string): HandoffSheet {
  return {
    id: HANDOFF_SAMPLE_IDS.agree,
    scenario: "agree",
    title: "样例：时间标注为北京时间",
    agent: "Cursor",
    taskId: "cursor-task-beijing-time",
    requirements: "新预览页上的时间使用 Asia/Shanghai，并在界面写明「北京时间」。这次不要把入口放进工作台主导航。",
    acceptance: "预览页能看到带「北京时间」的时间。工作台主导航没有「交接单」。",
    conclusions:
      "预览页用 Asia/Shanghai 显示时间，文案写明北京时间。入口是独立预览页，工作台主导航没有增加这项。",
    commitRef: "样例提交 a1b2c3d4e5f678901234567890abcdef12345678（不是仓库里的提交）",
    questions: [
      { id: "q-beijing", text: "时间是否标明北京时间？" },
      { id: "q-nav", text: "工作台主导航有没有被改动？" },
    ],
    review: {
      agent: "评审助手",
      taskId: "review-task-beijing-time",
      status: "recorded",
      failure: "",
      opinions: [
        {
          questionId: "q-beijing",
          conclusion: "一致。预览页的时间用 Asia/Shanghai，并写明北京时间。",
          evidence: "时间格式使用 Asia/Shanghai，界面文案带有北京时间。",
          remaining: "无",
          agrees: true,
          disposition: null,
        },
        {
          questionId: "q-nav",
          conclusion: "一致。这张交接单走独立预览页，工作台主导航没有增加入口。",
          evidence: "预览入口是独立页面。工作台目的地没有「交接单」。",
          remaining: "无",
          agrees: true,
          disposition: null,
        },
      ],
    },
    writes: [],
    origin: null,
    updatedAt: at,
  };
}

function divergeSample(at: string): HandoffSheet {
  return {
    id: HANDOFF_SAMPLE_IDS.diverge,
    scenario: "diverge",
    title: "样例：确认写入走哪条通道",
    agent: "Cursor",
    taskId: "cursor-task-receipt-reuse",
    requirements:
      "这是虚构分歧，用来验收对照页，不是本仓库的真实实现。采纳的结论若要写入记忆，应复用现有 add_memory 和写入回执，提交标识放在 source_description 开头。",
    acceptance: "样例模式下回执写明没有发送到 Graphiti。来源说明以 submission: 加 UUID 开头。没有第二套写入通道。",
    conclusions: "样例里的实现方声称：确认按钮会自己组装 add_memory 参数并直接发给 MCP，这样可以不经过本地回执。",
    commitRef: "样例提交 b2c3d4e5f678901234567890abcdef12345678a1（不是仓库里的提交）",
    questions: [{ id: "q-channel", text: "确认记忆时有没有新开写入通道？" }],
    review: {
      agent: "评审助手",
      taskId: "review-task-receipt-reuse",
      status: "recorded",
      failure: "",
      opinions: [
        {
          questionId: "q-channel",
          conclusion: "不同意直接组装 MCP 参数。确认必须走现有写入回执。",
          evidence:
            "现有写入由 submitMemory 调用 add_memory，并用 stampSourceDescription 把 submission: 放在 source_description 开头。",
          remaining: "要核对预览页没有第二套写入函数，也没有打开数据库文件。",
          agrees: false,
          disposition: null,
        },
      ],
    },
    writes: [],
    origin: null,
    updatedAt: at,
  };
}

function failedSample(at: string): HandoffSheet {
  return {
    id: HANDOFF_SAMPLE_IDS.failed,
    scenario: "failed",
    title: "样例：评审没有跑完",
    agent: "Cursor",
    taskId: "cursor-task-review-keep",
    requirements: "评审任务失败时，页面要显示失败，并保留实现方的交接单，方便下一位继续接力。",
    acceptance: "失败状态可见。原始需求、验收标准、实现结论、提交引用和待评审问题都还在。不能据此生成记忆草稿。",
    conclusions: "对照页在评审状态为失败时显示失败说明。实现栏仍可编辑，评审提示仍可复制。没有评审结论时不生成草稿。",
    commitRef: "样例提交 c3d4e5f678901234567890abcdef12345678abcd（不是仓库里的提交）",
    questions: [{ id: "q-keep", text: "评审失败后，实现结果还留在交接单上吗？" }],
    review: {
      agent: "评审助手",
      taskId: "review-task-keep-failed",
      status: "failed",
      failure: "样例：这轮评审没有跑完，没有逐条结论，也没有代码依据。实现结果仍留在交接单上，改完可以再复制评审提示。",
      opinions: [],
    },
    writes: [],
    origin: null,
    updatedAt: at,
  };
}

function parseSheet(value: unknown): HandoffSheet {
  const record = asRecord(value, "交接单");
  const id = cleanLine(record.id, "交接单", 80);
  if (!SHEET_ID.test(id)) throw new SettingsError("交接单编号不合法");
  const scenario = record.scenario === "agree" || record.scenario === "diverge" || record.scenario === "failed" || record.scenario === "custom"
    ? record.scenario
    : null;
  if (!scenario) throw new SettingsError("交接单场景不合法");
  const questions = parseQuestions(record.questions);
  const review = record.review == null ? null : parseReview(record.review, questions);
  return {
    id,
    scenario,
    title: cleanLine(record.title, "标题", TITLE_MAX),
    agent: cleanLine(record.agent, "实现方", AGENT_MAX),
    taskId: cleanLine(record.taskId, "来源任务", TASK_MAX),
    requirements: cleanBlock(record.requirements, "原始需求", BLOCK_MAX),
    acceptance: cleanBlock(record.acceptance, "验收标准", BLOCK_MAX),
    conclusions: cleanBlock(record.conclusions, "实现结论", BLOCK_MAX),
    commitRef: cleanLine(record.commitRef, "提交", COMMIT_MAX),
    questions,
    review,
    writes: parseWrites(record.writes),
    origin: record.origin == null ? null : parseOrigin(record.origin, id),
    updatedAt: cleanLine(record.updatedAt, "更新时间", 40),
  };
}

function parseQuestions(value: unknown): HandoffQuestion[] {
  if (!Array.isArray(value) || value.length === 0) throw new SettingsError("至少要有一个待评审问题");
  if (value.length > QUESTION_LIMIT) throw new SettingsError("待评审问题过多");
  const seen = new Set<string>();
  return value.map((item) => {
    const record = asRecord(item, "待评审问题");
    const id = cleanLine(record.id, "问题", 40);
    if (!QUESTION_ID.test(id)) throw new SettingsError("问题编号不合法");
    if (seen.has(id)) throw new SettingsError("问题编号重复");
    seen.add(id);
    return { id, text: cleanBlock(record.text, "待评审问题", QUESTION_MAX) };
  });
}

function parseReview(value: unknown, questions: readonly HandoffQuestion[]): HandoffReview {
  const record = asRecord(value, "评审");
  const status = record.status === "recorded" || record.status === "failed" ? record.status : null;
  if (!status) throw new SettingsError("评审状态不合法");
  const agent = cleanLine(record.agent, "评审方", AGENT_MAX);
  const taskId = cleanLine(record.taskId, "评审任务", TASK_MAX);
  if (status === "failed") {
    return { agent, taskId, status, failure: cleanBlock(record.failure, "失败说明", FAILURE_MAX), opinions: [] };
  }
  const opinions = parseOpinions(record.opinions, questions);
  return { agent, taskId, status, failure: "", opinions };
}

function parseOpinions(value: unknown, questions: readonly HandoffQuestion[]): HandoffOpinion[] {
  if (!Array.isArray(value)) throw new SettingsError("评审意见格式不对");
  const allowed = new Set(questions.map((question) => question.id));
  const seen = new Set<string>();
  return value.map((item) => {
    const record = asRecord(item, "评审意见");
    const questionId = cleanLine(record.questionId, "问题", 40);
    if (!allowed.has(questionId)) throw new SettingsError("评审意见对不上待评审问题");
    if (seen.has(questionId)) throw new SettingsError("同一问题有重复的评审意见");
    seen.add(questionId);
    if (typeof record.agrees !== "boolean") throw new SettingsError("要标明这条意见是否与实现一致");
    const disposition = record.disposition == null ? null : parseDisposition(record.disposition);
    return {
      questionId,
      conclusion: cleanBlock(record.conclusion, "结论", OPINION_MAX),
      evidence: cleanBlock(record.evidence, "代码依据", OPINION_MAX),
      remaining: cleanBlock(record.remaining, "剩余问题", OPINION_MAX),
      agrees: record.agrees,
      disposition,
    };
  });
}

function parseWrites(value: unknown): HandoffWrite[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new SettingsError("写入记录格式不对");
  return value.map((item) => {
    const record = asRecord(item, "写入记录");
    const submissionId = cleanLine(record.submissionId, "提交标识", 80);
    if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
    return {
      questionId: cleanLine(record.questionId, "问题", 40),
      submissionId: submissionId.toLowerCase(),
      submittedAt: cleanLine(record.submittedAt, "提交时间", 40),
    };
  });
}

function parseDisposition(value: unknown): HandoffDisposition {
  if (value === "adopt" || value === "recheck" || value === "defer") return value;
  throw new SettingsError("意见只能标成采纳、需复查或暂缓");
}

function presentReview(review: HandoffReview): HandoffReview {
  return {
    agent: review.agent,
    taskId: review.taskId,
    status: review.status,
    failure: review.failure,
    opinions: review.opinions.map((item) => ({
      questionId: item.questionId,
      conclusion: item.conclusion,
      evidence: item.evidence,
      remaining: item.remaining,
      agrees: item.agrees,
      disposition: item.disposition,
    })),
  };
}

function cleanBlock(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new SettingsError(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) throw new SettingsError(`${field} 不能是空的`);
  if (trimmed.length > max) throw new SettingsError(`${field} 过长`);
  assertClean(trimmed, field);
  return trimmed;
}

function cleanLine(value: unknown, field: string, max: number): string {
  const text = cleanBlock(value, field, max);
  if (/[\r\n]/.test(text)) throw new SettingsError(`${field} 不能包含换行`);
  return text;
}

function assertClean(value: string, field: string): void {
  if (redact(value) !== value) throw new SettingsError(`${field} 看起来像密钥，已拒绝保存`);
}

function orFallback(value: unknown, fallback: string): unknown {
  if (value == null) return clip(fallback, DRAFT_MAX);
  return value;
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SettingsError(`${field} 必须是对象`);
  return value as Record<string, unknown>;
}

export function sheetIdForDispatch(dispatchHandoffId: string): string {
  const id = `dh-${dispatchHandoffId.trim().toLowerCase()}`;
  if (!SHEET_ID.test(id)) throw new SettingsError("这份交接的编号不能用来建立交接单");
  return id;
}

export function runHandoffBlocker(source: RunHandoffSource): string | null {
  const draft = source.collaboration.draft;
  const implementation = source.collaboration.implementation;
  if (!implementation?.botId || !implementation.taskId) {
    return "实现任务还没有编号。先完成派单，再打开交接单。";
  }
  if (!draft.projectId.trim()) return "草稿没有项目编号，同名项目无法分开。";
  if (!draft.groupId.trim()) return "草稿没有固定分组，不能建立交接单。";
  if (!draft.goal.trim()) return "任务目标是空的，不能建立交接单。";
  const inGroup = draft.facts.filter((fact) => fact.groupId === draft.groupId);
  if (draft.facts.length === 0) return "还没有已复核引用。先在项目里勾选事实并复核，再打开交接单。";
  if (inGroup.length === 0) return "已复核引用和草稿分组对不上，没有建立交接单。";
  if (reviewedCitations(draft).length === 0) return "已复核引用是空的，或看起来像密钥，没有建立交接单。";
  return null;
}

export function handoffRunContext(source: RunHandoffSource): HandoffRunContext {
  const { run, collaboration } = source;
  const implementation = collaboration.implementation
    ? {
        botId: collaboration.implementation.botId,
        botName: collaboration.implementation.botName,
        taskId: collaboration.implementation.taskId,
      }
    : null;
  const review = collaboration.review
    ? { botId: collaboration.review.botId, botName: collaboration.review.botName, taskId: collaboration.review.taskId }
    : null;
  const needsApproval = run.needsApproval || run.status === "needsYou";
  const sourceTask = [
    implementation ? `实现 ${implementation.botId} / ${implementation.taskId}` : "实现任务还没有编号",
    review ? `评审 ${review.botId} / ${review.taskId}` : "评审任务还没有编号",
  ].join("；");
  return {
    runId: run.id,
    role: run.role,
    roleLabel: run.role === "review" ? "评审" : "实现",
    phase: run.status,
    phaseLabel: DISPATCH_STATUS_LABEL[run.status],
    needsApproval,
    approvalNote: needsApproval ? DISPATCH_APPROVAL_NOTE : null,
    draftId: collaboration.draft.id,
    projectId: collaboration.draft.projectId,
    projectName: collaboration.draft.projectName,
    groupId: collaboration.draft.groupId,
    goal: collaboration.draft.goal,
    implementation,
    review,
    sourceTask,
    citations: reviewedCitations(collaboration.draft),
  };
}

function reviewedCitations(draft: TaskDraftSnapshot): HandoffCitation[] {
  return draft.facts.flatMap((fact) => {
    if (fact.groupId !== draft.groupId) return [];
    const text = clipClean(fact.fact, QUESTION_MAX);
    const name = clipClean(fact.name, 80) || "关系";
    const uuid = clipClean(fact.uuid, 80);
    if (!text || !uuid) return [];
    const episodes = fact.episodes.flatMap((episode) => {
      const next = clipClean(oneLine(episode), 80);
      return next ? [next] : [];
    }).slice(0, 8);
    return [
      {
        uuid,
        fact: text,
        name,
        groupId: draft.groupId,
        historical: fact.historical,
        temporal: fact.temporal,
        episodes,
      },
    ];
  });
}

function buildSheetFromDispatch(source: RunHandoffSource, at: string): HandoffSheet {
  const draft = source.collaboration.draft;
  const implementation = source.collaboration.implementation;
  if (!implementation) throw new SettingsError("实现任务还没有编号。先完成派单，再打开交接单。");
  const citations = reviewedCitations(draft);
  const reviewRef = source.collaboration.review;
  const stageRun = source.run;
  const projectName = clip(oneLine(draft.projectName) || "未命名项目", TITLE_MAX);
  const conclusions =
    source.collaboration.implementationConclusion.trim() ||
    `实现任务 ${implementation.botId} / ${implementation.taskId} 还没有结论。当前阶段：${DISPATCH_STATUS_LABEL[source.implementRun?.status ?? stageRun.status]}。`;
  const acceptance = draft.acceptance.trim() || `按分组 ${draft.groupId} 里已复核的引用验收。`;
  const question = clip(questionText(draft.goal, citations), QUESTION_MAX);
  return {
    id: sheetIdForDispatch(source.collaboration.id),
    scenario: "custom",
    title: clip(oneLine(`${projectName} · ${draft.groupId}`), TITLE_MAX),
    agent: clip(oneLine(implementation.botName || implementation.botId), AGENT_MAX),
    taskId: clip(oneLine(implementation.taskId), TASK_MAX),
    requirements: clip(draft.goal.trim(), BLOCK_MAX),
    acceptance: clip(acceptance, BLOCK_MAX),
    conclusions: clip(conclusions.trim(), BLOCK_MAX),
    commitRef: clip(
      oneLine(`来自实现任务 ${implementation.botId} / ${implementation.taskId}，分组 ${draft.groupId}`),
      COMMIT_MAX,
    ),
    questions: [{ id: "q-citations", text: question }],
    review: reviewOf(source, citations),
    writes: [],
    origin: {
      dispatchHandoffId: source.collaboration.id,
      openedFromRunId: source.run.id,
      draftId: draft.id,
      projectId: draft.projectId,
      projectName,
      groupId: draft.groupId,
      stage: stageRun.status,
      role: stageRun.role,
      implementation: {
        botId: clip(oneLine(implementation.botId), AGENT_MAX),
        botName: clip(oneLine(implementation.botName || implementation.botId), AGENT_MAX),
        taskId: clip(oneLine(implementation.taskId), TASK_MAX),
      },
      review: reviewRef
        ? {
            botId: clip(oneLine(reviewRef.botId), AGENT_MAX),
            botName: clip(oneLine(reviewRef.botName || reviewRef.botId), AGENT_MAX),
            taskId: clip(oneLine(reviewRef.taskId), TASK_MAX),
          }
        : null,
      citations,
    },
    updatedAt: at,
  };
}

function reviewOf(source: RunHandoffSource, citations: readonly HandoffCitation[]): HandoffReview | null {
  const review = source.collaboration.review;
  const failure = source.collaboration.reviewFailure?.trim() ?? "";
  if (failure) {
    return {
      agent: clip(oneLine(review?.botName || review?.botId || "评审"), AGENT_MAX) || "评审",
      taskId: clip(oneLine(review?.taskId || source.reviewRun?.taskId || "review-missing"), TASK_MAX),
      status: "failed",
      failure: clip(failure, FAILURE_MAX),
      opinions: [],
    };
  }
  const conclusion = source.collaboration.reviewConclusion.trim();
  if (!review || !conclusion || source.reviewRun?.status !== "done") return null;
  const evidence = clip(
    `代码依据来自评审任务 ${review.botId} / ${review.taskId}，分组 ${source.collaboration.draft.groupId}。引用 ${citations.map((item) => item.uuid).join("、")}。`,
    OPINION_MAX,
  );
  return {
    agent: clip(oneLine(review.botName || review.botId), AGENT_MAX) || "评审",
    taskId: clip(oneLine(review.taskId), TASK_MAX),
    status: "recorded",
    failure: "",
    opinions: [
      {
        questionId: "q-citations",
        conclusion: clip(conclusion, OPINION_MAX),
        evidence,
        remaining: "无",
        agrees: !/不同意|不一致/.test(conclusion),
        disposition: null,
      },
    ],
  };
}

function questionText(goal: string, citations: readonly HandoffCitation[]): string {
  const lines = [
    `目标「${oneLine(goal)}」是否被下面这些已复核引用支持？`,
    ...citations.map((item) => `${item.historical ? "历史背景" : "当前"} ${item.uuid} ${oneLine(item.fact)}`),
  ];
  return lines.join("\n");
}

function presentOrigin(origin: HandoffOrigin): HandoffOrigin {
  return {
    dispatchHandoffId: origin.dispatchHandoffId,
    openedFromRunId: origin.openedFromRunId,
    draftId: origin.draftId,
    projectId: origin.projectId,
    projectName: origin.projectName,
    groupId: origin.groupId,
    stage: origin.stage,
    role: origin.role,
    implementation: { ...origin.implementation },
    review: origin.review ? { ...origin.review } : null,
    citations: origin.citations.map((item) => ({ ...item, episodes: [...item.episodes] })),
  };
}

function parseOrigin(value: unknown, sheetId: string): HandoffOrigin {
  const record = asRecord(value, "交接来源");
  const dispatchHandoffId = cleanLine(record.dispatchHandoffId, "派单交接", 80);
  if (sheetIdForDispatch(dispatchHandoffId) !== sheetId) throw new SettingsError("交接单和派单对不上");
  const role = record.role === "review" || record.role === "implement" ? record.role : null;
  if (!role) throw new SettingsError("交接来源的角色无法识别");
  const stage = typeof record.stage === "string" ? record.stage : "";
  if (!isDispatchPhase(stage)) throw new SettingsError("交接来源的阶段无法识别");
  const citations = parseCitations(record.citations, cleanLine(record.groupId, "分组", 128));
  return {
    dispatchHandoffId,
    openedFromRunId: cleanLine(record.openedFromRunId, "来源派单", 80),
    draftId: cleanLine(record.draftId, "草稿", 80),
    projectId: cleanLine(record.projectId, "项目", 80),
    projectName: cleanLine(record.projectName, "项目名称", 80),
    groupId: cleanLine(record.groupId, "分组", 128),
    stage,
    role,
    implementation: parseParty(record.implementation, "实现任务"),
    review: record.review == null ? null : parseParty(record.review, "评审任务"),
    citations,
  };
}

function parseParty(value: unknown, field: string): { botId: string; botName: string; taskId: string } {
  const record = asRecord(value, field);
  return {
    botId: cleanLine(record.botId, `${field} Bot`, 80),
    botName: cleanLine(record.botName, `${field}名称`, 80),
    taskId: cleanLine(record.taskId, `${field}编号`, TASK_MAX),
  };
}

function parseCitations(value: unknown, groupId: string): HandoffCitation[] {
  if (!Array.isArray(value) || value.length === 0) throw new SettingsError("交接来源缺少已复核引用");
  return value.map((item) => {
    const record = asRecord(item, "已复核引用");
    const temporal = record.temporal === "pending" || record.temporal === "current" || record.temporal === "expired" ? record.temporal : null;
    if (!temporal) throw new SettingsError("引用的时间状态无法识别");
    const factGroup = cleanLine(record.groupId, "引用分组", 128);
    if (factGroup !== groupId) throw new SettingsError("已复核引用和草稿分组对不上");
    const episodes = Array.isArray(record.episodes) ? record.episodes.map((episode) => cleanLine(episode, "来源", 80)).slice(0, 8) : [];
    return {
      uuid: cleanLine(record.uuid, "引用", 80),
      fact: cleanBlock(record.fact, "引用正文", QUESTION_MAX),
      name: cleanLine(record.name, "关系", 80),
      groupId: factGroup,
      historical: record.historical === true,
      temporal,
      episodes,
    };
  });
}

function isDispatchPhase(value: string): value is DispatchPhase {
  return value === "launching" || value === "waiting" || value === "working" || value === "needsYou" || value === "done" || value === "failed" || value === "stopped";
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function clipClean(value: string, max: number): string {
  const trimmed = value.trim();
  if (!trimmed || redact(trimmed) !== trimmed) return "";
  const clipped = trimmed.length > max ? trimmed.slice(0, max) : trimmed;
  return redact(clipped) === clipped ? clipped : "";
}
