import type { ProjectInboxItem, ProjectInboxView } from "@graphiti-ui/domain";

export interface ProjectInboxPayload extends ProjectInboxView {
  filter?: string;
}

export function projectInboxRequest(projectId: string, groupId: string): string {
  const query = new URLSearchParams({ projectId, groupId });
  return `/api/project-inbox?${query}`;
}

/** 响应里混进其他项目或分组时丢掉。调用方只按冻结的项目编号和分组展示。 */
export function readProjectInbox(projectId: string, groupId: string, body: ProjectInboxPayload): ProjectInboxView {
  if (body.projectId !== projectId) throw new Error("待办响应和当前项目不一致");
  if (!Array.isArray(body.drafts) || !Array.isArray(body.items)) throw new Error("待办响应不完整");
  const drafts = body.drafts.filter((draft) => draft.projectId === projectId && draft.groupId === groupId);
  const scopes = new Set(drafts.map((draft) => scopeKey(draft.id, draft.projectId, draft.groupId)));
  const items = body.items.filter(
    (item) => item.projectId === projectId && scopes.has(scopeKey(item.draftId, item.projectId, item.groupId)),
  );
  return { projectId, drafts, items };
}

export type ProjectInboxTarget =
  | { kind: "draft"; draftId: string; runId: string | null }
  | { kind: "run"; draftId: string; runId: string; role: "implement" | "review" }
  | { kind: "receipt"; draftId: string; submissionId: string };

export function projectInboxTarget(item: ProjectInboxItem): ProjectInboxTarget | null {
  if (!item.draftId) return null;
  if (item.action === "view-pending") return { kind: "draft", draftId: item.draftId, runId: item.runId };
  if (item.action === "check-receipt") {
    if (!item.submissionId) return null;
    return { kind: "receipt", draftId: item.draftId, submissionId: item.submissionId };
  }
  if (!item.runId || (item.role !== "implement" && item.role !== "review")) return null;
  return { kind: "run", draftId: item.draftId, runId: item.runId, role: item.role };
}

function scopeKey(id: string, projectId: string, groupId: string): string {
  return `${id}\n${projectId}\n${groupId}`;
}
