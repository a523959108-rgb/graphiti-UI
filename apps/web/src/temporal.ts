import { TEMPORAL_LABEL, temporalPhase, type GraphLink, type TemporalPhase } from "@graphiti-ui/domain";

export type SubgraphLineStyle = "active" | "pending" | "superseded" | "retracted";

export const TEMPORAL_STATE_LABEL = TEMPORAL_LABEL;

export function getTemporalState(
  validAt: string | null | undefined,
  invalidAt: string | null | undefined,
  now = new Date(),
): TemporalPhase {
  return temporalPhase(validAt, invalidAt, now);
}

/**
 * 在当前画出来的子图边集合内寻找可能的替代边。
 * 必须同时满足：同分组、同方向、同关系类型，且替代边时间不早于 invalidAt。
 * 只看本次画出的子图，被截掉或隐藏的边不参与判断。
 */
export function findPossibleReplacement(
  link: GraphLink,
  drawnLinks: GraphLink[],
  now = new Date(),
): GraphLink | null {
  if (temporalPhase(link.validAt, link.invalidAt, now) !== "expired") return null;
  const invalidMs = Date.parse(link.invalidAt ?? "");
  if (Number.isNaN(invalidMs)) return null;
  const candidates = drawnLinks.filter((other) => {
    if (other.id === link.id) return false;
    if (!link.name || other.name !== link.name) return false;
    if (other.groupId !== link.groupId) return false;
    if (other.source !== link.source || other.target !== link.target) return false;
    const stamp = Date.parse(other.validAt ?? other.createdAt ?? "");
    if (Number.isNaN(stamp)) return false;
    return stamp >= invalidMs;
  });
  if (candidates.length === 0) return null;
  const activeFirst = candidates.find((item) => temporalPhase(item.validAt, item.invalidAt, now) !== "expired");
  return activeFirst ?? candidates[0] ?? null;
}

export function classifyDrawnLink(
  link: GraphLink,
  drawnLinks: GraphLink[],
  now = new Date(),
): {
  temporalState: TemporalPhase;
  replacement: GraphLink | null;
  lineStyle: SubgraphLineStyle;
} {
  const temporalState = temporalPhase(link.validAt, link.invalidAt, now);
  if (temporalState === "pending") {
    return { temporalState, replacement: null, lineStyle: "pending" };
  }
  if (temporalState === "current") {
    return { temporalState, replacement: null, lineStyle: "active" };
  }
  const replacement = findPossibleReplacement(link, drawnLinks, now);
  return {
    temporalState,
    replacement,
    lineStyle: replacement ? "superseded" : "retracted",
  };
}
