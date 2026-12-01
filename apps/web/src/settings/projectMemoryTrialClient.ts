import {
  projectMemoryVisibleGroup,
  type ProjectMemoryTrialStep,
  type ProjectMemoryTrialView,
  type ProjectMemoryVisibleGroup,
} from "@graphiti-ui/domain";
import { projectMemorySetupBody, type ProjectMemorySetupChoice } from "./projectMemorySetupClient";

export { projectMemoryVisibleGroup };

export interface ProjectMemoryTrialTicket {
  bindingKey: string;
  generation: number;
  hop: number;
  projectId: string | null;
  groupId: string | null;
}

export interface ProjectMemoryTrialBoard {
  bindingKey: string;
  generation: number;
  projectId: string | null;
  groupId: string | null;
  queryHop: number;
  factHop: number;
  traceHop: number;
  pending: "" | ProjectMemoryTrialStep;
  error: string | null;
  query: ProjectMemoryTrialView | null;
  fact: ProjectMemoryTrialView | null;
  trace: ProjectMemoryTrialView | null;
}

export function projectMemoryTrialBindingKey(choice: Pick<ProjectMemorySetupChoice, "projectId" | "groupId" | "mode">): string {
  const group = choice.projectId ? "" : choice.groupId.trim();
  return `${choice.projectId}|${group}|${choice.mode}`;
}

export function projectMemoryTrialQueryRequest(choice: ProjectMemorySetupChoice, query: string): {
  path: string;
  body: Record<string, unknown>;
} {
  return { path: "/api/project-memory/trial", body: { ...projectMemorySetupBody(choice), step: "query", query } };
}

export function projectMemoryTrialFactRequest(choice: ProjectMemorySetupChoice, uuid: string): {
  path: string;
  body: Record<string, unknown>;
} {
  return { path: "/api/project-memory/trial", body: { ...projectMemorySetupBody(choice), step: "fact", uuid } };
}

export function projectMemoryTrialTraceRequest(choice: ProjectMemorySetupChoice, uuids: string[]): {
  path: string;
  body: Record<string, unknown>;
} {
  return { path: "/api/project-memory/trial", body: { ...projectMemorySetupBody(choice), step: "trace", uuids } };
}

export function emptyProjectMemoryTrialBoard(
  bindingKey: string,
  visible: ProjectMemoryVisibleGroup | null,
): ProjectMemoryTrialBoard {
  return {
    bindingKey,
    generation: 0,
    projectId: visible?.projectId ?? null,
    groupId: visible?.groupId ?? null,
    queryHop: 0,
    factHop: 0,
    traceHop: 0,
    pending: "",
    error: null,
    query: null,
    fact: null,
    trace: null,
  };
}

/** 切换项目、分组或模式时丢掉上一绑定的结果。分组展示仍用新的绑定。 */
export function resetProjectMemoryTrialBoard(
  board: ProjectMemoryTrialBoard,
  bindingKey: string,
  visible: ProjectMemoryVisibleGroup | null,
): ProjectMemoryTrialBoard {
  const projectId = visible?.projectId ?? null;
  const groupId = visible?.groupId ?? null;
  if (
    board.bindingKey === bindingKey &&
    board.projectId === projectId &&
    board.groupId === groupId &&
    board.pending === "" &&
    board.error === null &&
    board.query === null &&
    board.fact === null &&
    board.trace === null
  ) {
    return board;
  }
  return {
    ...emptyProjectMemoryTrialBoard(bindingKey, visible),
    generation: board.generation + 1,
  };
}

export function projectMemoryTrialShownBoard(
  board: ProjectMemoryTrialBoard,
  bindingKey: string,
  visible: ProjectMemoryVisibleGroup | null,
): ProjectMemoryTrialBoard {
  if (board.bindingKey !== bindingKey || board.projectId !== (visible?.projectId ?? null) || board.groupId !== (visible?.groupId ?? null)) {
    return { ...emptyProjectMemoryTrialBoard(bindingKey, visible), generation: board.generation };
  }
  return board;
}

export function projectMemoryTrialFactsForBinding<T extends { groupId: string }>(
  facts: readonly T[],
  visible: ProjectMemoryVisibleGroup | null,
): T[] {
  if (!visible) return [];
  return facts.filter((fact) => fact.groupId === visible.groupId);
}

export function openProjectMemoryTrialHop(
  board: ProjectMemoryTrialBoard,
  hop: ProjectMemoryTrialStep,
): { board: ProjectMemoryTrialBoard; ticket: ProjectMemoryTrialTicket } {
  const next: ProjectMemoryTrialBoard = {
    ...board,
    queryHop: board.queryHop + 1,
    factHop: board.factHop + 1,
    traceHop: board.traceHop + 1,
    pending: hop,
    error: null,
    query: hop === "query" ? null : board.query,
    fact: hop === "trace" ? board.fact : null,
    trace: null,
  };
  return {
    board: next,
    ticket: {
      bindingKey: next.bindingKey,
      generation: next.generation,
      hop: hop === "query" ? next.queryHop : hop === "fact" ? next.factHop : next.traceHop,
      projectId: next.projectId,
      groupId: next.groupId,
    },
  };
}

export function settleProjectMemoryTrialHop(
  board: ProjectMemoryTrialBoard,
  ticket: ProjectMemoryTrialTicket,
  hop: ProjectMemoryTrialStep,
  result: ProjectMemoryTrialView | { error: string },
): ProjectMemoryTrialBoard {
  if (!ticketMatches(board, ticket, hop)) return board;
  if ("error" in result) {
    return { ...board, pending: "", error: result.error };
  }
  if (result.step !== hop || !sameScope(board, result)) {
    return { ...board, pending: "", error: "这一跳的分组和当前绑定不一致，结果已丢弃。" };
  }
  return {
    ...board,
    pending: "",
    error: null,
    query: hop === "query" ? result : board.query,
    fact: hop === "fact" ? result : board.fact,
    trace: hop === "trace" ? result : board.trace,
  };
}

function ticketMatches(board: ProjectMemoryTrialBoard, ticket: ProjectMemoryTrialTicket, hop: ProjectMemoryTrialStep): boolean {
  if (board.bindingKey !== ticket.bindingKey || board.generation !== ticket.generation) return false;
  if (board.projectId !== ticket.projectId || board.groupId !== ticket.groupId) return false;
  const current = hop === "query" ? board.queryHop : hop === "fact" ? board.factHop : board.traceHop;
  return current === ticket.hop;
}

function sameScope(board: ProjectMemoryTrialBoard, view: ProjectMemoryTrialView): boolean {
  if (!board.groupId || view.groupId !== board.groupId) return false;
  return (view.projectId ?? null) === board.projectId;
}
