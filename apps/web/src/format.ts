export function formatBeijing(iso: string | null | undefined): string {
  if (!iso) return "无";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const text = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${text}（北京时间）`;
}

/** 把 datetime-local 的北京时间收成 ISO-8601。中国无夏令时，固定 UTC+8。 */
export function beijingLocalToIso(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) throw new Error("事件发生时间无法解析");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? "0");
  const utc = Date.UTC(year, month - 1, day, hour - 8, minute, second);
  const date = new Date(utc);
  if (Number.isNaN(date.getTime())) throw new Error("事件发生时间无法解析");
  return date.toISOString();
}
