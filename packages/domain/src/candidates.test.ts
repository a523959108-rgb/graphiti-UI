import { describe, expect, it } from "vitest";
import { CandidateBook, formatCandidateCopy, normalizeConclusion, parseCandidates, presentCandidate, resolveCandidateSource } from "./candidates.js";
import { DISPATCH_SAMPLE_DRAFT, DISPATCH_SAMPLE_FOLDER, DispatchBook, type TaskDraftSnapshot } from "./dispatch.js";
import { SettingsError } from "./errors.js";

const NOW = new Date("2026-12-01T01:00:00.000Z");
const TARGET = {
  botId: "bot-cursor",
  botName: "纸样 Cursor",
  folder: DISPATCH_SAMPLE_FOLDER,
  approval: "ask" as const,
};

function draft(groupId: string, projectId: string): TaskDraftSnapshot {
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${groupId}`,
    projectId,
    projectName: "同名项目",
    groupId,
    facts: [],
  };
}

function finish(book: DispatchBook, source: TaskDraftSnapshot, requestId: string, conclusion: string) {
  const opened = book.openImplement({ draft: source, target: TARGET, clientRequestId: requestId });
  book.markLaunched(opened.run.id, {
    botId: TARGET.botId,
    taskId: source.groupId,
    status: "done",
    replayed: false,
  });
  return book.applyRead(opened.run.id, {
    status: "done",
    title: source.projectName,
    result: conclusion,
    lastReply: "",
    conclusion,
    completedAt: NOW.toISOString(),
  });
}

describe("待采纳结论", () => {
  it("规范化结论时折叠空白，并丢掉零宽字符", () => {
    expect(normalizeConclusion("  同意\n放在\u200b上层  ")).toBe("同意 放在上层");
  });

  it("同名项目按冻结分组分开，未完成和伪造分组不能入队", () => {
    const dispatch = new DispatchBook(() => NOW);
    const north = finish(dispatch, draft("task-north", "project-north"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01", "北窗结论  保留");
    const south = finish(dispatch, draft("task-south", "project-south"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02", "南窗结论");
    const northSource = resolveCandidateSource(north.run, north.handoff, { conclusion: "北窗结论 保留" });
    const southSource = resolveCandidateSource(south.run, south.handoff);
    expect(northSource.groupId).toBe("task-north");
    expect(southSource.groupId).toBe("task-south");
    expect(northSource.projectName).toBe(southSource.projectName);
    expect(northSource.projectId).not.toBe(southSource.projectId);
    expect(northSource.summary).toBe("北窗结论 保留");
    expect(northSource.botId).toBe("bot-cursor");
    expect(northSource.taskId).toBe("task-north");

    expect(() => resolveCandidateSource(north.run, north.handoff, { groupId: "task-south" })).toThrow(SettingsError);
    expect(() => resolveCandidateSource(north.run, north.handoff, { groupId: "task-south" })).toThrow(/冻结的分组/);
    expect(() => resolveCandidateSource(north.run, north.handoff, { botId: "bot-evil" })).toThrow(/Bot/);
    expect(() => resolveCandidateSource(north.run, north.handoff, { taskId: "task-evil" })).toThrow(/任务编号/);
    expect(() => resolveCandidateSource(north.run, north.handoff, { conclusion: "伪造结论" })).toThrow(/结论/);
    expect(() => resolveCandidateSource({ ...north.run, groupId: "task-south" }, north.handoff)).toThrow(/草稿冻结分组/);

    const waiting = dispatch.openImplement({
      draft: draft("task-east", "project-east"),
      target: TARGET,
      clientRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03",
    });
    expect(() => resolveCandidateSource(waiting.run, waiting.handoff)).toThrow(/还没完成/);
  });

  it("按 run 和规范化结论幂等，状态迁移不改来源", () => {
    const dispatch = new DispatchBook(() => NOW);
    const done = finish(dispatch, draft("task-north", "project-north"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11", "  同意\n放在上层 ");
    const source = resolveCandidateSource(done.run, done.handoff);
    const stamps = [
      "2026-12-01T00:00:00.000Z",
      "2026-12-01T01:00:00.000Z",
      "2026-12-01T02:00:00.000Z",
      "2026-12-01T03:00:00.000Z",
    ];
    let tick = 0;
    const book = new CandidateBook(() => new Date(stamps[tick++] ?? stamps[3]!));
    const first = book.confirm(source);
    expect(first.duplicate).toBe(false);
    expect(first.record.status).toBe("pending");
    expect(first.record.normalizedConclusion).toBe("同意 放在上层");

    const adopted = book.setStatus(first.record.id, "adopted");
    expect(adopted.status).toBe("adopted");
    expect(adopted.updatedAt).toBe(stamps[1]);
    const deferred = book.setStatus(first.record.id, "deferred");
    expect(deferred.status).toBe("deferred");
    const same = book.setStatus(first.record.id, "deferred");
    expect(same.updatedAt).toBe(deferred.updatedAt);
    expect(tick).toBe(3);
    const pending = book.setStatus(first.record.id, "pending");
    expect(pending.status).toBe("pending");

    const duplicate = book.confirm({ ...source, summary: " 同意  放在上层 " });
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.record.id).toBe(first.record.id);
    expect(duplicate.record.status).toBe("pending");
    expect(duplicate.record.createdAt).toBe(first.record.createdAt);
    expect(duplicate.record.source.groupId).toBe("task-north");

    const other = book.confirm({ ...source, summary: "另一条结论" });
    expect(other.duplicate).toBe(false);
    expect(other.record.id).not.toBe(first.record.id);
    expect(book.list().map((item) => item.id)).toEqual([other.record.id, first.record.id]);

    expect(() => book.setStatus(first.record.id, "shipped")).toThrow(/状态无法识别/);
    expect(book.get(first.record.id)?.status).toBe("pending");
    expect(() => book.setStatus("missing", "adopted")).toThrow(/没有这条/);

    const view = presentCandidate(duplicate.record);
    const copied = formatCandidateCopy(view);
    expect(copied).toContain("同名项目（project-north）");
    expect(copied).toContain("分组 task-north");
    expect(copied).toContain("纸样 Cursor");
    expect(copied).toContain("bot-cursor");
    expect(copied).toContain(source.taskId);
    expect(copied).toContain(source.runId);
    expect(copied).toContain("待审");
    expect(copied).toContain("同意 放在上层");
    expect(view.writeback.note).toContain("不会写入 Graphiti");
    expect(view.writeback.runId).toBe(source.runId);
  });

  it("读回时丢掉未声明字段，并拒绝对不上的结论", () => {
    const dispatch = new DispatchBook(() => NOW);
    const done = finish(dispatch, draft("task-north", "project-north"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa21", "北窗结论");
    const saved = new CandidateBook(() => NOW).confirm(resolveCandidateSource(done.run, done.handoff)).record;
    const parsed = parseCandidates({
      version: 1,
      token: "cdy_mcp_sample_must_drop",
      candidates: [{ ...saved, apiKey: "sk-samplemustdrop", source: { ...saved.source, secret: "hidden" } }],
    });
    expect(JSON.stringify(parsed)).not.toContain("cdy_mcp_sample_must_drop");
    expect(JSON.stringify(parsed)).not.toContain("sk-samplemustdrop");
    expect(JSON.stringify(parsed)).not.toContain("hidden");
    expect(parsed[0]?.source.groupId).toBe("task-north");
    expect(() => parseCandidates({ version: 2, candidates: [] })).toThrow(/版本无法识别/);
    expect(() =>
      parseCandidates({
        version: 1,
        candidates: [{ ...saved, normalizedConclusion: "另一条" }],
      }),
    ).toThrow(/结论无法识别/);
  });
});
