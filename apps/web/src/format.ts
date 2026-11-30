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

/**
 * 把「datetime-local」或手工输入的北京时间文本转为带 +08:00 时区的 ISO-8601 字符串。
 * 若输入为空返回空串；若不合法返回 null。
 */
export function beijingInputToIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    const iso = `${trimmed}:00+08:00`;
    return Number.isNaN(Date.parse(iso)) ? null : iso;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const iso = `${trimmed}+08:00`;
    return Number.isNaN(Date.parse(iso)) ? null : iso;
  }
  return Number.isNaN(Date.parse(trimmed)) ? null : trimmed;
}

export function nowBeijingInput(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}`;
}
