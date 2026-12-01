import type {
  HandoffCitationDriftView,
  HandoffRunView,
  HandoffSampleMeta,
  HandoffScenario,
  HandoffSheet,
  Settings,
  StatusReport,
} from "@graphiti-ui/domain";
import { ApiError, api } from "../api";

export interface HandoffIndex {
  handoffs: HandoffSheet[];
  samples: Array<HandoffSampleMeta & { saved: boolean }>;
}

export interface HandoffConfirmResult {
  outcome: "queued" | "unconfirmed";
  message: string;
  stampedSourceDescription: string;
  handoff: HandoffSheet;
}

export function loadHandoffIndex(): Promise<HandoffIndex> {
  return api<HandoffIndex>("/api/handoffs");
}

export function loadRunHandoff(runId: string): Promise<HandoffRunView> {
  return api<HandoffRunView>(`/api/handoffs/runs/${encodeURIComponent(runId)}`);
}

export function openRunHandoff(runId: string): Promise<HandoffRunView> {
  return api<HandoffRunView>(`/api/handoffs/runs/${encodeURIComponent(runId)}`, {
    method: "POST",
    body: "{}",
  });
}

/** 只按 run 复核。分组在服务端的派单快照上，请求体不带 groupId。 */
export function loadHandoffCitationDrift(runId: string): Promise<HandoffCitationDriftView> {
  return api<HandoffCitationDriftView>(`/api/handoffs/runs/${encodeURIComponent(runId)}/citation-drift`, {
    method: "POST",
    body: "{}",
  });
}

export async function loadHandoff(id: string): Promise<HandoffSheet> {
  const body = await api<{ handoff: HandoffSheet }>(`/api/handoffs/${encodeURIComponent(id)}`);
  return asSheet(body.handoff);
}

export async function materializeHandoff(scenario: HandoffScenario): Promise<HandoffSheet> {
  const body = await api<{ handoff: HandoffSheet }>("/api/handoffs/samples", {
    method: "POST",
    body: JSON.stringify({ scenario }),
  });
  return asSheet(body.handoff);
}

export async function saveHandoff(id: string, input: unknown): Promise<HandoffSheet> {
  const body = await api<{ handoff: HandoffSheet }>(`/api/handoffs/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return asSheet(body.handoff);
}

export async function saveHandoffReview(id: string, input: unknown): Promise<HandoffSheet> {
  const body = await api<{ handoff: HandoffSheet }>(`/api/handoffs/${encodeURIComponent(id)}/review`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return asSheet(body.handoff);
}

export async function saveDisposition(id: string, questionId: string, disposition: string): Promise<HandoffSheet> {
  const body = await api<{ handoff: HandoffSheet }>(
    `/api/handoffs/${encodeURIComponent(id)}/opinions/${encodeURIComponent(questionId)}`,
    { method: "PUT", body: JSON.stringify({ disposition }) },
  );
  return asSheet(body.handoff);
}

export async function confirmHandoff(id: string, input: Record<string, string>): Promise<HandoffConfirmResult> {
  const response = await fetch(`/api/handoffs/${encodeURIComponent(id)}/memories`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.status === 504 && body.unconfirmed === true) {
    return {
      outcome: "unconfirmed",
      message: text(body.message) || text(body.error) || "请求超时，尚未确认是否入队。",
      stampedSourceDescription: text(body.stampedSourceDescription),
      handoff: asSheet(body.handoff),
    };
  }
  if (!response.ok) throw new ApiError(text(body.error) || `请求失败（${response.status}）`);
  return {
    outcome: "queued",
    message: text(body.message),
    stampedSourceDescription: text(body.stampedSourceDescription),
    handoff: asSheet(body.handoff),
  };
}

export async function loadSettings(): Promise<Settings> {
  return api<Settings>("/api/settings");
}

export async function loadListening(): Promise<boolean> {
  const status = await api<StatusReport>("/api/status");
  return status.listener.listening;
}

export async function useSampleMode(): Promise<Settings> {
  const current = await loadSettings();
  return api<Settings>("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ ...current, mode: "sample" }),
  });
}

function asSheet(value: unknown): HandoffSheet {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError("交接单响应不完整");
  if (typeof (value as { id?: unknown }).id !== "string") throw new ApiError("交接单响应不完整");
  return value as HandoffSheet;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
