import { codyncMarkForSource } from "@graphiti-ui/domain";
import type { CodyncImportRecord } from "@graphiti-ui/domain";

interface MarkableActivity {
  groupId: string;
  source: { sourceDescription: string };
}

/**
 * 来源匹配仍由活动流自己完成。
 * 同一分组里恰好一条导入记录的提交标识出现在来源说明里时，该项的 `codync` 是那条记录，否则为 null。
 */
export function attachCodyncMarks<T extends MarkableActivity>(
  items: readonly T[],
  imports: readonly CodyncImportRecord[],
): Array<T & { codync: CodyncImportRecord | null }> {
  return items.map((item) => ({
    ...item,
    codync: codyncMarkForSource(item.source.sourceDescription, item.groupId, imports),
  }));
}
