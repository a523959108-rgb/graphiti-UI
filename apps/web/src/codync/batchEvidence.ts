import { temporalPhase, type MemoryFact } from "@graphiti-ui/domain";

export interface EvidencePoint {
  phrase: string;
  ids: string[];
}

/** 每个要点都要有同组、同来源、当前有效的事实支持。 */
export function checkPoints(
  phrases: string[],
  facts: MemoryFact[],
  group: string,
  source: string,
  now: Date,
  original: string,
) {
  const linked = facts.filter((f) => f.group_id === group && f.episodes.includes(source));
  return phrases.map((phrase) => {
    if (!original.includes(phrase)) return { phrase, ids: [], note: "原文未找到该短语" };
    const matching = linked.filter((f) => f.fact.includes(phrase));
    const ids = [
      ...new Set(
        matching.filter((f) => temporalPhase(f.valid_at, f.invalid_at, now) === "current").map((f) => f.uuid),
      ),
    ];
    const note = ids.length ? "有有效来源" : matching.length ? "事实已失效或尚未生效" : "缺少对应的来源事实";
    return { phrase, ids, note };
  });
}

export interface AcceptanceQuestion {
  key: string;
  question: string;
  expected: string[];
  points?: EvidencePoint[];
}

/** 只下发问题和行号。期望的事实标识留在控制台。 */
export function clientChallenge(run: string, group: string, bot: string, questions: AcceptanceQuestion[]) {
  return [
    `请在 ${bot} 的新会话使用已配置的项目记忆工具，只读查询分组 ${group}。逐题查询，写出完整回答并记录支持回答的事实 UUID。查无结果填 []，工具不可用填 null。`,
    JSON.stringify(questions.map(({ key, question }) => ({ key, question }))),
    `只返回 JSON，格式为 ${JSON.stringify({ run, group, bot, results: [{ key: "行号", answer: "实际回答", facts: ["工具返回的事实 UUID"] }] })}`,
  ].join("\n");
}

export function matchClientEvidence(
  raw: string,
  run: string,
  group: string,
  bot: string,
  questions: AcceptanceQuestion[],
) {
  const data = JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ""));
  if (data?.run !== run || data.group !== group || data.bot !== bot || !Array.isArray(data.results))
    throw new Error("回传的验收编号、分组或助手不匹配。请使用本次问题单。");
  const result: Record<string, string> = {};
  for (const item of data.results) {
    const question = questions.find((q) => q.key === item?.key);
    if (!question || Object.hasOwn(result, question.key)) throw new Error("回传中存在未知或重复的行号。");
    if (item.facts === null) {
      result[question.key] = "客户端未完成";
      continue;
    }
    if (!Array.isArray(item.facts) || !item.facts.every((id: unknown) => typeof id === "string"))
      throw new Error("每行需要事实 UUID 数组，读取失败时填 null。");
    const points = question.points || [];
    if (!points.length) {
      result[question.key] = "未设验收要点";
      continue;
    }
    const missing = points.flatMap((point) => {
      if (!point.ids.some((id) => item.facts.includes(id))) return [point.phrase + "（缺有效引用）"];
      if (typeof item.answer !== "string" || !item.answer.includes(point.phrase))
        return [point.phrase + "（回答需复核）"];
      return [];
    });
    result[question.key] = missing.length ? "待复核：" + missing.join("、") : "要点及引用匹配";
  }
  return result;
}
