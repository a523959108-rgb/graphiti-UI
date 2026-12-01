import { describe, expect, it } from "vitest";
import { SettingsError } from "./errors.js";
import {
  SAMPLE_REVIEW_DUPLICATE,
  TASK_PREP_CURRENT_EXPIRED_AT,
  TASK_PREP_NORTH_CURRENT,
  TASK_PREP_NORTH_EPISODES,
  TASK_PREP_NORTH_GROUP,
  TASK_PREP_NORTH_HISTORY,
  TASK_PREP_NORTH_UNSELECTED,
  TASK_PREP_QUERY,
  TASK_PREP_SOUTH_CURRENT,
  TASK_PREP_SOUTH_EPISODE,
  TASK_PREP_SOUTH_GROUP,
  SampleMemory,
  createSampleSeed,
} from "./sample.js";
import {
  TASK_HISTORICAL_MARK,
  TaskPrepBook,
  buildTaskBrief,
  parseTaskFact,
  parseTaskPrepFile,
  retainTaskSelection,
  visibleTaskFacts,
} from "./taskPrep.js";
import { temporalPhase } from "./temporal.js";
import type { MemoryFact } from "./types.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const SECRET = "sk-abcdefghij";

function byUuid(uuid: string): MemoryFact {
  const fact = createSampleSeed(NOW).facts.find((item) => item.uuid === uuid);
  if (!fact) throw new Error(`缺少样例事实 ${uuid}`);
  return fact;
}

function snapshot(fact: MemoryFact, historical: boolean) {
  return parseTaskFact(
    {
      uuid: fact.uuid,
      fact: fact.fact,
      name: fact.name,
      groupId: fact.group_id,
      validAt: fact.valid_at,
      invalidAt: fact.invalid_at,
      episodes: fact.episodes,
      temporal: "expired",
      historical,
      apiKey: SECRET,
      fact_embedding: [1, 2, 3],
    },
    fact.group_id,
    NOW,
  );
}

describe("任务准备样例", () => {
  it("把新事实接在原有样例之后，并且按分组检索", () => {
    const facts = createSampleSeed(NOW).facts;
    expect(facts[0]?.uuid).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1");
    const reviewAt = facts.findIndex((fact) => fact.uuid === SAMPLE_REVIEW_DUPLICATE[1]);
    const prepAt = facts.findIndex((fact) => fact.uuid === TASK_PREP_NORTH_CURRENT[0]);
    expect(reviewAt).toBeGreaterThan(0);
    expect(prepAt).toBeGreaterThan(reviewAt);
    expect(facts.slice(-5).map((fact) => fact.uuid)).toEqual([
      TASK_PREP_NORTH_CURRENT[0],
      TASK_PREP_NORTH_CURRENT[1],
      TASK_PREP_NORTH_UNSELECTED,
      TASK_PREP_NORTH_HISTORY,
      TASK_PREP_SOUTH_CURRENT,
    ]);

    const memory = new SampleMemory(NOW);
    const north = memory.searchFacts(TASK_PREP_QUERY, TASK_PREP_NORTH_GROUP, 20);
    expect(north.map((fact) => fact.uuid)).toEqual([
      ...TASK_PREP_NORTH_CURRENT,
      TASK_PREP_NORTH_UNSELECTED,
      TASK_PREP_NORTH_HISTORY,
    ]);
    expect(memory.searchFacts(TASK_PREP_QUERY, TASK_PREP_SOUTH_GROUP, 20).map((fact) => fact.uuid)).toEqual([
      TASK_PREP_SOUTH_CURRENT,
    ]);
    expect(memory.searchFacts(TASK_PREP_QUERY, "main", 20)).toEqual([]);

    const current = byUuid(TASK_PREP_NORTH_CURRENT[0]);
    expect(current.expired_at).toBe(TASK_PREP_CURRENT_EXPIRED_AT);
    expect(temporalPhase(current.valid_at, current.invalid_at, NOW)).toBe("current");
    const history = byUuid(TASK_PREP_NORTH_HISTORY);
    expect(temporalPhase(history.valid_at, history.invalid_at, NOW)).toBe("expired");
  });
});

describe("任务草稿", () => {
  it("复制文本只包含勾选的事实，历史项有标记，另一分组进不来", () => {
    const selected = [
      snapshot(byUuid(TASK_PREP_NORTH_CURRENT[0]), false),
      snapshot(byUuid(TASK_PREP_NORTH_CURRENT[1]), false),
      snapshot(byUuid(TASK_PREP_NORTH_HISTORY), true),
    ];
    expect(selected[0]).not.toHaveProperty("apiKey");
    expect(selected[0]).not.toHaveProperty("fact_embedding");
    const skipped = byUuid(TASK_PREP_NORTH_UNSELECTED);
    const south = byUuid(TASK_PREP_SOUTH_CURRENT);
    const brief = buildTaskBrief({
      projectName: "北窗控制台",
      groupId: TASK_PREP_NORTH_GROUP,
      codyncBot: "north-bot",
      workdir: "/tmp/north",
      goal: "守住北窗已经生效的决定。",
      acceptance: "复制出来的任务只包含勾选的三条。",
      constraints: "不派单，也不改工作台导航。",
      facts: selected,
    });
    expect(brief).toContain("尚未派发给 Codync");
    expect(brief).toContain("选中的事实（3 条）");
    expect(brief.match(/【当前有效】/g)).toHaveLength(2);
    expect(brief.match(new RegExp(`【${TASK_HISTORICAL_MARK}】`, "g"))).toHaveLength(1);
    expect(brief).toContain("北京时间");
    for (const fact of selected) {
      expect(brief).toContain(fact.fact);
      expect(brief).toContain(fact.uuid);
      expect(brief).toContain(fact.episodes[0]);
    }
    expect(brief).not.toContain(skipped.fact);
    expect(brief).not.toContain(skipped.uuid);
    expect(brief).not.toContain(south.fact);
    expect(brief).not.toContain(south.uuid);
    expect(brief).not.toContain(TASK_PREP_SOUTH_EPISODE);
    expect(brief).toContain(TASK_PREP_NORTH_EPISODES[3]);

    expect(() => snapshot(south, false)).not.toThrow();
    expect(() => parseTaskFact(snapshot(south, false), TASK_PREP_NORTH_GROUP, NOW)).toThrow(/不属于这份草稿的分组/);
    expect(() => snapshot(byUuid(TASK_PREP_NORTH_HISTORY), false)).toThrow(/历史背景/);
    expect(() => snapshot(byUuid(TASK_PREP_NORTH_CURRENT[0]), true)).toThrow(/不能标成历史背景/);
  });

  it("改项目配置后，已生成草稿仍用创建时的分组和目标", () => {
    const book = new TaskPrepBook(() => NOW);
    const project = book.createProject({
      name: "北窗控制台",
      groupId: TASK_PREP_NORTH_GROUP,
      codyncBot: "north-bot",
      workdir: "/tmp/north",
      apiKey: SECRET,
      token: SECRET,
    });
    expect(project).not.toHaveProperty("apiKey");
    const draft = book.createDraft({
      projectId: project.id,
      goal: "守住北窗已经生效的决定。",
      acceptance: "只带勾选的三条。",
      constraints: "不派单。",
      facts: [
        snapshot(byUuid(TASK_PREP_NORTH_CURRENT[0]), false),
        snapshot(byUuid(TASK_PREP_NORTH_CURRENT[1]), false),
        snapshot(byUuid(TASK_PREP_NORTH_HISTORY), true),
      ],
    });
    const renamed = book.updateProject(project.id, {
      name: "北窗改名",
      groupId: TASK_PREP_SOUTH_GROUP,
      codyncBot: "south-bot",
      workdir: "/tmp/south",
    });
    expect(renamed.groupId).toBe(TASK_PREP_SOUTH_GROUP);
    const kept = book.listDrafts()[0];
    expect(kept?.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(kept?.codyncBot).toBe("north-bot");
    expect(kept?.workdir).toBe("/tmp/north");
    expect(kept?.projectName).toBe("北窗控制台");
    expect(buildTaskBrief(kept!).includes("south-bot")).toBe(false);
    expect(buildTaskBrief(kept!).includes(TASK_PREP_SOUTH_GROUP)).toBe(false);

    const edited = book.updateDraft(draft.id, {
      projectId: project.id,
      groupId: TASK_PREP_SOUTH_GROUP,
      codyncBot: "south-bot",
      workdir: "/tmp/south",
      projectName: "北窗改名",
      goal: "目标改了一句。",
      acceptance: "只带勾选的三条。",
      constraints: "不派单。",
      facts: draft.facts,
      password: SECRET,
      startCommand: ["npm", "start"],
    });
    expect(edited.goal).toBe("目标改了一句。");
    expect(edited.groupId).toBe(TASK_PREP_NORTH_GROUP);
    expect(edited.codyncBot).toBe("north-bot");
    expect(edited.workdir).toBe("/tmp/north");
    expect(edited.projectName).toBe("北窗控制台");
    expect(edited.facts).toHaveLength(3);
    expect(edited).not.toHaveProperty("password");
  });

  it("读回文件时丢掉未声明字段，并保留保存时的时间状态", () => {
    const book = new TaskPrepBook(() => NOW);
    const project = book.createProject({
      name: "北窗控制台",
      groupId: ` ${TASK_PREP_NORTH_GROUP} `,
      codyncBot: "north-bot",
      workdir: "/tmp/north",
    });
    const draft = book.createDraft({
      projectId: project.id,
      goal: "守住决定。",
      acceptance: "三条都在。",
      constraints: "不派单。",
      facts: [snapshot(byUuid(TASK_PREP_NORTH_CURRENT[0]), false)],
    });
    const parsed = parseTaskPrepFile({
      version: 1,
      apiKey: SECRET,
      token: SECRET,
      password: SECRET,
      startCommand: ["npm"],
      projects: [{ ...project, embedding: [1], secret: SECRET }],
      drafts: [{ ...draft, facts: [{ ...draft.facts[0], fact_embedding: [1], apiKey: SECRET }] }],
    });
    expect(JSON.stringify(parsed)).not.toContain("apiKey");
    expect(JSON.stringify(parsed)).not.toContain("fact_embedding");
    expect(JSON.stringify(parsed)).not.toContain(SECRET);
    expect(parsed.drafts[0]?.facts[0]?.temporal).toBe("current");
    expect(parsed.drafts[0]?.facts[0]?.historical).toBe(false);
    expect(parsed.projects[0]?.groupId).toBe(TASK_PREP_NORTH_GROUP);

    expect(() => book.createProject({ name: `名称 ${SECRET}`, groupId: "main", codyncBot: "bot", workdir: "/tmp" })).toThrow(
      SettingsError,
    );
    expect(book.listProjects()).toHaveLength(1);
  });

  it("默认先看当前有效，重跑搜索仍留着已选项", () => {
    const facts = [
      { uuid: TASK_PREP_NORTH_HISTORY, temporal: "expired" as const },
      { uuid: TASK_PREP_NORTH_CURRENT[0], temporal: "current" as const },
      { uuid: "pending-1", temporal: "pending" as const },
    ];
    expect(visibleTaskFacts(facts, false).map((fact) => fact.uuid)).toEqual([TASK_PREP_NORTH_CURRENT[0]]);
    expect(visibleTaskFacts(facts, true).map((fact) => fact.uuid)).toEqual([
      TASK_PREP_NORTH_CURRENT[0],
      "pending-1",
      TASK_PREP_NORTH_HISTORY,
    ]);
    const selected = [
      { uuid: TASK_PREP_NORTH_CURRENT[0], fact: "旧正文" },
      { uuid: TASK_PREP_NORTH_HISTORY, fact: "历史正文" },
    ];
    const incoming = [
      { uuid: TASK_PREP_NORTH_CURRENT[0], fact: "新正文" },
      { uuid: TASK_PREP_SOUTH_CURRENT, fact: "不该自动勾上" },
    ];
    expect(retainTaskSelection(selected, incoming)).toEqual([
      { uuid: TASK_PREP_NORTH_CURRENT[0], fact: "新正文" },
      { uuid: TASK_PREP_NORTH_HISTORY, fact: "历史正文" },
    ]);
  });

  it("输出里的密钥会被脱敏", () => {
    const brief = buildTaskBrief({
      projectName: "北窗",
      groupId: "main",
      codyncBot: "bot",
      workdir: "/tmp",
      goal: `不要把 ${SECRET} 贴出去`,
      acceptance: "验收",
      constraints: "约束",
      facts: [],
    });
    expect(brief).not.toContain(SECRET);
    expect(brief).toContain("[已隐藏]");
  });
});
