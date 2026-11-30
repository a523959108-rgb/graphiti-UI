import { describe, expect, it } from "vitest";
import { assembleSubgraph, classifyEdge, mergeSubgraphs } from "./subgraph.js";
import {
  createSampleSeed,
  SAMPLE_ARCHIVED_EPISODE,
  SAMPLE_LAB_FACT,
  SAMPLE_MULTI_FACT,
  SAMPLE_OLD_EPISODE,
  SAMPLE_RECENT_EPISODE,
} from "./sample.js";
import type { MemoryFact } from "./types.js";

const now = new Date("2026-11-30T04:00:00.000Z");

function fact(partial: Partial<MemoryFact> & Pick<MemoryFact, "uuid" | "source_node_uuid" | "target_node_uuid">): MemoryFact {
  return {
    name: "REL",
    fact: partial.uuid,
    group_id: "main",
    created_at: "2026-11-30T00:00:00.000Z",
    valid_at: "2026-11-30T00:00:00.000Z",
    invalid_at: null,
    expired_at: null,
    episodes: [],
    attributes: {},
    ...partial,
  };
}

describe("classifyEdge", () => {
  it("未来的 invalid_at 仍有效，即使 expired_at 已设置", () => {
    const edge = fact({
      uuid: "future",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: "2027-01-01T00:00:00.000Z",
      expired_at: "2026-11-30T00:00:00.000Z",
    });
    expect(classifyEdge(edge, [edge], now)).toBe("active");
  });

  it("expired_at 单独出现不视为失效", () => {
    const edge = fact({
      uuid: "expired-only",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: null,
      expired_at: "2026-11-01T00:00:00.000Z",
    });
    expect(classifyEdge(edge, [edge], now)).toBe("active");
  });

  it("同分组、同方向、同关系类型才提示可能被取代", () => {
    const oldEdge = fact({
      uuid: "old",
      name: "HOLDS",
      source_node_uuid: "a",
      target_node_uuid: "b",
      group_id: "lab",
      valid_at: "2026-11-01T00:00:00.000Z",
      invalid_at: "2026-11-20T00:00:00.000Z",
    });
    const newer = fact({
      uuid: "new",
      name: "HOLDS",
      source_node_uuid: "a",
      target_node_uuid: "b",
      group_id: "lab",
      valid_at: "2026-11-20T00:00:00.000Z",
      invalid_at: null,
    });
    const reversed = fact({ ...newer, uuid: "reversed", source_node_uuid: "b", target_node_uuid: "a" });
    const otherName = fact({ ...newer, uuid: "other-name", name: "USES" });
    const otherGroup = fact({ ...newer, uuid: "other-group", group_id: "main" });
    expect(classifyEdge(oldEdge, [oldEdge, newer], now)).toBe("superseded");
    expect(classifyEdge(oldEdge, [oldEdge, reversed], now)).toBe("retracted");
    expect(classifyEdge(oldEdge, [oldEdge, otherName], now)).toBe("retracted");
    expect(classifyEdge(oldEdge, [oldEdge, otherGroup], now)).toBe("retracted");
  });

  it("失效且没有替代边时记为已撤回", () => {
    const edge = fact({
      uuid: "gone",
      source_node_uuid: "a",
      target_node_uuid: "c",
      invalid_at: "2026-11-01T00:00:00.000Z",
    });
    expect(classifyEdge(edge, [edge], now)).toBe("retracted");
  });

  it("invalid_at 正好等于现在时不再有效", () => {
    const edge = fact({
      uuid: "boundary",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: now.toISOString(),
      expired_at: null,
    });
    expect(classifyEdge(edge, [edge], now)).toBe("retracted");
    const still = fact({
      uuid: "next-ms",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: new Date(now.getTime() + 1).toISOString(),
      expired_at: now.toISOString(),
    });
    expect(classifyEdge(still, [still], now)).toBe("active");
  });

  it("valid_at 与 invalid_at 相同即可提示可能被取代，方向或端点不同则不算", () => {
    const oldEdge = fact({
      uuid: "old",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: "2026-11-20T00:00:00.000Z",
    });
    const sameInstant = fact({
      uuid: "new",
      source_node_uuid: "a",
      target_node_uuid: "b",
      valid_at: "2026-11-20T00:00:00.000Z",
    });
    const reversed = fact({
      uuid: "reversed",
      source_node_uuid: "b",
      target_node_uuid: "a",
      valid_at: "2026-11-20T00:00:00.000Z",
    });
    const otherEndpoints = fact({
      uuid: "other",
      source_node_uuid: "a",
      target_node_uuid: "c",
      valid_at: "2026-11-21T00:00:00.000Z",
    });
    expect(classifyEdge(oldEdge, [oldEdge, sameInstant], now)).toBe("superseded");
    expect(classifyEdge(oldEdge, [oldEdge, reversed], now)).toBe("retracted");
    expect(classifyEdge(oldEdge, [oldEdge, otherEndpoints], now)).toBe("retracted");
  });

  it("没有 valid_at 时用 created_at 判断是不是替代边", () => {
    const oldEdge = fact({
      uuid: "old",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: "2026-11-20T00:00:00.000Z",
    });
    const newer = fact({
      uuid: "new",
      source_node_uuid: "a",
      target_node_uuid: "b",
      valid_at: null,
      created_at: "2026-11-20T00:00:00.000Z",
    });
    expect(classifyEdge(oldEdge, [oldEdge, newer], now)).toBe("superseded");
  });
});

describe("assembleSubgraph", () => {
  it("样例数据包含三种线型，并丢掉嵌入", () => {
    const seed = createSampleSeed(now);
    const graph = assembleSubgraph({ ...seed, nodes: seed.nodes, facts: seed.facts, now });
    const states = new Set(graph.links.map((link) => link.state));
    expect(states).toEqual(new Set(["active", "superseded", "retracted"]));
    expect(JSON.stringify(graph)).not.toContain("fact_embedding");
    expect(JSON.stringify(graph)).not.toContain("name_embedding");
    const multi = graph.links.find((link) => link.id === SAMPLE_MULTI_FACT);
    expect(multi?.episodes).toEqual([SAMPLE_RECENT_EPISODE, SAMPLE_OLD_EPISODE, SAMPLE_ARCHIVED_EPISODE]);
    expect(multi?.temporal).toBe("current");
    const lab = graph.links.find((link) => link.id === SAMPLE_LAB_FACT);
    expect(lab?.temporal).toBe("expired");
    expect(lab?.state).not.toBe("active");
    expect(new Set(graph.links.map((link) => link.temporal))).toEqual(new Set(["pending", "current", "expired"]));
  });

  it("缺少端点名称时使用占位节点，并按 uuid 去重", () => {
    const only = fact({ uuid: "e1", source_node_uuid: "known", target_node_uuid: "missing-endpoint" });
    const graph = assembleSubgraph({
      nodes: [
        {
          uuid: "known",
          name: "已知",
          labels: ["Entity"],
          created_at: null,
          summary: null,
          group_id: "main",
          attributes: {},
        },
        {
          uuid: "known",
          name: "重复",
          labels: ["Entity"],
          created_at: null,
          summary: null,
          group_id: "main",
          attributes: {},
        },
      ],
      facts: [only, only],
      now,
    });
    expect(graph.nodes.map((node) => node.id).sort()).toEqual(["known", "missing-endpoint"]);
    expect(graph.nodes.find((node) => node.id === "missing-endpoint")?.placeholder).toBe(true);
    expect(graph.links).toHaveLength(1);
  });

  it("超过上限时标记已截断", () => {
    const nodes = Array.from({ length: 5 }, (_, index) => ({
      uuid: `n${index}`,
      name: `节点${index}`,
      labels: ["Entity"],
      created_at: null,
      summary: null,
      group_id: "main",
      attributes: {},
    }));
    const facts = [0, 1, 2, 3].map((index) =>
      fact({ uuid: `e${index}`, source_node_uuid: `n${index}`, target_node_uuid: `n${index + 1}` }),
    );
    const graph = assembleSubgraph({ nodes, facts, now, limits: { maxNodes: 2, maxEdges: 1 } });
    expect(graph.truncated).toBe(true);
    expect(graph.links.length).toBeLessThanOrEqual(1);
    expect(graph.nodes.length).toBeLessThanOrEqual(2);
  });

  it("被截掉的替代边不会把留下的边标成可能被取代", () => {
    const oldEdge = fact({
      uuid: "old",
      source_node_uuid: "a",
      target_node_uuid: "b",
      invalid_at: "2026-11-20T00:00:00.000Z",
    });
    const newer = fact({
      uuid: "new",
      source_node_uuid: "a",
      target_node_uuid: "b",
      valid_at: "2026-11-20T00:00:00.000Z",
      invalid_at: null,
    });
    const graph = assembleSubgraph({
      nodes: [named("a", "A"), named("b", "B")],
      facts: [oldEdge, newer],
      now,
      limits: { maxEdges: 1, maxNodes: 10 },
    });
    expect(graph.links.map((link) => link.id)).toEqual(["old"]);
    expect(graph.links[0]?.state).toBe("retracted");
    expect(graph.truncated).toBe(true);
  });

  it("边上的名称和事实里的密钥会被抹掉", () => {
    const graph = assembleSubgraph({
      facts: [
        fact({
          uuid: "secret-edge",
          source_node_uuid: "a",
          target_node_uuid: "b",
          name: "api_key=supersecret",
          fact: "token: abcdefghijk",
        }),
      ],
      now,
    });
    expect(graph.links[0]?.name).toBe("api_key=[已隐藏]");
    expect(graph.links[0]?.fact).toBe("token: [已隐藏]");
    expect(JSON.stringify(graph)).not.toContain("supersecret");
    expect(JSON.stringify(graph)).not.toContain("abcdefghijk");
  });

  it("合并之后，缺名称的端点仍然是占位节点", () => {
    const first = assembleSubgraph({
      nodes: [named("known", "已知")],
      facts: [fact({ uuid: "e1", source_node_uuid: "known", target_node_uuid: "missing-endpoint" })],
      now,
    });
    const merged = mergeSubgraphs(first, { nodes: [], links: [], episodes: [], truncated: false }, now);
    expect(merged.nodes.find((node) => node.id === "missing-endpoint")?.placeholder).toBe(true);
  });

  it("样例边的失效时间跟着给定的现在走", () => {
    const anchor = new Date("2032-05-01T00:00:00.000Z");
    const seed = createSampleSeed(anchor);
    const later = new Date(anchor.getTime() + 24 * 60 * 60 * 1000);
    const graph = assembleSubgraph({ ...seed, now: later });
    expect(new Set(graph.links.map((link) => link.state))).toEqual(new Set(["active", "superseded", "retracted"]));
  });
});

function named(uuid: string, name: string) {
  return {
    uuid,
    name,
    labels: ["Entity"],
    created_at: null,
    summary: null,
    group_id: "main",
    attributes: {},
  };
}
