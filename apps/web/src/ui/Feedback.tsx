import type { ReactNode } from "react";

export type FeedbackTone = "loading" | "empty" | "error" | "unreadable";

export function Feedback({
  tone,
  title,
  children,
  action,
}: {
  tone: FeedbackTone;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`ui-feedback ui-feedback--${tone}`} role={tone === "error" ? "alert" : "status"}>
      <p className="ui-feedback-title">{title}</p>
      {children ? <div className="ui-feedback-detail">{children}</div> : null}
      {action ? <div className="button-row">{action}</div> : null}
    </div>
  );
}
