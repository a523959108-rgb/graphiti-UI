/** 展示接口已经解析好的来源名称。映射表不在这个组件里。 */
export function SourceBadge({ label, kind }: { label: string; kind: string }) {
  const tone = kind === "agent" || kind === "category" || kind === "unknown" ? kind : "unknown";
  return <span className={`source-badge source-badge-${tone}`}>{label || "来源未知"}</span>;
}
