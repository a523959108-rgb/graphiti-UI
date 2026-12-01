import type { Hono } from "hono";
import {
  CHECK_SUBMISSION_LABEL,
  DISPATCH_APPROVAL_NOTE,
  DISPATCH_GAP_TASK_PREP,
  DISPATCH_RETRIEVAL_QUERY,
  DISPATCH_REVIEW_FAIL_MARK,
  DISPATCH_SAMPLE_DRAFT,
  EPISODE_READ_LIMIT,
  McpCallError,
  SettingsError,
  assertLaunchTarget,
  buildAdoptedMemory,
  buildEpisodeQuery,
  buildImplementMessage,
  buildReviewMessage,
  isSubmitTimeout,
  parseApproval,
  parseThreadLaunch,
  parseThreadSummary,
  parseThreadWait,
  parseWorkerCapabilities,
  presentDispatchRun,
  presentReceipt,
  redact,
  stripSensitive,
  type AdoptedMemory,
  type DispatchHandoff,
  type DispatchRun,
  type DispatchTarget,
  type MemoryEpisode,
  type TaskDraftSnapshot,
  type WorkerCapabilities,
} from "@graphiti-ui/domain";
import { loadCitationReport } from "./citationRequest.js";
import type { CodyncCaller } from "./codyncClient.js";
import { CodyncUnavailable } from "./codyncClient.js";
import type { DispatchStore } from "./dispatchStore.js";
import { queryFacts } from "./factQuery.js";
import type { MemoryReceiptDeps } from "./memoryReceipt.js";
import { submitMemory } from "./memoryReceipt.js";
import type { RetrievalStore } from "./retrievalStore.js";

export interface DispatchRouteDeps extends MemoryReceiptDeps {
  dispatch: DispatchStore;
  codyncFor: (mode: "sample" | "live") => CodyncCaller;
  readTaskDrafts: () => Promise<{ drafts: TaskDraftSnapshot[] | null; gap: string | null }>;
  retrievalTests: RetrievalStore;
}

export function mountDispatchRoutes(app: Hono, deps: DispatchRouteDeps): void {
  const launches = createLaunchGate();
  app.get("/api/dispatch", async (c) => {
    const view = await loadBoard(deps);
    return c.json(stripSensitive(view));
  });

  app.post("/api/dispatch/launch", async (c) => {
    const body = await readObject(c);
    return respond(c, () => launch(deps, body, "implement", launches));
  });

  app.post("/api/dispatch/runs/:id/launch", async (c) => {
    const run = deps.dispatch.book.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "没有这条派单" }, 404);
    return respond(c, () => relaunch(deps, run, launches));
  });

  app.post("/api/dispatch/runs/:id/wait", async (c) => {
    const run = deps.dispatch.book.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "没有这条派单" }, 404);
    return respond(c, () => waitRun(deps, run));
  });

  app.post("/api/dispatch/handoffs/:id/review", async (c) => {
    const body = await readObject(c);
    return respond(c, () => launch(deps, { ...body, handoffId: c.req.param("id") }, "review", launches));
  });

  const adoptions = new Map<string, Promise<Awaited<ReturnType<typeof adopt>>>>();
  app.post("/api/dispatch/handoffs/:id/adopt", async (c) => {
    const id = c.req.param("id");
    const body = await readObject(c);
    return respond(c, async () => {
      const pending = adoptions.get(id);
      const run = () => adopt(deps, id, body);
      const attempt = pending ? pending.then(run, run) : run();
      adoptions.set(id, attempt);
      try {
        return await attempt;
      } finally {
        if (adoptions.get(id) === attempt) adoptions.delete(id);
      }
    });
  });
}

async function loadBoard(deps: DispatchRouteDeps) {
  const mode = deps.settings.current.mode;
  const caller = deps.codyncFor(mode);
  const loaded = await deps.readTaskDrafts();
  const drafts = loaded.drafts && loaded.drafts.length > 0 ? loaded.drafts : [DISPATCH_SAMPLE_DRAFT];
  const gaps: string[] = [];
  if (!loaded.drafts || loaded.drafts.length === 0) gaps.unshift(loaded.gap ?? DISPATCH_GAP_TASK_PREP);
  let capabilities: WorkerCapabilities | null = null;
  let connected = false;
  let capabilityDetail = "";
  let message = "Codync 未连接";
  try {
    capabilities = parseWorkerCapabilities(await caller.capabilities());
    connected = true;
    message = caller.transport === "sample" ? "样例 Codync，没有连接本机进程" : "Codync 已连接";
    if (!capabilities.levelKnown) {
      capabilityDetail = "worker_capabilities 没有返回当前授权级别，派单能力未知。";
    }
  } catch (error) {
    capabilities = null;
    if (error instanceof SettingsError) {
      connected = true;
      capabilityDetail = `worker_capabilities 的能力无法识别：${error.message}`;
      message = capabilityDetail;
    } else if (mode === "sample") {
      throw error;
    } else {
      connected = false;
      message = "Codync 未连接";
    }
  }
  return {
    mode,
    transport: caller.transport,
    connected,
    message,
    capabilityDetail,
    draftSource: loaded.drafts && loaded.drafts.length > 0 ? "task-prep" : "contract-sample",
    gaps,
    approvalNote: DISPATCH_APPROVAL_NOTE,
    capabilities,
    drafts,
    runs: deps.dispatch.book.listRuns().map(presentDispatchRun),
    handoffs: deps.dispatch.book.listHandoffs(),
  };
}

async function launch(deps: DispatchRouteDeps, body: Record<string, unknown>, role: "implement" | "review", launches: LaunchGate) {
  const mode = deps.settings.current.mode;
  const caller = deps.codyncFor(mode);
  const capabilities = await readCapabilities(caller, mode);
  const drafts = await draftsOf(deps);
  const clientRequestId = textField(body, "clientRequestId") || crypto.randomUUID();
  const approval = parseApproval(body.approval);
  if (role === "implement") {
    const draft = drafts.find((item) => item.id === textField(body, "draftId"));
    if (!draft) throw new SettingsError("没有这份草稿");
    await assertDispatchCitations(deps, draft);
    const target = targetFrom(capabilities, body, draft.botId, draft.botName, draft.folder, approval);
    assertLaunchTarget(capabilities, target);
    const opened = deps.dispatch.book.openImplement({
      draft,
      target,
      clientRequestId,
      fresh: body.fresh === true,
    });
    await deps.dispatch.save();
    return launches.share(opened.run.clientRequestId, () =>
      sendLaunch(deps, caller, opened.run, opened.handoff, buildImplementMessage(opened.handoff.draft)),
    );
  }
  const handoff = deps.dispatch.book.getHandoff(textField(body, "handoffId"));
  if (!handoff) throw new SettingsError("没有这份交接");
  await assertDispatchCitations(deps, handoff.draft);
  const target = targetFrom(capabilities, body, "", "", handoff.draft.folder, approval);
  assertLaunchTarget(capabilities, target);
  const opened = deps.dispatch.book.openReview({ handoffId: handoff.id, target, clientRequestId });
  await deps.dispatch.save();
  const implementation = opened.handoff.implementation;
  if (!implementation) throw new SettingsError("实现任务还没完成，不能发起评审");
  const simulateFailure = mode === "sample" && body.simulateFailure === true;
  const message = buildReviewMessage({
    draft: opened.handoff.draft,
    implementationConclusion: opened.handoff.implementationConclusion,
    botId: implementation.botId,
    taskId: implementation.taskId,
    simulateFailure,
  });
  if (simulateFailure && !message.includes(DISPATCH_REVIEW_FAIL_MARK)) {
    throw new SettingsError("样例失败标记没有写进评审说明");
  }
  return launches.share(opened.run.clientRequestId, () => sendLaunch(deps, caller, opened.run, opened.handoff, message));
}

async function relaunch(deps: DispatchRouteDeps, run: DispatchRun, launches: LaunchGate) {
  const mode = deps.settings.current.mode;
  const caller = deps.codyncFor(mode);
  const handoff = deps.dispatch.book.getHandoff(run.handoffId);
  if (!handoff) throw new SettingsError("没有这份交接");
  if (!run.taskId) await assertDispatchCitations(deps, handoff.draft);
  const message =
    run.role === "review"
      ? buildReviewMessage({
          draft: handoff.draft,
          implementationConclusion: handoff.implementationConclusion,
          botId: handoff.implementation?.botId ?? run.target.botId,
          taskId: handoff.implementation?.taskId ?? "",
          simulateFailure: false,
        })
      : buildImplementMessage(handoff.draft);
  return launches.share(run.clientRequestId, () => sendLaunch(deps, caller, run, handoff, message));
}

async function sendLaunch(
  deps: DispatchRouteDeps,
  caller: CodyncCaller,
  run: DispatchRun,
  handoff: DispatchHandoff,
  message: string,
) {
  const current = deps.dispatch.book.getRun(run.id) ?? run;
  const currentHandoff = deps.dispatch.book.getHandoff(current.handoffId) ?? handoff;
  if (current.taskId) {
    return { status: 200 as const, payload: payloadOf(deps, current, currentHandoff) };
  }
  try {
    const raw = await caller.launch({
      message,
      botId: current.target.botId,
      folder: current.target.folder,
      approval: current.target.approval,
      clientRequestId: current.clientRequestId,
    });
    const launched = parseThreadLaunch(raw);
    const saved = deps.dispatch.book.markLaunched(current.id, launched);
    await deps.dispatch.save();
    deps.logs.push("派单", true, `${saved.role} ${saved.taskId ?? ""}`);
    const nextHandoff = deps.dispatch.book.getHandoff(saved.handoffId) ?? handoff;
    return { status: 200 as const, payload: payloadOf(deps, saved, nextHandoff) };
  } catch (error) {
    if (isSubmitTimeout(error)) {
      const saved = deps.dispatch.book.markTimeout(current.id, "派单超时，尚未确认是否创建。再次派单会沿用同一个 clientRequestId。");
      await deps.dispatch.save();
      deps.logs.push("派单", false, "超时，沿用同一个 clientRequestId");
      const nextHandoff = deps.dispatch.book.getHandoff(saved.handoffId) ?? currentHandoff;
      return {
        status: 504 as const,
        payload: {
          ...payloadOf(deps, saved, nextHandoff),
          error: saved.lastError,
          unconfirmed: true,
        },
      };
    }
    if (error instanceof CodyncUnavailable || (caller.transport !== "sample" && isDisconnect(error))) {
      throw new CodyncUnavailable();
    }
    const saved = deps.dispatch.book.markRejected(current.id, redact(error instanceof Error ? error.message : "派单被拒绝"));
    await deps.dispatch.save();
    throw error instanceof Error ? error : new SettingsError(saved.lastError ?? "派单被拒绝");
  }
}

async function waitRun(deps: DispatchRouteDeps, run: DispatchRun) {
  if (!run.taskId) throw new SettingsError("派单还没有任务编号，请沿用同一次派单再试");
  const mode = deps.settings.current.mode;
  const caller = deps.codyncFor(mode);
  let raw: unknown;
  try {
    raw = await caller.wait(run.target.botId, run.taskId, 0);
  } catch (error) {
    if (caller.transport !== "sample") throw new CodyncUnavailable();
    throw error;
  }
  const view = parseThreadWait(raw);
  let saved = deps.dispatch.book.applyWait(run.id, view);
  if (view.status === "done" || view.status === "failed") {
    const summary = parseThreadSummary(await caller.read(saved.target.botId, saved.taskId ?? run.taskId));
    saved = deps.dispatch.book.applyRead(saved.id, summary).run;
  }
  await deps.dispatch.save();
  const handoff = deps.dispatch.book.getHandoff(saved.handoffId);
  deps.logs.push("跟踪", view.status !== "failed", `${saved.taskId ?? ""} ${view.status}`);
  return {
    status: 200 as const,
    payload: {
      ...payloadOf(deps, saved, handoff),
      approvalNote: saved.needsApproval ? DISPATCH_APPROVAL_NOTE : null,
    },
  };
}

async function adopt(
  deps: DispatchRouteDeps,
  handoffId: string,
  body: Record<string, unknown>,
): Promise<{ status: 200 | 504; payload: Record<string, unknown> }> {
  const existing = deps.dispatch.book.getHandoff(handoffId);
  if (!existing) throw new SettingsError("没有这份交接");
  const previous = existing.adopted;
  if (!previous) {
    if (!existing.reviewRunId) throw new SettingsError("还没有评审");
    const reviewRun = deps.dispatch.book.getRun(existing.reviewRunId);
    if (!reviewRun || !["done", "failed", "stopped"].includes(reviewRun.status)) {
      throw new SettingsError("评审还没结束");
    }
  }
  const decision = previous ?? {
    decision: textField(body, "decision"),
    rationale: textField(body, "rationale"),
    scope: textField(body, "scope"),
  };
  const memory = buildAdoptedMemory({
    ...decision,
    implementation: existing.implementation,
    review: existing.review,
  });
  const submissionId = previous?.submissionId ?? existing.reservedSubmissionId ?? crypto.randomUUID();
  const groupId = existing.draft.groupId;
  let writeMessage: string | null = null;
  let attempted = false;

  if (!previous) {
    deps.dispatch.book.recordAdopted(handoffId, {
      ...decision,
      submissionId,
      receiptStatus: "unconfirmed",
      retrievalCaseId: null,
      retrievalOutcome: null,
      factUuid: null,
    });
    try {
      await deps.dispatch.save();
    } catch (error) {
      deps.dispatch.book.resetUnsentAdoption(handoffId, submissionId, existing.reservedSubmissionId);
      throw error;
    }
    if (!existing.reservedSubmissionId) {
      attempted = true;
      try {
        const submitted = await submitMemory(deps, {
          name: memory.name,
          body: memory.body,
          groupId,
          source: "text",
          sourceDescription: memory.sourceDescription,
        }, { submissionId });
        if (submitted.status === 200 && typeof submitted.payload.message === "string") {
          writeMessage = submitted.payload.message;
        }
      } catch (error) {
        deps.logs.push("回写", false, redact(error instanceof Error ? error.message : "请求失败"));
      }
    }
  }

  let receipt = deps.receipts.book.get(submissionId);
  if (!receipt) {
    receipt = await deps.receipts.record({
      submissionId,
      name: memory.name,
      body: memory.body,
      groupId,
      source: "text",
      sourceDescription: memory.sourceDescription,
      status: "unconfirmed",
      kind: "write",
      original: null,
      mode: deps.settings.current.mode,
    });
  }
  if (receipt.status !== "matched") {
    try {
      const episodes = await loadEpisodes(deps, groupId);
      receipt = (await deps.receipts.reconcile(submissionId, episodes)).receipt;
    } catch (error) {
      deps.logs.push("核对回执", false, redact(error instanceof Error ? error.message : "请求失败"));
    }
  }
  const unconfirmed = receipt.status === "unconfirmed";
  const checked = !unconfirmed && !previous?.retrievalCaseId
    ? await verifyRetrieval(deps, groupId, memory.body)
    : null;
  const retrieval = checked ?? previous ?? { caseId: null, outcome: null, factUuid: null, rank: null };
  const result: Pick<AdoptedMemory, "receiptStatus" | "retrievalCaseId" | "retrievalOutcome" | "factUuid"> = {
    receiptStatus: receipt.status,
    retrievalCaseId: checked?.caseId ?? previous?.retrievalCaseId ?? null,
    retrievalOutcome: checked?.outcome ?? previous?.retrievalOutcome ?? null,
    factUuid: checked?.factUuid ?? previous?.factUuid ?? null,
  };
  const handoff = deps.dispatch.book.updateAdoption(handoffId, submissionId, result);
  await deps.dispatch.save();
  if (!previous) deps.logs.push("回写", checked?.outcome === "hit", `${groupId} ${receipt.status}`);
  const message = unconfirmed
    ? `尚未确认是否入队。请使用「${CHECK_SUBMISSION_LABEL}」核对原回执，本控制台不会自动重新提交。`
    : writeMessage ?? (attempted || !previous ? "已按原来的提交标识找到对应片段，没有再次写入。" : "已核对原回执。");
  return {
    status: unconfirmed ? 504 : 200,
    payload: {
      duplicate: Boolean(previous),
      resubmitted: false,
      handoff,
      receipt: presentReceipt(receipt),
      retrieval,
      queued: receipt.status === "queued",
      unconfirmed,
      message,
      ...(unconfirmed ? { error: message, checkHint: CHECK_SUBMISSION_LABEL } : {}),
    },
  };
}

async function assertDispatchCitations(deps: DispatchRouteDeps, draft: TaskDraftSnapshot): Promise<void> {
  const snapshots = draft.facts
    .filter((fact) => !fact.historical)
    .map((fact) => ({
      groupId: fact.groupId,
      factUuid: fact.uuid,
      fact: fact.fact,
      name: fact.name,
      validAt: fact.validAt,
      invalidAt: fact.invalidAt,
      episodeUuids: [...fact.episodes],
      historicalBackground: false,
    }));
  if (snapshots.length === 0) return;
  const report = await loadCitationReport({
    mode: deps.settings.current.mode,
    sample: deps.sample,
    callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
    snapshots,
    now: deps.now(),
  });
  const expired = report.items.filter((item) => item.bucket === "expired");
  if (expired.length === 0) return;
  throw new SettingsError(`引用 ${expired.map((item) => item.factUuid).join("、")} 已失效，不能派单`);
}

function adoptedOutcome(value: string | null | undefined): "hit" | "miss" | "failed" {
  if (value === "hit" || value === "failed") return value;
  return "miss";
}

async function verifyRetrieval(deps: DispatchRouteDeps, groupId: string, body: string) {
  const decisionLine = body.split("\n").find((line) => line.startsWith("最终决策：")) ?? "";
  const needle = decisionLine.replace(/^最终决策：/, "").trim().slice(0, 80);
  try {
    const facts = await queryFacts({
      mode: deps.settings.current.mode,
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      query: DISPATCH_RETRIEVAL_QUERY,
      groupId,
      limit: 10,
    });
    const found = [...facts].reverse().find((fact) => (needle && fact.fact.includes(needle)) || fact.fact.includes(DISPATCH_RETRIEVAL_QUERY));
    if (!found?.uuid) return { caseId: null, outcome: "miss" as const, factUuid: null, rank: null };
    const saved = await deps.retrievalTests.expectFact({
      query: DISPATCH_RETRIEVAL_QUERY,
      groupId,
      topK: 10,
      uuid: found.uuid,
      fact: found.fact,
      name: found.name,
    });
    const rerun = await queryFacts({
      mode: deps.settings.current.mode,
      sample: deps.sample,
      callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
      query: DISPATCH_RETRIEVAL_QUERY,
      groupId,
      limit: saved.topK,
    });
    const finished = await deps.retrievalTests.succeed(saved.id, rerun);
    const expectation = finished.expectations.find((item) => item.uuid === found.uuid);
    return {
      caseId: finished.id,
      outcome: adoptedOutcome(expectation?.outcome),
      factUuid: found.uuid,
      rank: expectation?.rank ?? null,
    };
  } catch (error) {
    return {
      caseId: null,
      outcome: "failed" as const,
      factUuid: null,
      rank: null,
      error: redact(error instanceof Error ? error.message : "检索失败"),
    };
  }
}

async function loadEpisodes(deps: DispatchRouteDeps, groupId: string): Promise<MemoryEpisode[]> {
  if (deps.settings.current.mode === "sample") return deps.sample.episodesFor(groupId, EPISODE_READ_LIMIT);
  const payload = await deps.mcp.callTool("get_episodes", buildEpisodeQuery({ groupId, limit: EPISODE_READ_LIMIT }));
  const episodes = payload && typeof payload === "object" ? (payload as { episodes?: unknown }).episodes : null;
  return Array.isArray(episodes) ? (episodes as MemoryEpisode[]) : [];
}

async function readCapabilities(caller: CodyncCaller, mode: "sample" | "live"): Promise<WorkerCapabilities> {
  try {
    return parseWorkerCapabilities(await caller.capabilities());
  } catch (error) {
    if (error instanceof SettingsError || mode === "sample") throw error;
    throw new CodyncUnavailable();
  }
}

async function draftsOf(deps: DispatchRouteDeps): Promise<TaskDraftSnapshot[]> {
  const loaded = await deps.readTaskDrafts();
  return loaded.drafts && loaded.drafts.length > 0 ? loaded.drafts : [DISPATCH_SAMPLE_DRAFT];
}

function targetFrom(
  capabilities: WorkerCapabilities,
  body: Record<string, unknown>,
  fallbackBotId: string,
  fallbackBotName: string,
  fallbackFolder: string,
  approval: ReturnType<typeof parseApproval>,
): DispatchTarget {
  const botId = textField(body, "botId") || fallbackBotId;
  const bot = capabilities.bots.find((item) => item.botId === botId);
  const folder = textField(body, "folder") || fallbackFolder || bot?.folder || "";
  return {
    botId,
    botName: bot?.name || fallbackBotName || "无 Bot",
    folder,
    approval,
  };
}

function payloadOf(deps: DispatchRouteDeps, run: DispatchRun, handoff: DispatchHandoff | null) {
  const freshRun = deps.dispatch.book.getRun(run.id) ?? run;
  const freshHandoff = handoff ? deps.dispatch.book.getHandoff(handoff.id) ?? handoff : null;
  return {
    run: presentDispatchRun(freshRun),
    handoff: freshHandoff,
  };
}

interface LaunchGate {
  share<T>(key: string, work: () => Promise<T>): Promise<T>;
}

/** 同一个 clientRequestId 只允许一次进行中的 thread_launch，确认派单和超时重试共用这把锁。 */
function createLaunchGate(): LaunchGate {
  const inflight = new Map<string, Promise<unknown>>();
  return {
    share<T>(key: string, work: () => Promise<T>): Promise<T> {
      const pending = inflight.get(key);
      if (pending) return pending as Promise<T>;
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const attempt = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      inflight.set(key, attempt);
      work().then(resolve, reject).finally(() => {
        if (inflight.get(key) === attempt) inflight.delete(key);
      });
      return attempt;
    },
  };
}

function isDisconnect(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /ENOENT|ECONNREFUSED|Codync 未连接/.test(error.message);
}

async function respond(
  c: { json: (body: unknown, status?: 200 | 400 | 404 | 502 | 503 | 504) => Response },
  fn: () => Promise<{ status: 200 | 504; payload: Record<string, unknown> }>,
): Promise<Response> {
  try {
    const result = await fn();
    return c.json(stripSensitive(result.payload), result.status);
  } catch (error) {
    if (error instanceof CodyncUnavailable) return c.json({ error: "Codync 未连接" }, 503);
    if (error instanceof SettingsError) {
      const status = error.message.startsWith("没有") ? 404 : 400;
      return c.json({ error: error.message }, status);
    }
    if (error instanceof McpCallError) return c.json({ error: redact(error.message) }, 502);
    throw error;
  }
}

async function readObject(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}

function textField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}
