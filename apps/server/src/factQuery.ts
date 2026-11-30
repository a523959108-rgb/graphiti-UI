import { buildFactQuery, normalizeGroupId, type MemoryFact, type SampleMemory } from "@graphiti-ui/domain";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/**
 * 事实查询只有这一处。
 * 查询页和检索测试都用 buildFactQuery，样例走 searchFacts，实时走 search_memory_facts。
 */
export async function queryFacts(input: {
  mode: "live" | "sample";
  sample: SampleMemory;
  callTool: ToolCaller;
  query: string;
  groupId: string;
  limit: number;
}): Promise<MemoryFact[]> {
  const groupId = normalizeGroupId(input.groupId);
  const args = buildFactQuery({ query: input.query, groupId, limit: input.limit });
  if (input.mode === "sample") return input.sample.searchFacts(input.query, groupId, input.limit);
  const payload = await input.callTool("search_memory_facts", args);
  return factsFrom(payload);
}

function factsFrom(value: unknown): MemoryFact[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const facts = (value as { facts?: unknown }).facts;
  return Array.isArray(facts) ? (facts as MemoryFact[]) : [];
}
