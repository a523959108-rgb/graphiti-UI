export const ACCEPTANCE_API = "/api/integration/acceptance";

export const ACCEPTANCE_FIXTURES = [
  { id: "read-only", label: "只读" },
  { id: "unconfigured", label: "未配置" },
  { id: "permission", label: "无权限" },
  { id: "timeout", label: "写入超时" },
  { id: "duplicate", label: "重复提交" },
  { id: "redaction", label: "脱敏" },
] as const;

export type AcceptanceFixtureId = (typeof ACCEPTANCE_FIXTURES)[number]["id"];

export interface AcceptanceStepView {
  id: string;
  title: string;
  status: "pass" | "fail" | "skip";
  label: string;
  detail: string;
}

export interface AcceptanceWriteView {
  attempted: boolean;
  duplicate: boolean;
  resubmitted: boolean;
  submissionId: string | null;
  receiptFound: boolean;
  receiptStatus: string | null;
  writerCalls: number;
}

export interface AcceptanceReportView {
  checkedAt: string;
  mode: "read" | "write";
  source: "fixture" | "live";
  fixture: string | null;
  targetBotId: string;
  groupId: string;
  outcome: string;
  outcomeLabel: string;
  ok: boolean;
  steps: AcceptanceStepView[];
  summary: string;
  write: AcceptanceWriteView | null;
  stateDir: string | null;
}

export interface AcceptancePayload {
  report: AcceptanceReportView;
  text: string;
}

export function acceptanceFixtureRequest(fixture: AcceptanceFixtureId): { source: "fixture"; fixture: AcceptanceFixtureId } {
  return { source: "fixture", fixture };
}

export function acceptanceLiveRequest(input: {
  mode: "read" | "write";
  targetBotId?: string;
  groupId?: string;
}): { source: "live"; mode: "read" | "write"; targetBotId?: string; groupId?: string } {
  if (input.mode === "read") return { source: "live", mode: "read" };
  return {
    source: "live",
    mode: "write",
    targetBotId: input.targetBotId ?? "",
    groupId: input.groupId ?? "",
  };
}

export function acceptanceWriteBlocker(input: { botId: string; groupId: string; confirmed: boolean }): string | null {
  if (!input.confirmed) return "需要先确认这是一次合成写入。";
  const botId = input.botId.trim();
  if (!botId) return "先选择可以读取的测试 Bot。";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(botId)) {
    return "目标 Bot 标识只允许字母、数字、点、下划线和短横线。";
  }
  const groupId = input.groupId.trim();
  if (!groupId) return "写入需要填写独立测试分组。";
  if (groupId === "main") return "写入需要独立测试分组，不能使用 main。";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(groupId)) {
    return "分组只允许字母、数字、点、下划线和短横线。";
  }
  return null;
}
