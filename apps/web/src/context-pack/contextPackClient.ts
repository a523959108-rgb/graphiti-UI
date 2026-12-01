export interface ContextPackCounts {
  current: number;
  historical: number;
  pending: number;
  expired: number;
  unverifiable: number;
  offline: number;
}

export interface ContextPackOmitted {
  current: number;
  historical: number;
  pending: number;
  expired: number;
  unverifiable: number;
  total: number;
}

export type ContextPackSectionName = "current" | "historical" | "pending" | "expired" | "unverifiable";

export interface ContextPackSource {
  uuid: string;
  createdAt: string | null;
  createdAtText: string;
}

export interface ContextPackCitation {
  factUuid: string;
  section: ContextPackSectionName;
  mark: string;
  note: string;
  name: string;
  text: string;
  alternate: { label: string; text: string } | null;
  savedValidity: string;
  currentValidity: string;
  savedSourceUuids: string[];
  currentSourceUuids: string[] | null;
  sources: ContextPackSource[];
  selectable: boolean;
  blockReason: string | null;
  reviewHint: string | null;
  lead: string;
  rest: string;
}

export interface ContextPackSection {
  id: ContextPackSectionName;
  title: string;
}

export interface ContextPackResponse {
  draftId: string;
  projectId: string;
  projectName: string;
  groupId: string;
  generatedAt: string;
  mode: "sample" | "live";
  markdown: string;
  counts: ContextPackCounts;
  omitted: ContextPackOmitted;
  charLimit: number;
  preamble: string;
  sections: ContextPackSection[];
  citations: ContextPackCitation[];
}

export type ContextPackSelection = { kind: "full" } | { kind: "trimmed"; factUuids: readonly string[] };

const FOOTER_RESERVE = 240;

/** 只提交已保存草稿的编号。项目、分组、事实和勾选都不发给服务端。 */
export function contextPackRequest(draftId: string): { path: "/api/context-packs"; body: { draftId: string } } {
  return { path: "/api/context-packs", body: { draftId } };
}

/**
 * 能写入交接的引用。已失效、离线、无法核实、分组不符，以及服务端标成不可选的当前事实，都不能加入。
 * 历史背景即使现在已经失效，仍可以选，但不会被改写成当前事实。
 */
export function contextPackCanSelect(citation: ContextPackCitation): boolean {
  if (!citation.selectable || citation.blockReason) return false;
  if (citation.section === "expired" || citation.section === "unverifiable") return false;
  if (citation.mark === "已失效" || citation.mark.startsWith("无法核实")) return false;
  return citation.section === "current" || citation.section === "historical" || citation.section === "pending";
}

export function contextPackSelectableCitations(citations: readonly ContextPackCitation[]): ContextPackCitation[] {
  return citations.filter(contextPackCanSelect);
}

export function contextPackCitationIncluded(
  citation: ContextPackCitation,
  excluded: ReadonlySet<string> | null,
): boolean {
  if (!contextPackCanSelect(citation)) return false;
  if (excluded === null) return true;
  return !excluded.has(citation.factUuid);
}

/** 取消或恢复一条可交接引用。不可选的编号保持原样，全部恢复后回到完整预览。 */
export function toggleContextPackCitation(
  citations: readonly ContextPackCitation[],
  excluded: ReadonlySet<string> | null,
  factUuid: string,
): ReadonlySet<string> | null {
  const citation = citations.find((item) => item.factUuid === factUuid);
  if (!citation || !contextPackCanSelect(citation)) return excluded;
  const next = new Set(excluded ?? []);
  if (next.has(factUuid)) next.delete(factUuid);
  else next.add(factUuid);
  const selectable = new Set(contextPackSelectableCitations(citations).map((item) => item.factUuid));
  const stillExcluded = [...next].filter((id) => selectable.has(id));
  if (stillExcluded.length === 0) return null;
  return new Set(stillExcluded);
}

export function contextPackSelection(
  citations: readonly ContextPackCitation[],
  excluded: ReadonlySet<string> | null,
): ContextPackSelection {
  if (excluded === null) return { kind: "full" };
  const selectable = contextPackSelectableCitations(citations);
  const chosen = selectable.filter((item) => !excluded.has(item.factUuid)).map((item) => item.factUuid);
  if (chosen.length === selectable.length) return { kind: "full" };
  return { kind: "trimmed", factUuids: chosen };
}

export function contextPackPreviewText(
  pack: Pick<ContextPackResponse, "markdown"> & Partial<Pick<ContextPackResponse, "charLimit" | "preamble" | "sections" | "citations" | "counts">>,
  selection: ContextPackSelection = { kind: "full" },
): string {
  if (selection.kind === "full") return pack.markdown;
  if (!pack.citations || !pack.preamble || !pack.sections || !pack.charLimit || !pack.counts) return pack.markdown;
  return renderTrimmed(pack as ContextPackResponse, selection.factUuids);
}

/** 复制出去的字符串就是预览字符串。 */
export function contextPackCopyText(
  pack: Parameters<typeof contextPackPreviewText>[0],
  selection?: ContextPackSelection,
): string {
  return contextPackPreviewText(pack, selection);
}

/** 下载的字符串就是预览字符串。 */
export function contextPackDownloadText(
  pack: Parameters<typeof contextPackPreviewText>[0],
  selection?: ContextPackSelection,
): string {
  return contextPackPreviewText(pack, selection);
}

export function contextPackDelivery(
  pack: ContextPackResponse,
  selection: ContextPackSelection,
): { text: string; fileName: string; copyText: string; downloadText: string } {
  const text = contextPackPreviewText(pack, selection);
  return { text, fileName: contextPackFileName(pack), copyText: text, downloadText: text };
}

export function contextPackFileName(pack: { draftId?: string }): string {
  const id = pack.draftId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pack.draftId)
    ? pack.draftId
    : "draft";
  return `context-pack-${id}.md`;
}

export function downloadContextPack(text: string, fileName: string): void {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function contextPackStatusTone(citation: Pick<ContextPackCitation, "section" | "mark">): "success" | "warning" | "danger" | "neutral" {
  if (citation.section === "current") return "success";
  if (citation.section === "historical") return "warning";
  if (citation.section === "expired" || citation.mark === "已失效") return "danger";
  return "neutral";
}

function renderTrimmed(pack: ContextPackResponse, factUuids: readonly string[]): string {
  const requested = new Set(factUuids);
  const chosen = pack.citations.filter((citation) => requested.has(citation.factUuid) && contextPackCanSelect(citation));
  const note = selectionNote(pack, chosen);
  const footer = (omitted: ContextPackOmitted) => renderFooter(omitted, pack.charLimit);
  const ordered = pack.sections.flatMap((section) => chosen.filter((citation) => citation.section === section.id));
  const kept: ContextPackCitation[] = [];
  const omitted = emptyOmitted();
  let used = 0;
  const budget = Math.max(0, pack.charLimit - pack.preamble.length - note.length - FOOTER_RESERVE);
  for (const citation of ordered) {
    const block = formatContextPackEntry(citation, 1);
    if (used + block.length > budget) {
      omit(omitted, citation.section);
      continue;
    }
    kept.push(citation);
    used += block.length;
  }
  let markdown = assemble(pack, note, kept, omitted, footer(omitted));
  while (markdown.length > pack.charLimit && kept.length > 0) {
    const dropped = kept.pop();
    if (!dropped) break;
    omit(omitted, dropped.section);
    markdown = assemble(pack, note, kept, omitted, footer(omitted));
  }
  if (markdown.length > pack.charLimit) {
    const tail = footer(omitted);
    const room = Math.max(0, pack.charLimit - tail.length - 2);
    markdown = `${`${pack.preamble}\n\n${note}`.slice(0, room)}\n\n${tail}`;
  }
  return markdown;
}

function selectionNote(pack: ContextPackResponse, chosen: readonly ContextPackCitation[]): string {
  const counts = { current: 0, historical: 0, pending: 0 };
  for (const citation of chosen) {
    if (citation.section === "current" || citation.section === "historical" || citation.section === "pending") {
      counts[citation.section] += 1;
    }
  }
  const dropped = contextPackSelectableCitations(pack.citations).length - chosen.length;
  const hints = [...new Set(chosen.map((citation) => citation.reviewHint).filter((hint): hint is string => Boolean(hint)))];
  return [
    `本次交接已选 ${chosen.length} 条：当前事实 ${counts.current}，历史背景 ${counts.historical}，尚未生效 ${counts.pending}。`,
    `主动拿掉 ${dropped} 条可交接引用，不写入下面的小节。`,
    `已失效 ${pack.counts.expired} 条、无法核实 ${pack.counts.unverifiable} 条（其中离线 ${pack.counts.offline} 条）不能加入，也不会写成当前事实。`,
    ...hints,
  ].join("\n");
}

function assemble(
  pack: ContextPackResponse,
  note: string,
  kept: readonly ContextPackCitation[],
  omitted: ContextPackOmitted,
  footer: string,
): string {
  const sections = pack.sections.map((section) => {
    const facts = kept.filter((citation) => citation.section === section.id);
    const lines = [`## ${section.title}`, `写入 ${facts.length} 条，省略 ${omitted[section.id]} 条。`];
    if (facts.length === 0 && omitted[section.id] === 0) lines.push("（没有）");
    facts.forEach((citation, index) => lines.push(formatContextPackEntry(citation, index + 1)));
    return lines.join("\n");
  });
  return [pack.preamble, note, ...sections, footer].join("\n\n");
}

export function formatContextPackEntry(citation: Pick<ContextPackCitation, "lead" | "rest">, index: number): string {
  return citation.rest ? `${index}. ${citation.lead}\n${citation.rest}` : `${index}. ${citation.lead}`;
}

function renderFooter(omitted: ContextPackOmitted, limit: number): string {
  return [
    "## 省略条数",
    `当前事实 ${omitted.current}，历史背景 ${omitted.historical}，尚未生效 ${omitted.pending}，已失效 ${omitted.expired}，无法核实 ${omitted.unverifiable}，合计 ${omitted.total}。`,
    `全文上限 ${limit} 字。超出后整条省略，并保留上面的条数。被省略的事实不会挪进当前事实。`,
  ].join("\n");
}

function emptyOmitted(): ContextPackOmitted {
  return { current: 0, historical: 0, pending: 0, expired: 0, unverifiable: 0, total: 0 };
}

function omit(omitted: ContextPackOmitted, section: ContextPackSectionName): void {
  omitted[section] += 1;
  omitted.total += 1;
}
