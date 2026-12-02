import {
  findCodyncImport,
  presentCodyncReceiptLink,
  receiptInScope,
  redact,
  type CodyncReceiptLink,
  type MemoryFact,
} from "@graphiti-ui/domain";
import type { CodyncRouteDeps } from "./codyncRoutes.js";
import { traceEpisodes } from "./graphRequest.js";

/**
 * 按任务和分组读取导入回执，再用回执上的片段标识取事实。
 * 没有这条导入记录时返回 null。记录在、回执不在当前模式或分组时，返回 absent。
 */
export async function loadCodyncReceiptLink(
  deps: CodyncRouteDeps,
  input: { botId: string; taskId: string; groupId: string },
): Promise<CodyncReceiptLink | null> {
  const record = findCodyncImport(deps.codyncImports.list(), input.botId, input.taskId, input.groupId);
  if (!record) return null;
  const receipt = receiptInScope(deps.receipts.book.get(record.submissionId), {
    mode: deps.settings.current.mode,
    groupId: record.groupId,
  });
  let facts: MemoryFact[] = [];
  let factReadNote = "";
  if (receipt?.episodeUuid?.trim()) {
    const episodeUuid = receipt.episodeUuid.trim();
    try {
      const traced = await traceEpisodes({
        mode: deps.settings.current.mode,
        groupId: receipt.groupId,
        uuids: [episodeUuid],
        sample: deps.sample,
        callTool: (name, args, timeoutMs) => deps.mcp.callTool(name, args, timeoutMs),
        now: deps.now(),
      });
      facts = traced.facts;
      factReadNote = traced.provenanceNote;
    } catch (error) {
      const detail = redact(error instanceof Error ? error.message : "失败");
      factReadNote = `关联事实没有读到（${detail}）。`;
    }
  }
  return presentCodyncReceiptLink({ record, receipt, facts, factReadNote });
}
