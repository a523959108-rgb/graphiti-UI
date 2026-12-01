import type {
  CitationApplyResult,
  CitationCheckReport,
  CitationKey,
  ConsoleMode,
  TaskCitationSnapshot,
} from "@graphiti-ui/domain";
import { api } from "../api";

export interface CitationCheckResponse extends CitationCheckReport {
  mode: ConsoleMode;
}

export interface CitationApplyResponse extends CitationApplyResult {
  mode: ConsoleMode;
  report: CitationCheckReport;
}

export function checkTaskCitations(citations: TaskCitationSnapshot[]): Promise<CitationCheckResponse> {
  return api<CitationCheckResponse>("/api/task-citations/check", {
    method: "POST",
    body: JSON.stringify({ citations }),
  });
}

export function applyTaskCitations(
  citations: TaskCitationSnapshot[],
  update: CitationKey[],
): Promise<CitationApplyResponse> {
  return api<CitationApplyResponse>("/api/task-citations/apply", {
    method: "POST",
    body: JSON.stringify({ citations, update }),
  });
}
