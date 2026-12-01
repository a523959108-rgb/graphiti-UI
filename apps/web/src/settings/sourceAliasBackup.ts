import {
  previewSourceAliasImport,
  sourceAliasExportText,
  type SourceAlias,
  type SourceAliasImportPreview,
  type SourceAliasRow,
} from "@graphiti-ui/domain";

export interface SourceAliasRestoreSummary {
  added: number;
  overwritten: number;
  kept: number;
  duplicates: number;
  rejected: Array<{ index: number; reason: string }>;
}

export interface SourceAliasCatalog {
  mode: "live" | "sample";
  groupId: string;
  note: string;
  rows: SourceAliasRow[];
  aliases: SourceAlias[];
  revision: string;
  alias?: { sourceDescription: string; agentName: string | null };
  restore?: SourceAliasRestoreSummary;
}

export interface AliasImportRequest {
  path: "/api/source-aliases/import";
  body: {
    baseRevision: string;
    document: unknown;
    overwrite: string[];
    groupId: string;
  };
}

/** 浏览器读到的文本。解析失败时不带出原文，避免把像密钥的片段显示出来。 */
export function parseAliasBackupText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("这个文件不是合法的 JSON，已保留现有映射");
  }
}

export function aliasExportText(aliases: readonly SourceAlias[]): string {
  return sourceAliasExportText(aliases);
}

/** 只提交映射文档、对照版本和勾选过的冲突。不提交本机路径。 */
export function aliasImportRequest(input: {
  baseRevision: string;
  document: unknown;
  overwrite: readonly string[];
  groupId: string;
}): AliasImportRequest {
  return {
    path: "/api/source-aliases/import",
    body: {
      baseRevision: input.baseRevision,
      document: input.document,
      overwrite: [...input.overwrite],
      groupId: input.groupId,
    },
  };
}

export function aliasImportCanApply(preview: SourceAliasImportPreview, overwrite: readonly string[]): boolean {
  if (preview.limitExceeded) return false;
  if (preview.additions.length > 0) return true;
  const selected = new Set(overwrite);
  return preview.conflicts.some((item) => selected.has(item.sourceDescription));
}

export function aliasRestoreNotice(summary: SourceAliasRestoreSummary): string {
  const parts = [`已写入：新增 ${summary.added} 条，覆盖 ${summary.overwritten} 条。`];
  if (summary.kept > 0) parts.push(`未勾选的 ${summary.kept} 条冲突仍用已保存的名称。`);
  if (summary.rejected.length > 0) parts.push(`${summary.rejected.length} 条格式不对或像密钥，没有写入。`);
  parts.push("打开活动就能看到新的来源标签。");
  return parts.join("");
}

export function previewAliasBackup(saved: readonly SourceAlias[], document: unknown): SourceAliasImportPreview {
  return previewSourceAliasImport(saved, document);
}
