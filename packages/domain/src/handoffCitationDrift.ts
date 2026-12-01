import type { CitationCheckItem, CitationLookupFailure, TaskCitationSnapshot } from "./citationCheck.js";
import type { TaskDraftSnapshot } from "./dispatch.js";
import type { ConsoleMode } from "./types.js";

/**
 * 实施完成后、交接确认前的引用变化检查。
 * 分组和事实只取派单时冻在 DispatchHandoff 上的任务快照。
 * 这次只查询，不改派单、草稿或交接单，报告也不写入 Graphiti。
 */
export const HANDOFF_CITATION_DRIFT_SCOPE =
  "实施完成后、交接确认前，按派单时冻结的分组和事实 UUID 再读当前事实。读取用 get_entity_edge，不用搜索。这次只查询，不改派单、草稿或交接单，报告也不会写入 Graphiti。超时或无法核实时仍显示派单时的快照。重新打开页面可以再查一次。";

export const HANDOFF_CITATION_DRIFT_EMPTY = "派单时没有冻结到这个分组的引用。";

export const HANDOFF_DRIFT_MARK_LABEL = {
  current: "仍有效",
  expired: "已失效",
  historical: "历史引用",
  unverifiable: "无法核实",
  timeout: "超时",
} as const;

export type HandoffDriftMark = keyof typeof HANDOFF_DRIFT_MARK_LABEL;

export interface HandoffCitationDriftView {
  mode: ConsoleMode;
  queryOnly: true;
  scope: string;
  checkedAt: string;
  groupId: string;
  draftId: string;
  handoffId: string;
  implementationConclusion: string;
  items: CitationCheckItem[];
  summary: { current: number; expired: number; historical: number; unverifiable: number };
  emptyReason: string | null;
}

/** 只用草稿上冻结的分组。别的分组的事实不进入这次复核，调用方传入的分组也不看。 */
export function dispatchCitationSnapshots(draft: TaskDraftSnapshot): TaskCitationSnapshot[] {
  const groupId = draft.groupId.trim();
  if (!groupId) return [];
  const snapshots: TaskCitationSnapshot[] = [];
  for (const fact of draft.facts) {
    if (fact.groupId !== groupId) continue;
    const factUuid = fact.uuid.trim();
    if (!factUuid) continue;
    snapshots.push({
      groupId,
      factUuid,
      fact: fact.fact,
      name: fact.name,
      validAt: fact.validAt,
      invalidAt: fact.invalidAt,
      episodeUuids: fact.episodes.map((episode) => episode.trim()).filter(Boolean).slice(0, 40),
      historicalBackground: fact.historical === true,
    });
  }
  return snapshots;
}

export function handoffDriftMarks(item: CitationCheckItem): HandoffDriftMark[] {
  if (item.lookupFailure === "timeout") return ["timeout"];
  if (item.lookupFailure || item.bucket === "unverifiable") return ["unverifiable"];
  const marks: HandoffDriftMark[] = [];
  if (item.historicalBackground || item.bucket === "historical") marks.push("historical");
  if (item.verdict === "expired") marks.push("expired");
  if (marks.length === 0) marks.push("current");
  return marks;
}

/** 越小越该先看：超时、无法核实、已失效，然后是有变化的，再是历史引用。 */
export function handoffDriftRank(item: CitationCheckItem): number {
  if (item.lookupFailure === "timeout") return 0;
  if (item.lookupFailure || item.bucket === "unverifiable") return 1;
  if (item.verdict === "expired" && !item.historicalBackground) return 2;
  if (item.changed) return 3;
  if (item.historicalBackground || item.bucket === "historical") return 4;
  return 5;
}

export function handoffSourceDelta(item: CitationCheckItem): {
  previous: string[];
  current: string[];
  removed: string[];
  added: string[];
} {
  const previous = [...item.previous.episodeUuids];
  const current = [...(item.current?.episodeUuids ?? [])];
  const previousSet = new Set(previous);
  const currentSet = new Set(current);
  return {
    previous,
    current,
    removed: item.current ? previous.filter((uuid) => !currentSet.has(uuid)) : [],
    added: current.filter((uuid) => !previousSet.has(uuid)),
  };
}

export function handoffDriftDifference(item: CitationCheckItem): string {
  const failure = failureDifference(item.lookupFailure);
  if (failure) return failure;
  const bits: string[] = [];
  if (item.textChanged) bits.push("正文和派单时冻结的快照不一样");
  if (item.validityChanged) bits.push("有效期和派单时冻结的快照不一样");
  if (item.sourcesChanged) {
    const previous = item.previous.episodeUuids.join("、") || "没有来源";
    const current = item.current?.episodeUuids.join("、") || "没有来源";
    bits.push(`来源 UUID 从 ${previous} 变为 ${current}`);
  }
  const head = bits.length === 0 ? "正文、有效期和来源与派单时冻结的快照一致。" : `${bits.join("。")}。`;
  if (item.historicalBackground && item.verdict === "expired") {
    return `${head}这条是派单时的历史引用，当前事实已失效。`;
  }
  if (item.historicalBackground) return `${head}这条是派单时的历史引用，不当作当前依据。`;
  if (item.verdict === "expired") return `${head}失效时间已到。接力评审需要判断实现结论是否已经过时。`;
  if (item.changed) return `${head}接力评审需要判断实现结论是否还站得住。`;
  return head;
}

function failureDifference(failure: CitationLookupFailure | null): string | null {
  if (failure === "timeout") {
    return "按这条事实的 UUID 复核超时。派单时的快照还留着。这次没有改派单、草稿或交接单。";
  }
  if (failure === "group_mismatch") {
    return "读到的事实不属于派单时冻结的分组，不能拿来对照。快照仍留着。";
  }
  if (failure === "not_found") {
    return "按派单时的分组和事实 UUID 没有读到这条事实。快照仍留着，可以重新打开后再查。";
  }
  if (failure === "unavailable") {
    return "服务没有返回这条事实。快照仍留着，可以重新打开后再查。";
  }
  return null;
}
