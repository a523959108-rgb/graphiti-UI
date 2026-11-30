import { describe, expect, it } from "vitest";
import { assembleSubgraph, classifyEdge } from "./subgraph.js";
import { createSampleSeed } from "./sample.js";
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

  it("同端点有更新的边时记为已被取代", () => {
    const oldEdge = fact({
      uuid: "old",
      source_node_uuid: "a",
      target_node_uuid: "b",
      valid_at: "2026-11-01T00:00:00.000Z",
      invalid_at: "2026-11-20T00:00:00.000Z",
    });
    const newer = fact({
      uuid: "new",
      source_node_uuid: "b",
      target_node_uuid: "a",
      valid_at: "2026-11-20T00:00:00.000Z",
      invalid_at: null,
    });
    expect(classifyEdge(oldEdge, [oldEdge, newer], now)).toBe("superseded");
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
});

describe("assembleSubgraph", () => {
  it("样例数据包含三种线型，并丢掉嵌入", () => {
    const seed = createSampleSeed(now);
    const graph = assembleSubgraph({ ...seed, nodes: seed.nodes, facts: seed.facts, now });
    const states = new Set(graph.links.map((link) => link.state));
    expect(states).toEqual(new Set(["active", "superseded", "retracted"]));
    expect(JSON.stringify(graph)).not.toContain("fact_embedding");
    expect(JSON.stringify(graph)).not.toContain("name_embedding");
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
});
