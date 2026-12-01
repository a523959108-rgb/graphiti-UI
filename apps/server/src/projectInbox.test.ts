import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  CandidateBook,
  DISPATCH_SAMPLE_DRAFT,
  resolveCandidateSource,
  type CandidateRecord,
  type ProjectInboxFilter,
  type ProjectInboxView,
  type TaskDraftSnapshot,
} from "@graphiti-ui/domain";
import { CandidatesStore } from "./candidatesStore.js";
import { DispatchStore } from "./dispatchStore.js";
import { mountProjectInboxRoutes } from "./projectInboxRoutes.js";

type InboxResponse = ProjectInboxView & { filter: ProjectInboxFilter };

const NOW = new Date("2026-12-01T01:00:00.000Z");
const MATCHED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11";
const WORK_REQ = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa21";
const DONE_REQ = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa22";
const REVIEW_REQ = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa23";
const SOUTH_REQ = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb21";

const target = { botId: "bot-shared", botName: "同名 Bot", folder: "/tmp/shared", approval: "ask" as const };

function namedDraft(id: string, projectId: string, groupId: string, goal: string): TaskDraftSnapshot {
  return { ...DISPATCH_SAMPLE_DRAFT, id, projectId, projectName: "同名项目", groupId, goal };
}

function populate() {
  const north = namedDraft("draft-north", "project-north", "task-north", "北草稿");
  const south = namedDraft("draft-south", "project-south", "task-south", "南草稿");
  const dispatch = new DispatchStore(null, () => NOW);
  const candidates = new CandidatesStore(null, () => NOW);
  const book = dispatch.book;

  const working = book.openImplement({ draft: north, target, clientRequestId: WORK_REQ });
  book.markLaunched(working.run.id, { botId: "bot-shared", taskId: "task-work", status: "working", replayed: false });

  const done = book.openImplement({ draft: north, target, clientRequestId: DONE_REQ, fresh: true });
  book.markLaunched(done.run.id, { botId: "bot-shared", taskId: "task-impl", status: "working", replayed: false });
  book.applyRead(done.run.id, {
    status: "done",
    title: "完成",
    result: "北侧秘密结论",
    lastReply: "北侧秘密结论",
    conclusion: "北侧秘密结论",
    completedAt: NOW.toISOString(),
  });
  const review = book.openReview({
    handoffId: done.handoff.id,
    target: { ...target, botId: "bot-other", botName: "另一个 Bot" },
    clientRequestId: REVIEW_REQ,
  });
  book.markLaunched(review.run.id, { botId: "bot-other", taskId: "task-review", status: "done", replayed: false });
  const reviewed = book.applyRead(review.run.id, {
    status: "done",
    title: "评审",
    result: "评审结论",
    lastReply: "评审结论",
    conclusion: "评审结论",
    completedAt: NOW.toISOString(),
  });
  book.recordAdopted(done.handoff.id, {
    decision: "采用",
    rationale: "理由",
    scope: "北分组",
    submissionId: MATCHED,
    receiptStatus: "matched",
    retrievalCaseId: null,
    retrievalOutcome: null,
    factUuid: null,
  });

  const southRun = book.openImplement({ draft: south, target, clientRequestId: SOUTH_REQ });
  book.markLaunched(southRun.run.id, { botId: "bot-shared", taskId: "task-south", status: "working", replayed: false });

  const pending = new CandidateBook(() => NOW).confirm(resolveCandidateSource(reviewed.run, reviewed.handoff)).record;
  const adopted: CandidateRecord = {
    ...pending,
    id: "candidate-adopted",
    status: "adopted",
    source: { ...pending.source, summary: "已采纳不该出现" },
    normalizedConclusion: "已采纳不该出现",
  };
  const southPending: CandidateRecord = {
    ...pending,
    id: "candidate-south",
    status: "pending",
    source: {
      ...pending.source,
      runId: southRun.run.id,
      groupId: south.groupId,
      projectId: south.projectId,
      draftId: south.id,
      handoffId: southRun.handoff.id,
      summary: "南侧待处理",
    },
    normalizedConclusion: "南侧待处理",
  };
  candidates.book.replaceAll([pending, adopted, southPending]);
  return { dispatch, candidates, north, south };
}

function mount(readDrafts: "given" | "empty" | "fallback") {
  const populated = populate();
  const app = new Hono();
  mountProjectInboxRoutes(app, {
    dispatch: populated.dispatch,
    candidates: populated.candidates,
    ...(readDrafts === "fallback"
      ? {}
      : { readDrafts: () => (readDrafts === "empty" ? [] : [populated.north, populated.south]) }),
  });
  return { app, ...populated };
}

describe("项目待办路由", () => {
  it("按冻结的项目和分组筛选已有的完成与待处理状态", async () => {
    const { app, dispatch, candidates } = mount("given");
    const before = JSON.stringify({
      runs: dispatch.book.listRuns(),
      handoffs: dispatch.book.listHandoffs(),
      candidates: candidates.book.list(),
    });

    const pendingResponse = await app.request("/api/project-inbox?projectId=project-north&groupId=task-north&status=pending");
    const doneResponse = await app.request("/api/project-inbox?projectId=project-north&groupId=task-north&status=done");
    const pending = await pendingResponse.json() as InboxResponse;
    const done = await doneResponse.json() as InboxResponse;

    expect(pendingResponse.status).toBe(200);
    expect(doneResponse.status).toBe(200);
    expect(Object.keys(pending).sort()).toEqual(["drafts", "filter", "items", "projectId"]);
    expect(pending.filter).toBe("pending");
    expect(done.filter).toBe("done");
    expect(pending.items.map((item: { action: string }) => item.action).sort()).toEqual(["track-implement", "view-pending"]);
    expect(pending.items.every((item: { projectId: string; groupId: string }) => item.projectId === "project-north" && item.groupId === "task-north")).toBe(true);
    expect(done.items).toMatchObject([
      { action: "check-receipt", disposition: "done", status: "matched", submissionId: MATCHED, projectId: "project-north", groupId: "task-north" },
    ]);
    expect(pending.drafts.map((draft: { id: string }) => draft.id)).toEqual(["draft-north"]);
    expect(Object.keys(pending.drafts[0]).sort()).toEqual(["goal", "groupId", "id", "projectId", "projectName"]);
    const body = JSON.stringify({ pending, done });
    expect(body).not.toContain("project-south");
    expect(body).not.toContain("南草稿");
    expect(body).not.toContain("南侧待处理");
    expect(body).not.toContain("已采纳不该出现");
    expect(body).not.toContain("bot-shared");
    expect(body).not.toContain("同名 Bot");
    expect(body).not.toContain("北侧秘密结论");
    expect(body).not.toContain("冬季样衣放在最上层");
    expect(body).not.toContain('"runs"');
    expect(body).not.toContain('"handoffs"');
    expect(body).not.toContain('"candidates"');
    expect(body).not.toContain('"receipts"');
    expect(JSON.stringify({
      runs: dispatch.book.listRuns(),
      handoffs: dispatch.book.listHandoffs(),
      candidates: candidates.book.list(),
    })).toBe(before);
  });

  it("没有草稿列表时仍按交接上冻结的项目编号读取，空列表则保持为空", async () => {
    const fallback = mount("fallback");
    const fromHandoffs = await (await fallback.app.request("/api/project-inbox?projectId=project-north&groupId=task-north")).json() as InboxResponse;
    expect(fromHandoffs.drafts.map((draft: { id: string }) => draft.id)).toEqual(["draft-north"]);
    expect(JSON.stringify(fromHandoffs)).not.toContain("南草稿");

    const empty = mount("empty");
    const blank = await (await empty.app.request("/api/project-inbox?projectId=project-north&groupId=task-north")).json() as InboxResponse;
    expect(blank.drafts).toEqual([]);
    expect(blank.items).toEqual([]);
  });

  it("拒绝缺少项目、无法识别的筛选和写入", async () => {
    const { app } = mount("given");
    expect((await app.request("/api/project-inbox")).status).toBe(400);
    expect((await app.request("/api/project-inbox?projectId=project-north&groupId=task-north&status=later")).status).toBe(400);
    expect((await app.request("/api/project-inbox?projectId=project-north&groupId=task-north", { method: "POST" })).status).toBe(404);
  });
});
