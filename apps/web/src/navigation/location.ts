import { isSubmissionId } from "@graphiti-ui/domain";

export type AppPage =
  | "status"
  | "query"
  | "retrieval"
  | "activity"
  | "project"
  | "codync"
  | "write"
  | "dispatch"
  | "diagnostic"
  | "logs"
  | "graph"
  | "review"
  | "timeline"
  | "settings";

export interface ParsedLocation {
  page: AppPage;
  submissionId: string | null;
  /** 不含 #。工作台子路径原样保留。 */
  hash: string;
  fellBack: boolean;
}

const DIRECT: Record<string, AppPage> = {
  status: "status",
  query: "query",
  retrieval: "retrieval",
  activity: "activity",
  codync: "codync",
  write: "write",
  dispatch: "dispatch",
  logs: "logs",
  graph: "graph",
  review: "review",
  timeline: "timeline",
  settings: "settings",
};

export function pageHash(page: AppPage, submissionId?: string | null): string {
  if (page === "project") return "workbench";
  if (page === "diagnostic") {
    return submissionId && isSubmissionId(submissionId) ? `diagnostic/${submissionId.toLowerCase()}` : "diagnostic";
  }
  return page === "status" ? "status" : page;
}

/**
 * 一级页面都有稳定 hash。空 hash 是状态页。
 * 认 #workbench 及其子路径、#dispatch、#diagnostic/<回执 ID>。
 * 认不出的 hash 回落到状态页，调用方再把地址改成 #status。
 */
export function parseAppHash(hash: string): ParsedLocation {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  let bare: string;
  try {
    bare = decodeURIComponent(raw);
  } catch {
    return fallback();
  }
  if (!bare) return { page: "status", submissionId: null, hash: "", fellBack: false };
  const parts = bare.split("/").filter(Boolean);
  const head = parts[0] ?? "";
  if (head === "workbench") {
    return { page: "project", submissionId: null, hash: bare, fellBack: false };
  }
  if (head === "dispatch") {
    if (bare === "dispatch") return { page: "dispatch", submissionId: null, hash: "dispatch", fellBack: false };
    return fallback();
  }
  if (head === "diagnostic") {
    if (parts.length === 1) return { page: "diagnostic", submissionId: null, hash: "diagnostic", fellBack: false };
    if (parts.length === 2 && parts[1] && isSubmissionId(parts[1])) {
      const submissionId = parts[1].toLowerCase();
      return { page: "diagnostic", submissionId, hash: `diagnostic/${submissionId}`, fellBack: false };
    }
    return fallback();
  }
  const page = DIRECT[head];
  if (page && parts.length === 1) return { page, submissionId: null, hash: head, fellBack: false };
  return fallback();
}

/** 已经在工作台子路径上时返回 null，避免点击导航把子入口冲掉。 */
export function navigationHash(page: AppPage, currentHash: string, submissionId?: string | null): string | null {
  const current = parseAppHash(currentHash);
  if (page === "project" && current.page === "project" && !current.fellBack) return null;
  return pageHash(page, submissionId);
}

function fallback(): ParsedLocation {
  return { page: "status", submissionId: null, hash: "status", fellBack: true };
}
