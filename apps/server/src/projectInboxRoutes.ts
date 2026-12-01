import type { Hono } from "hono";
import {
  deriveProjectInbox,
  filterProjectInbox,
  normalizeGroupId,
  stripSensitive,
  type CandidateRecord,
  type DispatchHandoff,
  type DispatchRun,
  type ProjectInboxDraft,
  type ProjectInboxFilter,
  type WriteReceipt,
} from "@graphiti-ui/domain";

/**
 * 只读项目待办。读取派单簿和待采纳队列，派生下一步。
 * 不写入运行、交接、候选或回执。
 * 组装应用时再挂上，例如：
 * mountProjectInboxRoutes(app, { dispatch, candidates, readDrafts: () => taskPrep.book.listDrafts() });
 * 仅在 dispatch 可用时挂载。GET /api/project-inbox?projectId=&groupId= 可选 status=all|pending|done。
 */
export interface ProjectInboxRouteDeps {
  dispatch: {
    book: {
      listRuns(): DispatchRun[];
      listHandoffs(): DispatchHandoff[];
    };
  };
  candidates: {
    book: {
      list(): CandidateRecord[];
    };
  };
  /** 传入后只认这份草稿。空列表保持为空。 */
  readDrafts?: () => readonly ProjectInboxDraft[];
  readReceipts?: () => readonly WriteReceipt[];
}

export function mountProjectInboxRoutes(app: Hono, deps: ProjectInboxRouteDeps): void {
  app.get("/api/project-inbox", (c) => {
    const projectId = c.req.query("projectId")?.trim() ?? "";
    if (!projectId) return c.json({ error: "请选择项目" }, 400);
    if (projectId.length > 80) return c.json({ error: "项目编号不合法" }, 400);
    let groupId: string;
    try {
      groupId = normalizeGroupId(c.req.query("groupId") ?? "");
    } catch {
      return c.json({ error: "分组编号不合法" }, 400);
    }
    const filter = parseFilter(c.req.query("status"));
    if (!filter) return c.json({ error: "状态筛选无法识别" }, 400);
    const drafts = deps.readDrafts ? deps.readDrafts() : draftsFromHandoffs(deps.dispatch.book.listHandoffs());
    const view = deriveProjectInbox({
      projectId,
      drafts: drafts.filter((draft) => draft.groupId === groupId),
      runs: deps.dispatch.book.listRuns(),
      handoffs: deps.dispatch.book.listHandoffs(),
      candidates: deps.candidates.book.list(),
      receipts: deps.readReceipts?.(),
    });
    return c.json(
      stripSensitive({
        projectId: view.projectId,
        filter,
        drafts: view.drafts,
        items: filterProjectInbox(view.items, filter),
      }),
    );
  });
}

function draftsFromHandoffs(handoffs: readonly DispatchHandoff[]): ProjectInboxDraft[] {
  const seen = new Set<string>();
  const drafts: ProjectInboxDraft[] = [];
  for (const handoff of handoffs) {
    const draft = handoff.draft;
    if (!draft.id || seen.has(draft.id)) continue;
    seen.add(draft.id);
    drafts.push({
      id: draft.id,
      projectId: draft.projectId,
      projectName: draft.projectName,
      groupId: draft.groupId,
      goal: draft.goal,
    });
  }
  return drafts;
}

function parseFilter(value: string | undefined): ProjectInboxFilter | null {
  if (value == null || value.trim() === "" || value === "all") return "all";
  if (value === "pending" || value === "done") return value;
  return null;
}
