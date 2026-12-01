import { describe, expect, it } from "vitest";
import {
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_NAME,
  PROJECT_MEMORY_OTHER_GROUP,
  type ProjectMemoryTrialView,
} from "@graphiti-ui/domain";
import {
  emptyProjectMemoryTrialBoard,
  openProjectMemoryTrialHop,
  projectMemoryTrialBindingKey,
  projectMemoryTrialFactRequest,
  projectMemoryTrialFactsForBinding,
  projectMemoryTrialQueryRequest,
  projectMemoryTrialShownBoard,
  projectMemoryTrialTraceRequest,
  projectMemoryVisibleGroup,
  resetProjectMemoryTrialBoard,
  settleProjectMemoryTrialHop,
} from "./projectMemoryTrialClient";

const ALPHA = {
  projectId: "11111111-1111-4111-8111-111111111111",
  projectName: PROJECT_MEMORY_NAME,
  groupId: PROJECT_MEMORY_BOUND_GROUP,
};
const BETA = {
  projectId: "22222222-2222-4222-8222-222222222222",
  projectName: PROJECT_MEMORY_NAME,
  groupId: PROJECT_MEMORY_OTHER_GROUP,
};
const PROJECTS = [
  { id: ALPHA.projectId, name: ALPHA.projectName, groupId: ALPHA.groupId },
  { id: BETA.projectId, name: BETA.projectName, groupId: BETA.groupId },
];

describe("项目记忆试用的界面状态", () => {
  it("选中项目时不提交分组，页面分组来自当前项目而不是上一次结果", () => {
    const selected = projectMemoryTrialQueryRequest(
      { projectId: ALPHA.projectId, groupId: "main", mode: "sample" },
      PROJECT_MEMORY_NAME,
    );
    expect(selected).toEqual({
      path: "/api/project-memory/trial",
      body: { projectId: ALPHA.projectId, mode: "sample", step: "query", query: PROJECT_MEMORY_NAME },
    });
    expect(selected.body).not.toHaveProperty("groupId");
    expect(selected.body).not.toHaveProperty("command");
    expect(selected.body).not.toHaveProperty("mcpUrl");

    const fact = projectMemoryTrialFactRequest({ projectId: "", groupId: " north-memory ", mode: "live" }, "cccccccc-cccc-4ccc-8ccc-ccccccccccc1");
    expect(fact.body).toEqual({
      groupId: "north-memory",
      mode: "live",
      step: "fact",
      uuid: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
    });
    const trace = projectMemoryTrialTraceRequest({ projectId: BETA.projectId, groupId: "", mode: "sample" }, ["dddddddd-dddd-4ddd-8ddd-ddddddddddd2"]);
    expect(trace.body).not.toHaveProperty("groupId");
    expect(trace.body.step).toBe("trace");

    expect(projectMemoryVisibleGroup({ projectId: ALPHA.projectId, groupId: "main" }, PROJECTS)?.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(projectMemoryVisibleGroup({ projectId: BETA.projectId, groupId: PROJECT_MEMORY_BOUND_GROUP }, PROJECTS)?.groupId).toBe(
      PROJECT_MEMORY_OTHER_GROUP,
    );
    expect(projectMemoryTrialFactsForBinding([{ groupId: PROJECT_MEMORY_BOUND_GROUP }, { groupId: PROJECT_MEMORY_OTHER_GROUP }], {
      projectId: ALPHA.projectId,
      projectName: PROJECT_MEMORY_NAME,
      groupId: PROJECT_MEMORY_BOUND_GROUP,
    })).toEqual([{ groupId: PROJECT_MEMORY_BOUND_GROUP }]);
  });

  it("切换绑定后丢掉迟到的搜索、事实和来源", () => {
    const alphaKey = projectMemoryTrialBindingKey({ projectId: ALPHA.projectId, groupId: "", mode: "sample" });
    const betaKey = projectMemoryTrialBindingKey({ projectId: BETA.projectId, groupId: "", mode: "sample" });
    let board = emptyProjectMemoryTrialBoard(alphaKey, ALPHA);
    const first = openProjectMemoryTrialHop(board, "query");
    board = first.board;
    const second = openProjectMemoryTrialHop(board, "query");
    board = second.board;
    board = settleProjectMemoryTrialHop(board, first.ticket, "query", viewOf(ALPHA, "query"));
    expect(board.query).toBeNull();

    board = settleProjectMemoryTrialHop(board, second.ticket, "query", viewOf(ALPHA, "query"));
    expect(board.query?.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    const fact = openProjectMemoryTrialHop(board, "fact");
    board = fact.board;
    board = resetProjectMemoryTrialBoard(board, betaKey, BETA);
    board = settleProjectMemoryTrialHop(board, fact.ticket, "fact", viewOf(ALPHA, "fact"));
    expect(board.fact).toBeNull();
    expect(board.query).toBeNull();
    expect(board.groupId).toBe(PROJECT_MEMORY_OTHER_GROUP);
    expect(projectMemoryTrialShownBoard(board, betaKey, BETA).query).toBeNull();

    const sameTicket = openProjectMemoryTrialHop(emptyProjectMemoryTrialBoard(betaKey, BETA), "query");
    const wrongGroup = settleProjectMemoryTrialHop(sameTicket.board, sameTicket.ticket, "query", viewOf(ALPHA, "query"));
    expect(wrongGroup.query).toBeNull();
    expect(wrongGroup.error).toContain("不一致");
    expect(wrongGroup.groupId).toBe(PROJECT_MEMORY_OTHER_GROUP);

    const stale = settleProjectMemoryTrialHop(
      openProjectMemoryTrialHop(emptyProjectMemoryTrialBoard(betaKey, BETA), "trace").board,
      openProjectMemoryTrialHop(emptyProjectMemoryTrialBoard(alphaKey, ALPHA), "trace").ticket,
      "trace",
      viewOf(ALPHA, "trace"),
    );
    expect(stale.trace).toBeNull();
    expect(stale.groupId).toBe(PROJECT_MEMORY_OTHER_GROUP);
  });
});

function viewOf(
  visible: { projectId: string; projectName: string; groupId: string },
  step: "query" | "fact" | "trace",
): ProjectMemoryTrialView {
  return {
    step,
    outcome: "success",
    title: "找到事实",
    detail: "",
    projectId: visible.projectId,
    projectName: visible.projectName,
    groupId: visible.groupId,
    mode: "sample",
    query: PROJECT_MEMORY_NAME,
    fact: null,
    facts: [],
    episodes: [],
    missing: [],
    rangeNote: "",
  };
}
