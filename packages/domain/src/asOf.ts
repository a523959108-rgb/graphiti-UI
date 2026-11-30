import { SettingsError } from "./errors.js";
import { classifyEdge, type GraphLink, type Subgraph } from "./subgraph.js";
import { temporalPhase, type TemporalPhase } from "./temporal.js";
import type { MemoryFact } from "./types.js";

export const AS_OF_TIME_ZONE = "Asia/Shanghai";

/**
 * 截至某一天看事实时的文案。
 * `current` 在这里叫「当时有效」，和此刻的「当前有效」分开。
 * 判断本身仍走 temporalPhase：invalid_at 为空才可能有效，等于截止时刻即已失效，expired_at 不参与。
 */
export const AS_OF_LABEL: Record<TemporalPhase, string> = {
  pending: "尚未生效",
  current: "当时有效",
  expired: "已失效",
};

export const AS_OF_RULE =
  "截至日期取北京时间该日结束时刻（23:59:59.999）。尚未生效：valid_at 晚于该时刻。当时有效：invalid_at 为空或晚于该时刻，且 valid_at 为空或不晚于该时刻。已失效：invalid_at 等于或早于该时刻。expired_at 不参与。这只筛选已经加载的结果，不会另发一次全量查询。";

const PHASES: TemporalPhase[] = ["pending", "current", "expired"];
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function normalizePhases(phases: readonly TemporalPhase[]): TemporalPhase[] {
  const allowed = new Set(phases);
  if (allowed.size === 0) throw new SettingsError("至少保留一种时间状态");
  for (const phase of allowed) {
    if (!PHASES.includes(phase)) throw new SettingsError("时间状态无法识别");
  }
  return PHASES.filter((phase) => allowed.has(phase));
}

/** 北京时间该日 23:59:59.999。上海无夏令时，用 UTC+8 换算。 */
export function asOfCutoff(date: string): Date {
  const match = DATE.exec(date.trim());
  if (!match) throw new SettingsError("截至日期要用 YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    throw new SettingsError("截至日期不是有效的公历日期");
  }
  const nextMidnightShanghai = new Date(Date.UTC(year, month - 1, day + 1, -8, 0, 0, 0));
  return new Date(nextMidnightShanghai.getTime() - 1);
}

export function shanghaiDate(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: AS_OF_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

export function formatBeijingText(iso: string | null | undefined): string {
  if (!iso) return "无";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "无法解析的时间";
  const text = new Intl.DateTimeFormat("zh-CN", {
    timeZone: AS_OF_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${text}（北京时间）`;
}

export function phaseOfFact(fact: Pick<MemoryFact, "valid_at" | "invalid_at">, cutoff: Date): TemporalPhase {
  return temporalPhase(fact.valid_at, fact.invalid_at, cutoff);
}

export function phaseOfLink(link: Pick<GraphLink, "validAt" | "invalidAt">, cutoff: Date): TemporalPhase {
  return temporalPhase(link.validAt, link.invalidAt, cutoff);
}

export function countFactPhases(
  facts: Array<Pick<MemoryFact, "valid_at" | "invalid_at">>,
  asOfDate: string,
): Record<TemporalPhase, number> {
  return countPhases(facts, asOfDate, phaseOfFact);
}

export function countLinkPhases(
  links: Array<Pick<GraphLink, "validAt" | "invalidAt">>,
  asOfDate: string,
): Record<TemporalPhase, number> {
  return countPhases(links, asOfDate, phaseOfLink);
}

function countPhases<T>(
  items: T[],
  asOfDate: string,
  read: (item: T, cutoff: Date) => TemporalPhase,
): Record<TemporalPhase, number> {
  const cutoff = asOfCutoff(asOfDate);
  const counts: Record<TemporalPhase, number> = { pending: 0, current: 0, expired: 0 };
  for (const item of items) counts[read(item, cutoff)] += 1;
  return counts;
}

/** 不传日期时原样返回副本。传入日期时只按 valid_at / invalid_at 留下选中的状态。 */
export function filterFactsAsOf<T extends Pick<MemoryFact, "valid_at" | "invalid_at">>(
  facts: T[],
  asOfDate: string | null,
  phases: readonly TemporalPhase[] = PHASES,
): T[] {
  if (!asOfDate) return facts.slice();
  const cutoff = asOfCutoff(asOfDate);
  const allowed = new Set(normalizePhases(phases));
  return facts.filter((fact) => allowed.has(phaseOfFact(fact, cutoff)));
}

/**
 * 用截止时刻重算已加载边上的时间状态和线型，再按选中的状态留下。
 * 线型仍用 classifyEdge，兄弟边只来自当前子图。不访问 MCP。
 */
export function filterSubgraphAsOf(
  graph: Subgraph,
  asOfDate: string | null,
  phases: readonly TemporalPhase[] = PHASES,
): Subgraph {
  if (!asOfDate) return graph;
  const cutoff = asOfCutoff(asOfDate);
  const allowed = new Set(normalizePhases(phases));
  const facts = graph.links.map(linkToFact);
  const retimed = graph.links.map((link, index) => {
    const fact = facts[index];
    if (!fact) return link;
    return {
      ...link,
      temporal: temporalPhase(link.validAt, link.invalidAt, cutoff),
      state: classifyEdge(fact, facts, cutoff),
    };
  });
  const links = retimed.filter((link) => allowed.has(link.temporal));
  const kept = new Set<string>();
  for (const link of links) {
    kept.add(link.source);
    kept.add(link.target);
  }
  const linked = new Set<string>();
  for (const link of graph.links) {
    linked.add(link.source);
    linked.add(link.target);
  }
  return {
    nodes: graph.nodes.filter((node) => kept.has(node.id) || !linked.has(node.id)),
    links,
    episodes: graph.episodes,
    truncated: graph.truncated,
  };
}

function linkToFact(link: GraphLink): MemoryFact {
  return {
    uuid: link.id,
    name: link.name,
    fact: link.fact,
    source_node_uuid: link.source,
    target_node_uuid: link.target,
    group_id: link.groupId,
    created_at: link.createdAt,
    valid_at: link.validAt,
    invalid_at: link.invalidAt,
    expired_at: link.expiredAt,
    episodes: link.episodes,
    attributes: {},
  };
}
