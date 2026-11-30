/** 事实现在是否成立。expired_at 不参与判断。 */
export function isFactActive(invalidAt: string | null | undefined, now: Date): boolean {
  if (!invalidAt) return true;
  const time = Date.parse(invalidAt);
  if (Number.isNaN(time)) return true;
  return time > now.getTime();
}

export function extractModelHints(logText: string): { llm: string | null; embedder: string | null } {
  const llm = /^\s*LLM model:\s*(.+)$/im.exec(logText)?.[1]?.trim() ?? null;
  const embedder = /^\s*embedder model:\s*(.+)$/im.exec(logText)?.[1]?.trim() ?? null;
  const clean = (value: string | null) => (value && !value.includes("[已隐藏]") ? value : null);
  return { llm: clean(llm), embedder: clean(embedder) };
}
