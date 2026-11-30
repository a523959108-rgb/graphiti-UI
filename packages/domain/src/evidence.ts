import { AS_OF_LABEL, AS_OF_RULE, asOfCutoff, formatBeijingText } from "./asOf.js";
import { redact } from "./redact.js";
import type { GraphLink } from "./subgraph.js";
import { TEMPORAL_LABEL, temporalPhase } from "./temporal.js";
import type { MemoryFact } from "./types.js";

const SUMMARY_LIMIT = 180;

export interface EvidenceFact {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  validAt: string | null;
  invalidAt: string | null;
  episodes: string[];
}

export interface EvidenceEpisode {
  uuid: string;
  name: string;
  content: string;
}

export function evidenceFromFact(fact: Pick<MemoryFact, "uuid" | "name" | "fact" | "group_id" | "valid_at" | "invalid_at" | "episodes">): EvidenceFact {
  return {
    uuid: fact.uuid,
    name: fact.name,
    fact: fact.fact,
    groupId: fact.group_id,
    validAt: fact.valid_at,
    invalidAt: fact.invalid_at,
    episodes: fact.episodes,
  };
}

export function evidenceFromLink(link: Pick<GraphLink, "id" | "name" | "fact" | "groupId" | "validAt" | "invalidAt" | "episodes">): EvidenceFact {
  return {
    uuid: link.id,
    name: link.name,
    fact: link.fact,
    groupId: link.groupId,
    validAt: link.validAt,
    invalidAt: link.invalidAt,
    episodes: link.episodes,
  };
}

function clean(value: string): string {
  return redact(value).replace(/\s+/g, " ").trim();
}

function summary(content: string): string {
  const text = clean(content);
  if (!text) return "没有原文";
  if (text.length <= SUMMARY_LIMIT) return text;
  return `${text.slice(0, SUMMARY_LIMIT)}…`;
}

/** 把已加载事实写成可粘贴的中文。只收事实和来源摘要，不收属性、密钥或本机配置。 */
export function buildEvidenceText(input: {
  facts: EvidenceFact[];
  episodes?: EvidenceEpisode[];
  asOfDate?: string | null;
  now?: Date;
  query?: string;
  groupId?: string;
}): string {
  const episodes = new Map((input.episodes ?? []).map((episode) => [episode.uuid, episode]));
  const asOfDate = input.asOfDate?.trim() || null;
  const cutoff = asOfDate ? asOfCutoff(asOfDate) : (input.now ?? new Date());
  const lines: string[] = ["证据摘录"];
  if (asOfDate) {
    lines.push(`截至日期：${asOfDate}（北京时间该日结束）`);
    lines.push(`截止时刻：${formatBeijingText(cutoff.toISOString())}`);
  } else {
    lines.push(`截止时刻：${formatBeijingText(cutoff.toISOString())}（未选截至日期，按当前时刻）`);
  }
  if (input.query?.trim()) lines.push(`查询词：${clean(input.query)}`);
  if (input.groupId?.trim()) lines.push(`分组：${clean(input.groupId)}`);
  lines.push(`说明：${AS_OF_RULE}`);
  if (input.facts.length === 0) {
    lines.push("", "没有可复制的事实。");
  }
  input.facts.forEach((fact, index) => {
    const phase = temporalPhase(fact.validAt, fact.invalidAt, cutoff);
    const label = asOfDate ? AS_OF_LABEL[phase] : TEMPORAL_LABEL[phase];
    lines.push(
      "",
      `${index + 1}. 事实：${clean(fact.fact) || "（空）"}`,
      `关系：${clean(fact.name) || "无"}`,
      `事实 UUID：${clean(fact.uuid)}`,
      `分组：${clean(fact.groupId) || "无"}`,
      `时间状态：${label}`,
      `生效：${formatBeijingText(fact.validAt)}`,
      `失效：${formatBeijingText(fact.invalidAt)}`,
    );
    if (fact.episodes.length === 0) {
      lines.push("来源 UUID：无");
      return;
    }
    for (const uuid of fact.episodes) {
      const episode = episodes.get(uuid);
      lines.push(`来源 UUID：${clean(uuid)}`);
      if (!episode) {
        lines.push("原文摘要：这次结果里没有原文");
        continue;
      }
      const title = clean(episode.name);
      lines.push(`原文摘要：${title ? `${title}。` : ""}${summary(episode.content)}`);
    }
  });
  lines.push("", "本摘录只含已加载的事实和来源摘要。不含密钥，也不含 MCP 地址以外的本机配置。");
  return lines.join("\n");
}
