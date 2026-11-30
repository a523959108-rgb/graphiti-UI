export type SourceKind = "agent" | "category";

/** 一条可维护的来源规则。匹配是 trim 之后的全文相等，不做前缀或包含。 */
export interface SourceRule {
  id: string;
  sourceDescription: string;
  label: string;
  kind: SourceKind;
}

export const UNKNOWN_SOURCE_ID = "unknown";
export const UNKNOWN_SOURCE_LABEL = "来源未知";

export const IMPORT_MIGRATION_SOURCE_ID = "category:import-local-agent-migration";
export const IMPORT_DRAFT_SOURCE_ID = "category:import-draft-2026-11-30";
export const SELFTEST_SOURCE_ID = "category:selftest-graphiti-memory";

/**
 * 抽查确认过的 source_description，以及主人列出的、可能原样出现的 Agent 名称。
 * 这是默认种子。用户在设置里保存的别名不写回这里，解析时优先于本表。
 * 新增默认种子时只加一行，不要在页面里写判断。
 * 片段标题（例如「共享记忆导入 1. 人与偏好」或 graphiti-selftest-…）不是来源说明。
 */
export const SOURCE_RULES: readonly SourceRule[] = [
  {
    id: IMPORT_MIGRATION_SOURCE_ID,
    sourceDescription: "local-agent-migration import-ready",
    label: "手动导入",
    kind: "category",
  },
  {
    id: IMPORT_DRAFT_SOURCE_ID,
    sourceDescription: "共享记忆-可导入事实草稿.md (2026-11-30)",
    label: "手动导入",
    kind: "category",
  },
  {
    id: SELFTEST_SOURCE_ID,
    sourceDescription: "graphiti-memory self-test",
    label: "自检",
    kind: "category",
  },
  { id: "agent:ori", sourceDescription: "Ori", label: "Ori", kind: "agent" },
  { id: "agent:dingtalk", sourceDescription: "钉钉助手", label: "钉钉助手", kind: "agent" },
  { id: "agent:douyin", sourceDescription: "抖音采集助手", label: "抖音采集助手", kind: "agent" },
  { id: "agent:pdd", sourceDescription: "拼多多耗材采集助手", label: "拼多多耗材采集助手", kind: "agent" },
  { id: "agent:grok", sourceDescription: "Grok 承接助手", label: "Grok 承接助手", kind: "agent" },
  { id: "agent:image", sourceDescription: "生图助手", label: "生图助手", kind: "agent" },
  { id: "agent:collect", sourceDescription: "信息收集助手", label: "信息收集助手", kind: "agent" },
  { id: "agent:renhua", sourceDescription: "人话bot", label: "人话bot", kind: "agent" },
  { id: "agent:devops", sourceDescription: "开发运维助手", label: "开发运维助手", kind: "agent" },
  { id: "agent:nas", sourceDescription: "NAS 整理助手", label: "NAS 整理助手", kind: "agent" },
  {
    id: "agent:queue",
    sourceDescription: "给对象做程序用的·任务队列工具",
    label: "给对象做程序用的·任务队列工具",
    kind: "agent",
  },
  { id: "agent:codex", sourceDescription: "Codex", label: "Codex", kind: "agent" },
  { id: "agent:claude", sourceDescription: "Claude", label: "Claude", kind: "agent" },
];

export interface ResolvedSource {
  id: string;
  label: string;
  kind: SourceKind | "unknown";
  sourceDescription: string;
}

export function resolveSource(
  sourceDescription: string,
  rules: readonly SourceRule[] = SOURCE_RULES,
): ResolvedSource {
  const trimmed = sourceDescription.trim();
  const rule = rules.find((item) => item.sourceDescription === trimmed);
  if (!rule) {
    return {
      id: UNKNOWN_SOURCE_ID,
      label: UNKNOWN_SOURCE_LABEL,
      kind: "unknown",
      sourceDescription: trimmed,
    };
  }
  return {
    id: rule.id,
    label: rule.label,
    kind: rule.kind,
    sourceDescription: trimmed,
  };
}
