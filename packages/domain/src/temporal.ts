/** 事实现在是否成立。只看 invalid_at。expired_at 不参与判断。 */
export function isFactActive(invalidAt: string | null | undefined, now: Date): boolean {
  if (!invalidAt) return true;
  const time = Date.parse(invalidAt);
  if (Number.isNaN(time)) return true;
  return time > now.getTime();
}

export type TemporalPhase = "pending" | "current" | "expired";

export const TEMPORAL_LABEL: Record<TemporalPhase, string> = {
  pending: "尚未生效",
  current: "当前有效",
  expired: "已失效",
};

/**
 * 查询和图谱共用的时间状态。
 * 已失效只看 invalid_at；尚未生效只看 valid_at 是否晚于现在。expired_at 不参与。
 */
export function temporalPhase(
  validAt: string | null | undefined,
  invalidAt: string | null | undefined,
  now: Date,
): TemporalPhase {
  if (!isFactActive(invalidAt, now)) return "expired";
  if (validAt) {
    const starts = Date.parse(validAt);
    if (!Number.isNaN(starts) && starts > now.getTime()) return "pending";
  }
  return "current";
}

export function extractModelHints(logText: string): { llm: string | null; embedder: string | null } {
  const llm = /^\s*LLM model:\s*(.+)$/im.exec(logText)?.[1]?.trim() ?? null;
  const embedder = /^\s*embedder model:\s*(.+)$/im.exec(logText)?.[1]?.trim() ?? null;
  const clean = (value: string | null) => (value && !value.includes("[已隐藏]") ? value : null);
  return { llm: clean(llm), embedder: clean(embedder) };
}
