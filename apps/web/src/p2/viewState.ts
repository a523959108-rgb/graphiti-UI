import {
  AS_OF_LABEL,
  applySavedView,
  asOfCutoff,
  createSavedQuery,
  filterFactsAsOf,
  filterSubgraphAsOf,
  phaseOfLink,
  replaySavedQuery,
  type GraphLink,
  type GraphNode,
  type MemoryFact,
  type SavedQuery,
  type SavedQueryRequest,
  type Subgraph,
  type TemporalPhase,
} from "@graphiti-ui/domain";
import { primaryLabel } from "../graph/colors";

export interface AsOfSelection {
  asOfDate: string | null;
  phases: TemporalPhase[];
}

export interface LoadedView {
  asOf: AsOfSelection;
  showInactive: boolean;
  disabledLabels: string[];
}

export interface SavedReplayPlan {
  saved: SavedQuery;
  request: SavedQueryRequest;
  /** 重新调用 MCP 时的参数。图谱目标为 null。截至日期不在这里。 */
  toolArgs: Record<string, unknown> | null;
  view: LoadedView;
}

export interface HiddenTarget {
  message: string;
  phase: TemporalPhase | null;
  revealInactive: boolean;
  labels: string[];
}

const PHASE_ORDER: TemporalPhase[] = ["pending", "current", "expired"];

export function withPhase(phases: readonly TemporalPhase[], phase: TemporalPhase): TemporalPhase[] {
  const selected = new Set(phases);
  selected.add(phase);
  return PHASE_ORDER.filter((item) => selected.has(item));
}

export function planSavedReplay(saved: SavedQuery): SavedReplayPlan {
  const replay = replaySavedQuery(saved);
  return {
    saved: replay.saved,
    request: replay.request,
    toolArgs: replay.toolArgs,
    view: {
      asOf: {
        asOfDate: replay.filters.asOfDate,
        phases: replay.filters.phases,
      },
      showInactive: replay.filters.showInactive,
      disabledLabels: [...replay.filters.disabledLabels],
    },
  };
}

export interface ViewInput {
  query: string;
  groupId: string;
  limit: number;
  centerNodeUuid?: string | null;
  view: LoadedView;
}

/** 日期筛选作用在已经加载的事实上，再按收藏的分组收窄。 */
export function projectFacts(
  facts: MemoryFact[],
  input: ViewInput,
  filter: typeof filterFactsAsOf = filterFactsAsOf,
): MemoryFact[] {
  let dated: MemoryFact[];
  try {
    dated = filter(facts, input.view.asOf.asOfDate, input.view.asOf.phases);
  } catch {
    return facts.slice();
  }
  if (!input.query.trim()) return dated;
  try {
    const plan = planSavedReplay(
      createSavedQuery({
        target: "facts",
        query: input.query,
        groupId: input.groupId,
        limit: input.limit,
        filters: {
          asOfDate: null,
          phases: input.view.asOf.phases,
          showInactive: input.view.showInactive,
          disabledLabels: input.view.disabledLabels,
        },
      }),
    );
    return applySavedView(plan.saved, { facts: dated }).facts;
  } catch {
    return dated;
  }
}

/**
 * 先用 filterSubgraphAsOf 重算已加载子图，再用 applySavedView 套上分组、已失效边和节点类型。
 * 两个函数都不访问 MCP。
 */
export function projectSubgraph(
  subgraph: Subgraph,
  input: ViewInput,
  filter: typeof filterSubgraphAsOf = filterSubgraphAsOf,
): Subgraph {
  let dated = subgraph;
  try {
    dated = input.view.asOf.asOfDate
      ? filter(subgraph, input.view.asOf.asOfDate, input.view.asOf.phases)
      : subgraph;
  } catch {
    return subgraph;
  }
  if (!input.groupId.trim()) return dated;
  try {
    const plan = planSavedReplay(
      createSavedQuery({
        target: "graph",
        query: input.query,
        groupId: input.groupId,
        limit: input.limit,
        centerNodeUuid: input.centerNodeUuid,
        filters: {
          asOfDate: input.view.asOf.asOfDate,
          phases: input.view.asOf.phases,
          showInactive: input.view.showInactive,
          disabledLabels: input.view.disabledLabels,
        },
      }),
    );
    return applySavedView(plan.saved, { subgraph: dated }).subgraph ?? dated;
  } catch {
    return dated;
  }
}

export function evidenceEpisodes<T extends { uuid: string }>(episodes: readonly T[], ids: readonly string[]): T[] {
  const wanted = new Set(ids);
  return episodes.filter((episode) => wanted.has(episode.uuid));
}

/** 选中项必须落在当前仍可见的条目里。被截至日期筛掉时改选第一条，列表空了就清空。 */
export function syncSelection(current: string | null, ids: readonly string[]): string | null {
  if (current && ids.includes(current)) return current;
  return ids[0] ?? null;
}

export function describeHiddenTarget(input: {
  kind: "search" | "fact" | "node" | "episode";
  highlight: string | null;
  raw: Subgraph;
  visible: Subgraph;
  asOfDate: string | null;
}): HiddenTarget | null {
  if (!input.highlight || input.kind === "search") return null;
  if (input.kind === "fact") {
    const link = input.raw.links.find((item) => item.id === input.highlight);
    if (!link) {
      return {
        message: "这次加载的子图里没有这条目标事实。",
        phase: null,
        revealInactive: false,
        labels: [],
      };
    }
    if (input.visible.links.some((item) => item.id === link.id)) return null;
    return hiddenLink(link, input.raw.nodes, input.asOfDate, "目标事实");
  }
  if (input.kind === "node") {
    const node = input.raw.nodes.find((item) => item.id === input.highlight);
    if (!node) {
      return {
        message: "这次加载的子图里没有这个目标节点。",
        phase: null,
        revealInactive: false,
        labels: [],
      };
    }
    if (input.visible.nodes.some((item) => item.id === node.id)) return null;
    return {
      message: input.asOfDate
        ? "目标节点被当前截至日期筛选隐藏，画布上看不到。侧栏仍保留它。可以调整时间状态后定位。这次筛选只作用于已加载子图。"
        : "目标节点被当前视图筛选隐藏，画布上看不到。侧栏仍保留它。可以打开对应的节点类型后定位。",
      phase: null,
      revealInactive: false,
      labels: [primaryLabel(node.labels)],
    };
  }
  const related = input.raw.links.filter((link) => link.episodes.includes(input.highlight!));
  if (related.length === 0) return null;
  const visibleIds = new Set(input.visible.links.map((link) => link.id));
  if (related.some((link) => visibleIds.has(link.id))) return null;
  const link = related[0];
  if (!link) return null;
  const hidden = hiddenLink(link, input.raw.nodes, input.asOfDate, "与该片段关联的边");
  return hidden;
}

function hiddenLink(link: GraphLink, nodes: GraphNode[], asOfDate: string | null, title: string): HiddenTarget {
  const labels = endpointLabels(link, nodes);
  if (!asOfDate) {
    return {
      message: `${title}被当前筛选隐藏，画布上看不到。侧栏仍保留它。可以打开「显示已失效边」或对应节点类型后定位。`,
      phase: null,
      revealInactive: true,
      labels,
    };
  }
  let phase: TemporalPhase | null = null;
  try {
    phase = phaseOfLink(link, asOfCutoff(asOfDate));
  } catch {
    phase = null;
  }
  const phaseText = phase ? `它在该截止时刻是「${AS_OF_LABEL[phase]}」。` : "";
  return {
    message: `${title}被当前截至日期筛选隐藏，画布上看不到。侧栏仍保留它。${phaseText}可以把这个时间状态加回筛选后定位。这次筛选只作用于已加载子图，不会再请求 MCP。`,
    phase,
    revealInactive: false,
    labels,
  };
}

function endpointLabels(link: GraphLink, nodes: GraphNode[]): string[] {
  const labels = new Set<string>();
  for (const id of [link.source, link.target]) {
    const node = nodes.find((item) => item.id === id);
    if (node) labels.add(primaryLabel(node.labels));
  }
  return [...labels];
}
