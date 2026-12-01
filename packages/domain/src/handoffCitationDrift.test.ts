import { describe, expect, it } from "vitest";
import { checkCitations, type CitationKnownSource, type CitationObservation } from "./citationCheck.js";
import { DISPATCH_SAMPLE_DRAFT } from "./dispatch.js";
import {
  dispatchCitationSnapshots,
  handoffDriftDifference,
  handoffDriftMarks,
  handoffDriftRank,
  handoffSourceDelta,
} from "./handoffCitationDrift.js";
import type { TaskDraftSnapshot } from "./dispatch.js";

const NOW = new Date("2026-11-30T08:30:00.000Z");

function draftFor(groupId: string): TaskDraftSnapshot {
  const current = DISPATCH_SAMPLE_DRAFT.facts[0];
  const history = DISPATCH_SAMPLE_DRAFT.facts[2];
  if (!current || !history) throw new Error("样例草稿缺事实");
  return {
    ...DISPATCH_SAMPLE_DRAFT,
    id: `draft-${groupId}`,
    projectId: `project-${groupId}`,
    groupId,
    facts: [
      { ...current, fact: "北窗冻结原文。", groupId },
      { ...history, groupId },
      { ...current, uuid: "fact-foreign", fact: "南窗不该出现", groupId: "task-other" },
      { ...current, uuid: "  ", fact: "空编号", groupId },
    ],
  };
}

describe("交接前引用变化", () => {
  it("只取出派单草稿里同一分组的事实，忽略别的分组和空编号", () => {
    const snapshots = dispatchCitationSnapshots(draftFor("task-north"));
    expect(snapshots.map((item) => item.factUuid)).toEqual([
      DISPATCH_SAMPLE_DRAFT.facts[0]?.uuid,
      DISPATCH_SAMPLE_DRAFT.facts[2]?.uuid,
    ]);
    expect(snapshots.every((item) => item.groupId === "task-north")).toBe(true);
    expect(snapshots[0]).toMatchObject({
      fact: "北窗冻结原文。",
      historicalBackground: false,
      episodeUuids: ["ep-winter-place"],
    });
    expect(snapshots[1]?.historicalBackground).toBe(true);
    expect(dispatchCitationSnapshots({ ...draftFor("task-north"), groupId: "  " })).toEqual([]);
  });

  it("区分已失效、超时、无法核实和历史引用，并写出前后源 UUID", () => {
    const snapshots = dispatchCitationSnapshots(draftFor("task-north"));
    const current = snapshots[0];
    const historical = snapshots[1];
    if (!current || !historical) throw new Error("缺少快照");
    const timeout = { ...current, factUuid: "fact-timeout" };
    const missing = { ...current, factUuid: "fact-missing" };
    const sources: CitationKnownSource[] = [
      {
        groupId: "task-north",
        uuid: "ep-winter-place",
        content: "当时放在最上层。",
        name: "派单来源",
        sourceDescription: "派单来源",
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      {
        groupId: "task-north",
        uuid: "ep-moved",
        content: "现在改到中层。",
        name: "现在的来源",
        sourceDescription: "现在的来源",
        createdAt: "2026-11-20T00:00:00.000Z",
      },
    ];
    const observations: CitationObservation[] = [
      {
        failure: null,
        fact: {
          uuid: current.factUuid,
          groupId: "task-north",
          name: "摆放",
          fact: "北窗现在的原文。",
          validAt: "2026-11-01T00:00:00.000Z",
          invalidAt: "2026-11-15T00:00:00.000Z",
          expiredAt: null,
          episodeUuids: ["ep-moved"],
        },
      },
      {
        failure: null,
        fact: {
          uuid: historical.factUuid,
          groupId: "task-north",
          name: historical.name,
          fact: historical.fact,
          validAt: historical.validAt,
          invalidAt: historical.invalidAt,
          expiredAt: null,
          episodeUuids: [...historical.episodeUuids],
        },
      },
      { failure: "timeout", fact: null },
      { failure: "unavailable", fact: null },
    ];
    const report = checkCitations({ snapshots: [current, historical, timeout, missing], observations, sources, now: NOW });
    const [changed, background, timedOut, offline] = report.items;
    if (!changed || !background || !timedOut || !offline) throw new Error("结果条数不对");
    expect(handoffDriftMarks(changed)).toEqual(["expired"]);
    expect(changed.textChanged).toBe(true);
    expect(changed.validityChanged).toBe(true);
    expect(changed.sourcesChanged).toBe(true);
    expect(handoffSourceDelta(changed)).toEqual({
      previous: ["ep-winter-place"],
      current: ["ep-moved"],
      removed: ["ep-winter-place"],
      added: ["ep-moved"],
    });
    expect(handoffDriftDifference(changed)).toContain("来源 UUID 从 ep-winter-place 变为 ep-moved");
    expect(handoffDriftDifference(changed)).toContain("已经过时");
    expect(handoffDriftMarks(background)).toEqual(["historical", "expired"]);
    expect(background.changed).toBe(false);
    expect(handoffDriftMarks(timedOut)).toEqual(["timeout"]);
    expect(handoffSourceDelta(timedOut).removed).toEqual([]);
    expect(handoffDriftDifference(timedOut)).toContain("超时");
    expect(handoffDriftMarks(offline)).toEqual(["unverifiable"]);
    expect(handoffDriftDifference(offline)).toContain("可以重新打开后再查");
    expect(handoffDriftRank(timedOut)).toBeLessThan(handoffDriftRank(offline));
    expect(handoffDriftRank(offline)).toBeLessThan(handoffDriftRank(changed));
    expect(handoffDriftRank(changed)).toBeLessThan(handoffDriftRank(background));
  });
});
