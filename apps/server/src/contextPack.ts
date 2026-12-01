import {
  citationKey,
  formatBeijingText,
  redact,
  TEMPORAL_LABEL,
  type CitationBucket,
  type CitationCheckItem,
  type CitationCheckReport,
  type CitationEvidence,
  type CitationSourceRow,
  type CitationVerdict,
  type TaskCitationSnapshot,
  type TaskDraft,
  type TaskFactSnapshot,
} from "@graphiti-ui/domain";

/** 全文上限。超出后整条省略，并在文末保留被省略的条数。 */
export const CONTEXT_PACK_CHAR_LIMIT = 16_000;

const FIELD_MAX = 480;
const TASK_FIELD_MAX = 4_000;
const FOOTER_RESERVE = 240;

const SECTION_ORDER = ["current", "historical", "pending", "expired", "unverifiable"] as const;

export type ContextPackSectionName = (typeof SECTION_ORDER)[number];

const SECTION_TITLE: Record<ContextPackSectionName, string> = {
  current: "当前事实",
  historical: "历史背景",
  pending: "尚未生效",
  expired: "已失效",
  unverifiable: "无法核实",
};

const MARK_NOTE: Record<string, string> = {
  仍有效: "按分组和事实 UUID 读到，目前可以放进当前事实。",
  历史背景: "保存草稿时主动选作历史背景。即使现在已经失效，也留在历史背景，不进入当前事实或已失效。",
  尚未生效: "已读到这条事实，生效时间尚未到达。",
  已失效: "已经读到这条事实，失效时间已到。它只出现在已失效，不进入当前事实。",
  "无法核实·离线": "服务没有返回这条事实。这是离线或服务无响应，不是事实失效。旧快照保留。",
  "无法核实·超时": "按事实 UUID 核实超时。这不是事实失效，也不是服务无响应。旧快照保留。",
  "无法核实·未读到": "按原分组和事实 UUID 没有读到。这不是事实失效。旧快照保留。",
  "无法核实·分组不符": "这条事实保存的分组和草稿冻结分组不一致，没有按其他分组复核。",
};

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

export interface ContextPackSource {
  uuid: string;
  createdAt: string | null;
  createdAtText: string;
}

/** 一条已复核引用。交接勾选直接用这些字段，不从 Markdown 反解。 */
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
  /** 能否写入本次交接。已失效、离线、无法核实、分组不符和依据已变的当前事实为 false。 */
  selectable: boolean;
  blockReason: string | null;
  /** 裁剪后需要出现在预览里的复核提示。 */
  reviewHint: string | null;
  /** 与全文相同的事实块，不含序号。 */
  lead: string;
  rest: string;
}

export interface ContextPackSection {
  id: ContextPackSectionName;
  title: string;
}

export interface ContextPackDocument {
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
  /** 小节之前的全文头部。裁剪时原样接上，不从 Markdown 截取。 */
  preamble: string;
  sections: ContextPackSection[];
  citations: ContextPackCitation[];
}

interface PackFact {
  section: ContextPackSectionName;
  mark: string;
  note: string;
  factUuid: string;
  name: string;
  text: string;
  alternate: { label: string; text: string } | null;
  savedValidity: string;
  currentValidity: string;
  savedSourceUuids: string[];
  currentSourceUuids: string[] | null;
  sourceTimes: Array<{ uuid: string; createdAt: string | null }>;
  evidenceChanged: boolean;
  currentlyExpired: boolean;
}

export function contextFactSection(item: { bucket: CitationBucket; verdict: CitationVerdict; current?: CitationEvidence | null }): ContextPackSectionName {
  if (item.bucket === "historical") return "historical";
  if (item.bucket === "expired" || item.verdict === "expired") return "expired";
  if (item.bucket === "unverifiable" || item.verdict === "unverifiable") return "unverifiable";
  return item.current?.temporal === "pending" ? "pending" : "current";
}

export function contextFactMark(item: { bucket: CitationBucket; verdict: CitationVerdict; detail: string; current?: CitationEvidence | null }): string {
  const section = contextFactSection(item);
  if (section === "historical") return "历史背景";
  if (section === "pending") return "尚未生效";
  if (section === "expired") return "已失效";
  if (section === "unverifiable") return unverifiableMark(item.detail);
  return "仍有效";
}

/** 只读复核用的快照。分组以草稿冻结值为准，对不上的事实不会送去读取。 */
export function draftCitations(draft: TaskDraft): TaskCitationSnapshot[] {
  return draft.facts
    .filter((fact) => fact.groupId === draft.groupId)
    .map((fact) => ({
      groupId: draft.groupId,
      factUuid: fact.uuid,
      fact: fact.fact,
      name: fact.name,
      validAt: fact.validAt,
      invalidAt: fact.invalidAt,
      episodeUuids: [...fact.episodes],
      historicalBackground: fact.historical,
    }));
}

export function buildContextPackMarkdown(input: {
  draft: TaskDraft;
  report: CitationCheckReport;
  generatedAt: Date;
  mode: "sample" | "live";
  charLimit?: number;
}): ContextPackDocument {
  const limit = input.charLimit ?? CONTEXT_PACK_CHAR_LIMIT;
  const facts = packFacts(input.draft, input.report);
  const counts = countFacts(facts);
  let taskFieldMax = TASK_FIELD_MAX;
  let prefix = renderPrefix(input.draft, counts, input.generatedAt, input.mode, taskFieldMax);
  while (prefix.length + FOOTER_RESERVE > limit && taskFieldMax > 60) {
    taskFieldMax = Math.floor(taskFieldMax / 2);
    prefix = renderPrefix(input.draft, counts, input.generatedAt, input.mode, taskFieldMax);
  }
  const budget = Math.max(0, limit - prefix.length - FOOTER_RESERVE);
  const ordered = SECTION_ORDER.flatMap((section) => facts.filter((fact) => fact.section === section));
  const chosen: PackFact[] = [];
  const omitted = emptyOmitted();
  let used = 0;
  for (const fact of ordered) {
    const block = renderFact(fact, 1, FIELD_MAX);
    if (used + block.length > budget) {
      omit(omitted, fact.section);
      continue;
    }
    chosen.push(fact);
    used += block.length;
  }
  let markdown = renderDocument(prefix, chosen, omitted, limit, FIELD_MAX);
  while (markdown.length > limit && chosen.length > 0) {
    const dropped = chosen.pop();
    if (!dropped) break;
    omit(omitted, dropped.section);
    markdown = renderDocument(prefix, chosen, omitted, limit, FIELD_MAX);
  }
  if (markdown.length > limit) {
    const footer = renderFooter(omitted, limit);
    const room = Math.max(0, limit - footer.length - 2);
    markdown = `${prefix.slice(0, room)}\n\n${footer}`;
  }
  return {
    draftId: input.draft.id,
    projectId: input.draft.projectId,
    projectName: input.draft.projectName,
    groupId: input.draft.groupId,
    generatedAt: input.generatedAt.toISOString(),
    mode: input.mode,
    markdown,
    counts,
    omitted,
    charLimit: limit,
    preamble: prefix,
    sections: contextPackSections(),
    citations: facts.map((fact) => toCitation(fact)),
  };
}

export function contextPackSections(): ContextPackSection[] {
  return SECTION_ORDER.map((id) => ({ id, title: SECTION_TITLE[id] }));
}

function unverifiableMark(detail: string): string {
  if (detail.includes("服务没有返回")) return "无法核实·离线";
  if (detail.includes("核实超时")) return "无法核实·超时";
  if (detail.includes("不属于原来的分组") || detail.includes("分组不一致")) return "无法核实·分组不符";
  return "无法核实·未读到";
}

function packFacts(draft: TaskDraft, report: CitationCheckReport): PackFact[] {
  const byKey = new Map(report.items.map((item) => [citationKey(item.groupId, item.factUuid), item]));
  return draft.facts.map((fact) => {
    if (fact.groupId !== draft.groupId) return foreignFact(fact);
    const item = byKey.get(citationKey(draft.groupId, fact.uuid));
    if (!item) return missingFact(fact);
    return fromItem(item);
  });
}

function fromItem(item: CitationCheckItem): PackFact {
  const section = contextFactSection(item);
  const mark = contextFactMark(item);
  const saved = item.previous.fact;
  const current = item.current?.fact ?? null;
  const leadIsSaved = section === "historical" || section === "unverifiable" || !current;
  const text = leadIsSaved ? saved : current;
  const alternate =
    current && current !== saved
      ? { label: leadIsSaved ? "当前依据" : "保存时依据", text: leadIsSaved ? current : saved }
      : null;
  const savedUuids = [...item.previous.episodeUuids];
  const currentUuids = item.current ? [...item.current.episodeUuids] : null;
  return {
    section,
    mark,
    note: MARK_NOTE[mark] ?? mark,
    factUuid: item.factUuid,
    name: item.current?.name || item.previous.name,
    text,
    alternate,
    savedValidity: validity(item.previous.validAt, item.previous.invalidAt, item.previous.temporalLabel),
    currentValidity: item.current
      ? validity(item.current.validAt, item.current.invalidAt, item.current.temporalLabel)
      : "这次没有读到。保存时的时间和来源仍保留。",
    savedSourceUuids: savedUuids,
    currentSourceUuids: currentUuids,
    sourceTimes: sourceTimes(savedUuids, currentUuids ?? [], [...item.previousSources, ...item.currentSources]),
    evidenceChanged: item.textChanged || item.validityChanged || item.sourcesChanged,
    currentlyExpired: item.verdict === "expired" || item.current?.temporal === "expired",
  };
}

function foreignFact(fact: TaskFactSnapshot): PackFact {
  return snapshotFact(fact, "无法核实·分组不符", "没有按这份草稿的冻结分组复核。");
}

function missingFact(fact: TaskFactSnapshot): PackFact {
  return snapshotFact(fact, "无法核实·未读到", "这次没有读到。保存时的时间和来源仍保留。");
}

function snapshotFact(fact: TaskFactSnapshot, mark: string, currentValidity: string): PackFact {
  return {
    section: "unverifiable",
    mark,
    note: MARK_NOTE[mark] ?? mark,
    factUuid: fact.uuid,
    name: fact.name,
    text: fact.fact,
    alternate: null,
    savedValidity: validity(fact.validAt, fact.invalidAt, TEMPORAL_LABEL[fact.temporal]),
    currentValidity,
    savedSourceUuids: [...fact.episodes],
    currentSourceUuids: null,
    sourceTimes: fact.episodes.map((uuid) => ({ uuid, createdAt: null })),
    evidenceChanged: false,
    currentlyExpired: false,
  };
}

function sourceTimes(
  saved: string[],
  current: string[],
  rows: CitationSourceRow[],
): Array<{ uuid: string; createdAt: string | null }> {
  const known = new Map(rows.map((row) => [row.uuid, row.createdAt]));
  const seen = new Set<string>();
  const out: Array<{ uuid: string; createdAt: string | null }> = [];
  for (const uuid of [...saved, ...current]) {
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    out.push({ uuid, createdAt: known.get(uuid) ?? null });
  }
  return out;
}

function validity(validAt: string | null, invalidAt: string | null, label: string): string {
  const start = validAt ? formatBeijingText(validAt) : "没有生效时间";
  if (!invalidAt) return `${start} 起，${label}`;
  return `${start} 至 ${formatBeijingText(invalidAt)}（${label}）`;
}

function countFacts(facts: PackFact[]): ContextPackCounts {
  const counts: ContextPackCounts = { current: 0, historical: 0, pending: 0, expired: 0, unverifiable: 0, offline: 0 };
  for (const fact of facts) {
    counts[fact.section] += 1;
    if (fact.mark === "无法核实·离线") counts.offline += 1;
  }
  return counts;
}

function emptyOmitted(): ContextPackOmitted {
  return { current: 0, historical: 0, pending: 0, expired: 0, unverifiable: 0, total: 0 };
}

function omit(omitted: ContextPackOmitted, section: ContextPackSectionName): void {
  omitted[section] += 1;
  omitted.total += 1;
}

function renderPrefix(
  draft: TaskDraft,
  counts: ContextPackCounts,
  generatedAt: Date,
  mode: "sample" | "live",
  fieldMax: number,
): string {
  const source = mode === "sample" ? "数据来源：样例内存。" : "数据来源：当前连接上的只读复核。";
  return [
    "# 项目上下文包",
    "",
    `生成时间：${formatBeijingText(generatedAt.toISOString())}`,
    source,
    "按已保存草稿的冻结项目和分组做只读复核。复制下面的全文即可交给任意 Agent。",
    "",
    "## 冻结项目与分组",
    `项目：${plain(draft.projectName)}`,
    `项目编号：${draft.projectId}`,
    `Graphiti 分组：${plain(draft.groupId)}`,
    `Codync Bot：${plain(draft.codyncBot)}`,
    `Bot ID：${plain(draft.botId)}`,
    `工作目录：${plain(draft.workdir)}`,
    `草稿编号：${draft.id}`,
    `草稿更新时间：${formatBeijingText(draft.updatedAt)}`,
    "项目和分组来自这份已保存草稿。",
    "",
    "## 任务目标",
    clipText(draft.goal, fieldMax),
    "",
    "## 验收",
    clipText(draft.acceptance, fieldMax),
    "",
    "## 约束",
    clipText(draft.constraints, fieldMax),
    "",
    `复核结果：当前事实 ${counts.current}，历史背景 ${counts.historical}，尚未生效 ${counts.pending}，已失效 ${counts.expired}，无法核实 ${counts.unverifiable}，其中离线 ${counts.offline}。`,
    "已失效表示已经读到事实且失效时间已到。离线表示服务没有返回。已失效的事实写在「已失效」，不写入「当前事实」。",
  ].join("\n");
}

function renderDocument(
  prefix: string,
  chosen: PackFact[],
  omitted: ContextPackOmitted,
  limit: number,
  fieldMax: number,
): string {
  const sections = SECTION_ORDER.map((section) =>
    renderSection(
      SECTION_TITLE[section],
      chosen.filter((fact) => fact.section === section),
      omitted[section],
      fieldMax,
    ),
  );
  return [prefix, ...sections, renderFooter(omitted, limit)].join("\n\n");
}

function renderSection(title: string, facts: PackFact[], omittedCount: number, fieldMax: number): string {
  const lines = [`## ${title}`, `写入 ${facts.length} 条，省略 ${omittedCount} 条。`];
  if (facts.length === 0 && omittedCount === 0) lines.push("（没有）");
  facts.forEach((fact, index) => lines.push(renderFact(fact, index + 1, fieldMax)));
  return lines.join("\n");
}

function renderFact(fact: PackFact, index: number, fieldMax: number): string {
  const parts = factParts(fact, fieldMax);
  return `${index}. ${parts.lead}\n${parts.rest}`;
}

/** 交接资格只看复核分桶和依据是否还与快照一致，不读取已经生成的 Markdown。 */
function handoffEligibility(fact: PackFact): { selectable: boolean; blockReason: string | null; reviewHint: string | null } {
  if (fact.section === "unverifiable" || fact.mark.startsWith("无法核实")) {
    return { selectable: false, blockReason: unverifiableBlock(fact.mark), reviewHint: null };
  }
  if (fact.section === "expired" || fact.mark === "已失效") {
    return { selectable: false, blockReason: "这条引用已经失效，不能当作当前证据加入。", reviewHint: null };
  }
  if (fact.section === "current" && fact.evidenceChanged) {
    return { selectable: false, blockReason: "依据或来源和保存时的快照不一致，不能当作当前证据加入。", reviewHint: null };
  }
  if (fact.section !== "current" && fact.section !== "historical" && fact.section !== "pending") {
    return { selectable: false, blockReason: "这条引用不能加入交接。", reviewHint: null };
  }
  return {
    selectable: true,
    blockReason: null,
    reviewHint:
      fact.section === "historical" && fact.currentlyExpired
        ? "选中的历史背景仍写在「历史背景」。即使当前已经失效，也不进入当前事实。"
        : fact.section === "pending"
          ? "尚未生效的引用写在「尚未生效」，不进入当前事实。"
          : null,
  };
}

function unverifiableBlock(mark: string): string {
  if (mark === "无法核实·分组不符") return "这条引用的分组和草稿冻结分组不一致，不能加入交接。";
  if (mark === "无法核实·离线") return "服务没有返回这条引用。离线不能当作当前证据加入。";
  if (mark === "无法核实·超时") return "按事实 UUID 核实超时，不能加入交接。";
  return "按原分组和事实 UUID 没有读到，不能加入交接。";
}

function toCitation(fact: PackFact): ContextPackCitation {
  const parts = factParts(fact, FIELD_MAX);
  const decision = handoffEligibility(fact);
  return {
    factUuid: fact.factUuid,
    section: fact.section,
    mark: fact.mark,
    note: fact.note,
    name: clipText(fact.name, 80),
    text: clipText(fact.text, FIELD_MAX),
    alternate: fact.alternate ? { label: fact.alternate.label, text: clipText(fact.alternate.text, FIELD_MAX) } : null,
    savedValidity: fact.savedValidity,
    currentValidity: fact.currentValidity,
    savedSourceUuids: [...fact.savedSourceUuids],
    currentSourceUuids: fact.currentSourceUuids ? [...fact.currentSourceUuids] : null,
    sources: fact.sourceTimes.map((source) => ({
      uuid: source.uuid,
      createdAt: source.createdAt,
      createdAtText: source.createdAt ? formatBeijingText(source.createdAt) : "没有读到入库时间",
    })),
    selectable: decision.selectable,
    blockReason: decision.blockReason,
    reviewHint: decision.reviewHint,
    lead: parts.lead,
    rest: parts.rest,
  };
}

function factParts(fact: PackFact, fieldMax: number): { lead: string; rest: string } {
  const lines = [`   标识说明：${fact.note}`];
  if (fact.alternate) lines.push(`   ${fact.alternate.label}：${clipText(fact.alternate.text, fieldMax)}`);
  lines.push(`   关系：${clipText(fact.name, 80)}`);
  lines.push(`   事实 UUID：${fact.factUuid}`);
  lines.push(`   保存时有效期：${fact.savedValidity}`);
  lines.push(`   当前有效期：${fact.currentValidity}`);
  lines.push(`   保存时来源 UUID：${listUuids(fact.savedSourceUuids)}`);
  lines.push(
    `   当前来源 UUID：${fact.currentSourceUuids === null ? "这次没有读到当前来源" : listUuids(fact.currentSourceUuids)}`,
  );
  if (fact.sourceTimes.length === 0) lines.push("   来源时间：没有读到");
  for (const source of fact.sourceTimes) {
    const when = source.createdAt ? formatBeijingText(source.createdAt) : "没有读到入库时间";
    lines.push(`   来源时间：${source.uuid} · ${when}`);
  }
  return { lead: `【${fact.mark}】${clipText(fact.text, fieldMax)}`, rest: lines.join("\n") };
}

function renderFooter(omitted: ContextPackOmitted, limit: number): string {
  return [
    "## 省略条数",
    `当前事实 ${omitted.current}，历史背景 ${omitted.historical}，尚未生效 ${omitted.pending}，已失效 ${omitted.expired}，无法核实 ${omitted.unverifiable}，合计 ${omitted.total}。`,
    `全文上限 ${limit} 字。超出后整条省略，并保留上面的条数。被省略的事实不会挪进当前事实。`,
  ].join("\n");
}

function listUuids(uuids: string[]): string {
  return uuids.length > 0 ? uuids.join("、") : "没有";
}

function plain(value: string): string {
  return redact(value).replace(/\r\n?/g, "\n").replace(/^#{1,6} /gm, "＃ ");
}

function clipText(value: string, max: number): string {
  const clean = plain(value);
  if (clean.length <= max) return clean;
  let keep = Math.max(0, max - 12);
  let note = `…（省略 ${clean.length - keep} 字）`;
  while (keep > 0 && keep + note.length > max) {
    keep -= 1;
    note = `…（省略 ${clean.length - keep} 字）`;
  }
  if (keep === 0) return note.slice(0, max);
  return `${clean.slice(0, keep)}${note}`;
}
