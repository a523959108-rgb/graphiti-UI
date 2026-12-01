import { describe, expect, it } from "vitest";
import {
  DISPATCH_APPROVAL_NOTE,
  DISPATCH_SAMPLE_DRAFT,
  DISPATCH_SAMPLE_FOLDER,
  DISPATCH_STATUS_LABEL,
  DispatchBook,
  SampleCodyncBoard,
  TASK_HISTORICAL_MARK,
  assertLaunchTarget,
  buildImplementMessage,
  buildReviewMessage,
  parseDispatchState,
  parseTaskDraftFile,
  parseThreadLaunch,
  parseThreadSummary,
  parseThreadWait,
  parseWorkerCapabilities,
  sampleCapabilitiesPayload,
} from "./dispatch.js";
import { SettingsError } from "./errors.js";

const REQUEST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REVIEW_REQUEST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = new Date("2026-11-30T04:00:00.000Z");

describe("派单契约", () => {
  it("解析授权时丢掉令牌，并拒绝超出权限的审批方式", () => {
    const raw = sampleCapabilitiesPayload();
    const capabilities = parseWorkerCapabilities(raw);
    expect(JSON.stringify(capabilities)).not.toContain("cdy_mcp_sample_must_drop");
    expect(JSON.stringify(capabilities)).not.toContain("sk-samplemustdrop");
    expect(capabilities.bots.map((bot) => bot.name)).toEqual(["纸样 Cursor", "墨线 Codex"]);
    expect(capabilities.agents[0]?.signedIn).toBe(true);
    expect("loginProfiles" in (capabilities.agents[0] ?? {})).toBe(false);
    assertLaunchTarget(capabilities, {
      botId: "bot-cursor",
      botName: "纸样 Cursor",
      folder: "/Users/demo/paper-studio",
      approval: "auto",
    });
    expect(() =>
      assertLaunchTarget(capabilities, {
        botId: "bot-codex",
        botName: "墨线 Codex",
        folder: "/Users/demo/paper-studio",
        approval: "auto",
      }),
    ).toThrow(SettingsError);
    expect(() => assertLaunchTarget(capabilities, { botId: "bot-other", botName: "无", folder: "/tmp", approval: "ask" })).toThrow(
      /不在当前授权/,
    );
  });

  it("实现说明只包含勾选的三条事实，历史那条单独标出", () => {
    const message = buildImplementMessage(DISPATCH_SAMPLE_DRAFT);
    expect(message).toContain("11111111-1111-4111-8111-111111111111");
    expect(message).toContain("22222222-2222-4222-8222-222222222222");
    expect(message).toContain("33333333-3333-4333-8333-333333333333");
    expect(message.split(TASK_HISTORICAL_MARK)).toHaveLength(2);
    expect(message).toContain("去年冬季样衣放在底层。");
    expect(message).not.toContain("南窗的灯还亮着");
    expect(message).not.toContain("请评审");
  });

  it("同一个 clientRequestId 不会再开一条线程", () => {
    const board = new SampleCodyncBoard();
    const first = parseThreadLaunch(
      board.launch({
        message: buildImplementMessage(DISPATCH_SAMPLE_DRAFT),
        botId: "bot-cursor",
        folder: "/Users/demo/paper-studio",
        clientRequestId: REQUEST,
      }),
    );
    const second = parseThreadLaunch(
      board.launch({
        message: "另一段说明",
        botId: "bot-cursor",
        clientRequestId: REQUEST,
      }),
    );
    expect(second.replayed).toBe(true);
    expect(second.taskId).toBe(first.taskId);
    expect(JSON.stringify(board.launch({ message: "x", botId: "bot-cursor", clientRequestId: REQUEST }))).toContain(
      "cdy_mcp_sample_must_drop",
    );
    expect(JSON.stringify(second)).not.toContain("cdy_mcp");
  });

  it("跟踪会依次出现排队、执行、等待审批和完成，结论用 result 而不是更长的最后一句", () => {
    const board = new SampleCodyncBoard();
    const launched = parseThreadLaunch(
      board.launch({
        message: buildImplementMessage(DISPATCH_SAMPLE_DRAFT),
        botId: "bot-cursor",
        clientRequestId: REQUEST,
      }),
    );
    expect(launched.status).toBe("waiting");
    expect(DISPATCH_STATUS_LABEL[launched.status]).toBe("排队");
    const working = parseThreadWait(board.wait(launched.botId, launched.taskId));
    expect(working.status).toBe("working");
    const approval = parseThreadWait(board.wait(launched.botId, launched.taskId));
    expect(approval.status).toBe("needsYou");
    expect(approval.needsApproval).toBe(true);
    expect(DISPATCH_APPROVAL_NOTE).toContain("Codync");
    const done = parseThreadWait(board.wait(launched.botId, launched.taskId));
    expect(done.status).toBe("done");
    const summary = parseThreadSummary(board.read(launched.botId, launched.taskId));
    expect(summary.conclusion).toBe("冬季样衣应放在最上层，标签写着「冬」。");
    expect(summary.lastReply.startsWith(summary.conclusion)).toBe(true);
    expect(summary.lastReply).not.toBe(summary.conclusion);
    expect(JSON.stringify(summary)).not.toContain("sk-samplemustdrop");
  });

  it("评审可以换 Bot，失败时仍留着实现任务；快照能接着往下等", () => {
    const board = new SampleCodyncBoard();
    const launched = parseThreadLaunch(
      board.launch({ message: "实现冬季样衣", botId: "bot-cursor", clientRequestId: REQUEST }),
    );
    board.wait(launched.botId, launched.taskId);
    board.wait(launched.botId, launched.taskId);
    board.wait(launched.botId, launched.taskId);
    const summary = parseThreadSummary(board.read(launched.botId, launched.taskId));
    const book = new DispatchBook(() => NOW);
    const opened = book.openImplement({
      draft: DISPATCH_SAMPLE_DRAFT,
      target: { botId: "bot-cursor", botName: "纸样 Cursor", folder: "/Users/demo/paper-studio", approval: "ask" },
      clientRequestId: REQUEST,
    });
    book.markLaunched(opened.run.id, launched);
    book.applyRead(opened.run.id, summary);
    const reviewMessage = buildReviewMessage({
      draft: DISPATCH_SAMPLE_DRAFT,
      implementationConclusion: summary.conclusion,
      botId: launched.botId,
      taskId: launched.taskId,
      simulateFailure: true,
    });
    const reviewLaunch = parseThreadLaunch(
      board.launch({ message: reviewMessage, botId: "bot-codex", clientRequestId: REVIEW_REQUEST }),
    );
    const reviewOpened = book.openReview({
      handoffId: opened.handoff.id,
      target: { botId: "bot-codex", botName: "墨线 Codex", folder: "/Users/demo/paper-studio", approval: "ask" },
      clientRequestId: REVIEW_REQUEST,
    });
    book.markLaunched(reviewOpened.run.id, reviewLaunch);
    board.wait(reviewLaunch.botId, reviewLaunch.taskId);
    const failed = parseThreadWait(board.wait(reviewLaunch.botId, reviewLaunch.taskId));
    expect(failed.status).toBe("failed");
    book.applyWait(reviewOpened.run.id, failed);
    const handoff = book.getHandoff(opened.handoff.id);
    expect(handoff?.implementation?.taskId).toBe(launched.taskId);
    expect(handoff?.review?.taskId).toBe(reviewLaunch.taskId);
    expect(handoff?.review?.botId).toBe("bot-codex");
    expect(handoff?.implementationConclusion).toContain("最上层");
    expect(handoff?.reviewFailure).toContain("评审没有完成");

    const restored = SampleCodyncBoard.fromJSON({
      ...board.toJSON(),
      token: "cdy_mcp_sample_must_drop",
      threads: board.toJSON().threads.map((thread) => ({ ...thread, apiKey: "sk-samplemustdrop" })),
    });
    const again = parseThreadWait(restored.wait(launched.botId, launched.taskId));
    expect(again.status).toBe("done");
    expect(JSON.stringify(restored.toJSON())).not.toContain("sk-samplemustdrop");
  });

  it("解析派单文件时丢掉未声明字段", () => {
    const state = parseDispatchState({
      version: 1,
      token: "cdy_mcp_sample_must_drop",
      runs: [
        {
          id: "run-1",
          role: "implement",
          handoffId: "handoff-1",
          clientRequestId: REQUEST,
          draftId: DISPATCH_SAMPLE_DRAFT.id,
          groupId: DISPATCH_SAMPLE_DRAFT.groupId,
          target: { botId: "bot-cursor", botName: "纸样 Cursor", folder: "/Users/demo/paper-studio", approval: "ask", token: "drop" },
          taskId: "task-sim-1",
          status: "done",
          activity: "已经写完",
          needsApproval: false,
          replayed: false,
          conclusion: "冬季样衣应放在最上层。",
          lastError: null,
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
          apiKey: "sk-samplemustdrop",
        },
      ],
      handoffs: [
        {
          id: "handoff-1",
          draft: DISPATCH_SAMPLE_DRAFT,
          originalRequirement: DISPATCH_SAMPLE_DRAFT.goal,
          acceptanceCriteria: DISPATCH_SAMPLE_DRAFT.acceptance,
          implementationRunId: "run-1",
          reviewRunId: null,
          implementation: { botId: "bot-cursor", botName: "纸样 Cursor", taskId: "task-sim-1", clientRequestId: REQUEST },
          review: null,
          implementationConclusion: "冬季样衣应放在最上层。",
          reviewConclusion: "",
          reviewFailure: null,
          adopted: null,
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
          password: "hidden",
        },
      ],
    });
    expect(JSON.stringify(state)).not.toContain("cdy_mcp");
    expect(JSON.stringify(state)).not.toContain("sk-sample");
    expect(JSON.stringify(state)).not.toContain("hidden");
    expect(state.handoffs[0]?.implementation?.taskId).toBe("task-sim-1");
    expect(state.handoffs[0]?.reservedSubmissionId).toBeNull();
  });

  it("未确认的实现和评审会回到原来的 run，已保存的 taskId 不会另开，fresh 才会新开", () => {
    const book = new DispatchBook(() => NOW);
    const target = { botId: "bot-cursor", botName: "纸样 Cursor", folder: DISPATCH_SAMPLE_FOLDER, approval: "ask" as const };
    const opened = book.openImplement({ draft: DISPATCH_SAMPLE_DRAFT, target, clientRequestId: REQUEST });
    book.markTimeout(opened.run.id, "派单超时");
    const other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const again = book.openImplement({
      draft: DISPATCH_SAMPLE_DRAFT,
      target: { ...target, approval: "auto" },
      clientRequestId: other,
      fresh: true,
    });
    expect(again.run.id).toBe(opened.run.id);
    expect(again.run.clientRequestId).toBe(REQUEST);
    expect(again.run.target.approval).toBe("ask");
    expect(book.listRuns()).toHaveLength(1);

    book.markLaunched(opened.run.id, { botId: "bot-cursor", taskId: "task-sim-1", status: "waiting", replayed: false });
    const tracked = book.openImplement({ draft: DISPATCH_SAMPLE_DRAFT, target, clientRequestId: other });
    expect(tracked.run.id).toBe(opened.run.id);
    expect(tracked.run.taskId).toBe("task-sim-1");
    const fresh = book.openImplement({ draft: DISPATCH_SAMPLE_DRAFT, target, clientRequestId: other, fresh: true });
    expect(fresh.run.id).not.toBe(opened.run.id);
    expect(fresh.run.clientRequestId).toBe(other);
    expect(book.listHandoffs()).toHaveLength(2);

    book.markLaunched(opened.run.id, { botId: "bot-cursor", taskId: "task-sim-1", status: "done", replayed: false });
    book.applyRead(opened.run.id, {
      status: "done",
      title: "实现",
      result: "冬季样衣应放在最上层。",
      lastReply: "冬季样衣应放在最上层。",
      conclusion: "冬季样衣应放在最上层。",
      completedAt: NOW.toISOString(),
    });
    const reviewTarget = { botId: "bot-codex", botName: "墨线 Codex", folder: DISPATCH_SAMPLE_FOLDER, approval: "ask" as const };
    const review = book.openReview({ handoffId: opened.handoff.id, target: reviewTarget, clientRequestId: REVIEW_REQUEST });
    book.markTimeout(review.run.id, "评审超时");
    const retried = book.openReview({
      handoffId: opened.handoff.id,
      target: reviewTarget,
      clientRequestId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    });
    expect(retried.run.id).toBe(review.run.id);
    expect(retried.run.clientRequestId).toBe(REVIEW_REQUEST);
    expect(book.listRuns().filter((item) => item.role === "review")).toHaveLength(1);
    expect(() => book.openImplement({ draft: DISPATCH_SAMPLE_DRAFT, target, clientRequestId: REVIEW_REQUEST })).toThrow(
      /另一次派单/,
    );
  });

  it("预留的提交标识落盘后不变，第二次预留不会换成新的", () => {
    const book = new DispatchBook(() => NOW);
    const opened = book.openImplement({
      draft: DISPATCH_SAMPLE_DRAFT,
      target: {
        botId: "bot-cursor",
        botName: "纸样 Cursor",
        folder: DISPATCH_SAMPLE_FOLDER,
        approval: "ask",
      },
      clientRequestId: REQUEST,
    });
    const reserved = "dddddddd-dddd-4ddd-8ddd-dddddddddd42";
    expect(book.reserveSubmission(opened.handoff.id, reserved)).toBe(reserved);
    expect(book.reserveSubmission(opened.handoff.id, REQUEST)).toBe(reserved);
    const parsed = parseDispatchState({ version: 1, runs: book.listRuns(), handoffs: book.listHandoffs() });
    expect(parsed.handoffs[0]?.reservedSubmissionId).toBe(reserved);
    expect(parsed.handoffs[0]?.adopted).toBeNull();
  });

  it("能读对方草稿文件里的别名字段", () => {
    const drafts = parseTaskDraftFile({
      version: 1,
      token: "cdy_mcp_sample_must_drop",
      drafts: [
        {
          id: "draft-from-prep",
          projectName: "北窗",
          groupId: "dispatch-north",
          bot: "纸样 Cursor",
          botId: "bot-cursor",
          workDirectory: "/Users/demo/paper-studio",
          goal: "写一条决定",
          acceptanceCriteria: "能检索到",
          constraints: "",
          facts: [],
        },
      ],
    });
    expect(drafts[0]?.folder).toBe("/Users/demo/paper-studio");
    expect(drafts[0]?.acceptance).toBe("能检索到");
    expect(drafts[0]?.botName).toBe("纸样 Cursor");
  });
});
