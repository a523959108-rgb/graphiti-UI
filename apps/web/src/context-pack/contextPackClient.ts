export interface ContextPackCounts {
  current: number;
  historical: number;
  pending: number;
  expired: number;
  unverifiable: number;
  offline: number;
}

export interface ContextPackOmitted {
  current: number;
  historical: number;
  pending: number;
  expired: number;
  unverifiable: number;
  total: number;
}

export interface ContextPackResponse {
  draftId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  generatedAt: string;
  mode: "sample" | "live";
  markdown: string;
  counts: ContextPackCounts;
  omitted: ContextPackOmitted;
}

/** 只提交已保存草稿的编号。项目、分组和事实以服务端草稿为准。 */
export function contextPackRequest(draftId: string): { path: "/api/context-packs"; body: { draftId: string } } {
  return { path: "/api/context-packs", body: { draftId } };
}

export function contextPackPreviewText(pack: Pick<ContextPackResponse, "markdown">): string {
  return pack.markdown;
}

/** 复制出去的字符串就是预览字符串。 */
export function contextPackCopyText(pack: Pick<ContextPackResponse, "markdown">): string {
  return contextPackPreviewText(pack);
}
