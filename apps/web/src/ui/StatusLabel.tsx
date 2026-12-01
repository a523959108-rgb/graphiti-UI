import type { ReactNode } from "react";

export type StatusTone = "success" | "warning" | "danger" | "neutral";

const TONE_CLASS: Record<StatusTone, string> = {
  success: "ui-status ui-status--success",
  warning: "ui-status ui-status--warning",
  danger: "ui-status ui-status--danger",
  neutral: "ui-status ui-status--neutral",
};

export function StatusLabel({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return <span className={TONE_CLASS[tone]}>{children}</span>;
}

export function statusToneForPhase(phase: "pending" | "current" | "expired"): StatusTone {
  if (phase === "current") return "success";
  if (phase === "expired") return "danger";
  return "neutral";
}
