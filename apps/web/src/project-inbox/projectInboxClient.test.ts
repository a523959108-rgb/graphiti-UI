import { describe, expect, it } from "vitest";
import type { ProjectInboxItem } from "@graphiti-ui/domain";
import { projectInboxRequest, projectInboxTarget, readProjectInbox } from "./projectInboxClient";

describe("项目待办客户端", () => {
  it("请求带项目编号和冻结分组", () => {
    expect(projectInboxRequest("project-north", "task-north")).toBe("/api/project-inbox?projectId=project-north&groupId=task-north");
    const path = projectInboxRequest("project north/1", "task-north");
    expect(path.startsWith("/api/project-inbox?")).toBe(true);
    const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
    expect(query.get("projectId")).toBe("project north/1");
    expect([...query.keys()]).toEqual(["projectId", "groupId"]);
  });

  it("丢掉不属于当前项目和分组的条目", () => {
    const kept = item({ id: "keep", projectId: "project-north", groupId: "task-north", draftId: "draft-na" });
    const otherGroup = item({ id: "group", projectId: "project-north", groupId: "task-south", draftId: "draft-na" });
    const otherProject = item({ id: "project", projectId: "project-south", groupId: "task-south", draftId: "draft-s" });
    const view = readProjectInbox("project-north", "task-north", {
      projectId: "project-north",
      drafts: [
        { id: "draft-na", projectId: "project-north", projectName: "同名项目", groupId: "task-north", goal: "北草稿" },
        { id: "draft-s", projectId: "project-south", projectName: "同名项目", groupId: "task-south", goal: "南草稿" },
      ],
      items: [kept, otherGroup, otherProject],
    });
    expect(view.drafts.map((draft) => draft.id)).toEqual(["draft-na"]);
    expect(view.items.map((entry) => entry.id)).toEqual(["keep"]);
    expect(() => readProjectInbox("project-north", "task-north", { projectId: "project-south", drafts: [], items: [] })).toThrow(
      /当前项目不一致/,
    );
  });

  it("动作分别指向草稿、运行和原回执", () => {
    expect(projectInboxTarget(item({ action: "view-pending", runId: "run-1" }))).toEqual({
      kind: "draft",
      draftId: "draft-na",
      runId: "run-1",
    });
    expect(projectInboxTarget(item({ action: "track-review", role: "review", runId: "run-2" }))).toEqual({
      kind: "run",
      draftId: "draft-na",
      runId: "run-2",
      role: "review",
    });
    expect(projectInboxTarget(item({ action: "prepare-review", role: "implement", runId: "run-3" }))).toEqual({
      kind: "run",
      draftId: "draft-na",
      runId: "run-3",
      role: "implement",
    });
    expect(projectInboxTarget(item({ action: "check-receipt", submissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11" }))).toEqual({
      kind: "receipt",
      draftId: "draft-na",
      submissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
    });
    expect(projectInboxTarget(item({ action: "check-receipt", submissionId: null }))).toBeNull();
  });
});

function item(overrides: Partial<ProjectInboxItem>): ProjectInboxItem {
  return {
    id: "track-implement:run-1",
    action: "track-implement",
    actionLabel: "继续跟踪实施",
    disposition: "pending",
    projectId: "project-north",
    projectName: "同名项目",
    groupId: "task-north",
    draftId: "draft-na",
    draftGoal: "北草稿",
    role: "implement",
    roleLabel: "实施",
    status: "working",
    statusLabel: "执行",
    runId: "run-1",
    handoffId: "handoff-1",
    candidateId: null,
    submissionId: null,
    note: "",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}
