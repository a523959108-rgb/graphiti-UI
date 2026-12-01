import { describe, expect, it } from "vitest";
import {
  CITATION_BUCKET_LABEL,
  CITATION_EXPIRED_AT_NOTE,
  CITATION_KEEP_SNAPSHOT_NOTE,
  applyCitationUpdates,
  checkCitations,
  createCitationSampleDraft,
  isCitationLookupTimeout,
  observationFromFact,
  parseCitationSnapshots,
  type CitationKnownSource,
  type CitationObservation,
} from "./citationCheck.js";
import { McpCallError, SettingsError } from "./errors.js";
import {
  SAMPLE_CITATION_BACKGROUND_INVALID_AT,
  SAMPLE_CITATION_BURIED,
  SAMPLE_CITATION_BURIED_TEXT,
  SAMPLE_CITATION_CURRENT,
  SAMPLE_CITATION_CURRENT_TEXT,
  SAMPLE_CITATION_EPISODE_BACKGROUND,
  SAMPLE_CITATION_EPISODE_CLOSED,
  SAMPLE_CITATION_EPISODE_OPEN,
  SAMPLE_CITATION_EXPIRED,
  SAMPLE_CITATION_EXPIRED_AT,
  SAMPLE_CITATION_EXPIRED_NOW,
  SAMPLE_CITATION_EXPIRED_THEN,
  SAMPLE_CITATION_HISTORICAL,
  SAMPLE_CITATION_QUERY,
  SAMPLE_CITATION_TIMEOUT,
  SAMPLE_CITATION_TIMEOUT_TEXT,
  SAMPLE_CITATION_TOP_K,
  SampleMemory,
} from "./sample.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");

function sources(): CitationKnownSource[] {
  return [
    {
      groupId: "main",
      uuid: SAMPLE_CITATION_EPISODE_OPEN,
      content: "当时还开着。",
      name: "派单引用·当时还开着",
      sourceDescription: "派单引用·当时还开着",
      createdAt: "2026-04-01T00:00:00.000Z",
    },
    {
      groupId: "main",
      uuid: SAMPLE_CITATION_EPISODE_CLOSED,
      content: "窗口已经关闭。",
      name: "派单引用·窗口已关闭",
      sourceDescription: "派单引用·窗口已关闭",
      createdAt: "2026-06-01T00:00:00.000Z",
    },
    {
      groupId: "main",
      uuid: SAMPLE_CITATION_EPISODE_BACKGROUND,
      content: "主动留作历史背景。",
      name: "派单引用·历史背景",
      sourceDescription: "派单引用·历史背景",
      createdAt: "2025-01-01T00:00:00.000Z",
    },
  ];
}

function observationsFor(memory: SampleMemory, drafts = createCitationSampleDraft()): CitationObservation[] {
  return drafts.map((snapshot) => {
    try {
      return observationFromFact(memory.readCitationFact(snapshot.factUuid, snapshot.groupId));
    } catch (error) {
      if (isCitationLookupTimeout(error)) return { failure: "timeout", fact: null };
      return { failure: "unavailable", fact: null };
    }
  });
}

describe("派单前引用检查", () => {
  it("仍有效、后来失效、主动历史背景、超时，以及跌出 Top K 的事实仍按 UUID 核实", () => {
    const memory = new SampleMemory(NOW);
    const ranked = memory.searchFacts(SAMPLE_CITATION_QUERY, "main", SAMPLE_CITATION_TOP_K);
    expect(ranked.map((fact) => fact.uuid)).not.toContain(SAMPLE_CITATION_BURIED);
    expect(ranked).toHaveLength(SAMPLE_CITATION_TOP_K);

    const drafts = createCitationSampleDraft();
    const report = checkCitations({
      snapshots: drafts,
      observations: observationsFor(memory, drafts),
      sources: sources(),
      now: NOW,
    });

    const current = report.items.find((item) => item.factUuid === SAMPLE_CITATION_CURRENT);
    expect(current?.bucket).toBe("current");
    expect(current?.lookupFailure).toBeNull();
    expect(current?.verdictLabel).toBe(CITATION_BUCKET_LABEL.current);
    expect(current?.changed).toBe(false);
    expect(current?.keepSnapshot).toBe(false);
    expect(current?.current?.fact).toBe(SAMPLE_CITATION_CURRENT_TEXT);
    expect(current?.previousSources[0]?.content).toBe("当时还开着。");

    const expired = report.items.find((item) => item.factUuid === SAMPLE_CITATION_EXPIRED);
    expect(expired?.bucket).toBe("expired");
    expect(expired?.verdict).toBe("expired");
    expect(expired?.historicalBackground).toBe(false);
    expect(expired?.previous.fact).toBe(SAMPLE_CITATION_EXPIRED_THEN);
    expect(expired?.previous.invalidAt).toBeNull();
    expect(expired?.current?.fact).toBe(SAMPLE_CITATION_EXPIRED_NOW);
    expect(expired?.current?.invalidAt).toBe(SAMPLE_CITATION_EXPIRED_AT);
    expect(expired?.textChanged).toBe(true);
    expect(expired?.validityChanged).toBe(true);
    expect(expired?.sourcesChanged).toBe(true);
    expect(expired?.previousSources.map((source) => source.uuid)).toEqual([SAMPLE_CITATION_EPISODE_OPEN]);
    expect(expired?.currentSources.map((source) => source.uuid)).toEqual([SAMPLE_CITATION_EPISODE_CLOSED]);
    expect(expired?.currentSources[0]?.content).toBe("窗口已经关闭。");

    const historical = report.items.find((item) => item.factUuid === SAMPLE_CITATION_HISTORICAL);
    expect(historical?.bucket).toBe("historical");
    expect(historical?.verdict).toBe("expired");
    expect(historical?.historicalLabel).toBe("当时主动选作历史背景");
    expect(historical?.changed).toBe(false);
    expect(historical?.current?.invalidAt).toBe(SAMPLE_CITATION_BACKGROUND_INVALID_AT);
    expect(report.summary.expired).toBe(1);
    expect(report.summary.historical).toBe(1);

    const timeout = report.items.find((item) => item.factUuid === SAMPLE_CITATION_TIMEOUT);
    expect(timeout?.bucket).toBe("unverifiable");
    expect(timeout?.verdictLabel).toBe("当前无法核实");
    expect(timeout?.keepSnapshot).toBe(true);
    expect(timeout?.lookupFailure).toBe("timeout");
    expect(timeout?.current).toBeNull();
    expect(timeout?.previous.fact).toBe(SAMPLE_CITATION_TIMEOUT_TEXT);
    expect(timeout?.detail).toContain(CITATION_KEEP_SNAPSHOT_NOTE);
    expect(memory.factByUuid(SAMPLE_CITATION_TIMEOUT, "main")).toBeNull();

    const buried = report.items.find((item) => item.factUuid === SAMPLE_CITATION_BURIED);
    expect(buried?.bucket).toBe("current");
    expect(buried?.current?.fact).toBe(SAMPLE_CITATION_BURIED_TEXT);
    expect(buried?.expiredAtNote).toBe(CITATION_EXPIRED_AT_NOTE);
    expect(buried?.verdict).toBe("current");

    expect(report.summary).toEqual({ current: 2, expired: 1, historical: 1, unverifiable: 1 });
  });

  it("用户点名更新时，无法核实的引用仍保留旧快照", () => {
    const memory = new SampleMemory(NOW);
    const drafts = createCitationSampleDraft();
    const report = checkCitations({
      snapshots: drafts,
      observations: observationsFor(memory, drafts),
      sources: sources(),
      now: NOW,
    });
    const applied = applyCitationUpdates(drafts, report, [
      { groupId: "main", factUuid: SAMPLE_CITATION_EXPIRED },
      { groupId: "main", factUuid: SAMPLE_CITATION_TIMEOUT },
      { groupId: "main", factUuid: SAMPLE_CITATION_CURRENT },
    ]);
    const expired = applied.citations.find((item) => item.factUuid === SAMPLE_CITATION_EXPIRED);
    const timeout = applied.citations.find((item) => item.factUuid === SAMPLE_CITATION_TIMEOUT);
    const current = applied.citations.find((item) => item.factUuid === SAMPLE_CITATION_CURRENT);
    expect(applied.updated.map((item) => item.factUuid)).toEqual([SAMPLE_CITATION_EXPIRED]);
    expect(expired?.fact).toBe(SAMPLE_CITATION_EXPIRED_NOW);
    expect(expired?.invalidAt).toBe(SAMPLE_CITATION_EXPIRED_AT);
    expect(expired?.episodeUuids).toEqual([SAMPLE_CITATION_EPISODE_CLOSED]);
    expect(expired?.historicalBackground).toBe(false);
    expect(timeout?.fact).toBe(SAMPLE_CITATION_TIMEOUT_TEXT);
    expect(timeout?.invalidAt).toBeNull();
    expect(applied.kept).toEqual([
      {
        groupId: "main",
        factUuid: SAMPLE_CITATION_TIMEOUT,
        reason: CITATION_KEEP_SNAPSHOT_NOTE,
      },
    ]);
    expect(current?.fact).toBe(SAMPLE_CITATION_CURRENT_TEXT);
  });

  it("没被选中的引用保持原快照，同一时刻的不同写法不算有效期变化", () => {
    const snapshot = createCitationSampleDraft()[0];
    if (!snapshot) throw new Error("缺少样例草稿");
    const shifted = {
      ...snapshot,
      validAt: "2026-04-01T00:00:00+08:00",
    };
    const report = checkCitations({
      snapshots: [shifted],
      observations: [
        observationFromFact(new SampleMemory(NOW).readCitationFact(SAMPLE_CITATION_CURRENT, "main")),
      ],
      sources: [],
      now: NOW,
    });
    expect(report.items[0]?.validityChanged).toBe(false);
    expect(report.items[0]?.currentSources[0]?.missingNote).toBe("这次没有读到该来源的正文，UUID 仍保留。");
    const applied = applyCitationUpdates([shifted], report, []);
    expect(applied.updated).toEqual([]);
    expect(applied.citations[0]).toEqual(shifted);
  });

  it("分组对不上、找不到、服务失败都无法核实；主动历史背景碰上超时仍留在无法核实", () => {
    const base = createCitationSampleDraft()[0];
    if (!base) throw new Error("缺少样例草稿");
    const historical = createCitationSampleDraft().find((item) => item.historicalBackground);
    if (!historical) throw new Error("缺少历史背景草稿");
    const report = checkCitations({
      snapshots: [base, base, historical],
      observations: [
        { failure: "group_mismatch", fact: null },
        { failure: "unavailable", fact: null },
        { failure: "timeout", fact: null },
      ],
      sources: sources(),
      now: NOW,
    });
    expect(report.items.map((item) => item.bucket)).toEqual(["unverifiable", "unverifiable", "unverifiable"]);
    expect(report.items.map((item) => item.lookupFailure)).toEqual(["group_mismatch", "unavailable", "timeout"]);
    expect(report.items[0]?.detail).toContain("不属于原来的分组");
    expect(report.items[1]?.detail).toContain("服务没有返回");
    expect(report.items[2]?.historicalBackground).toBe(true);
    expect(report.items[2]?.keepSnapshot).toBe(true);
    expect(report.summary.historical).toBe(0);
    expect(report.summary.unverifiable).toBe(3);
  });

  it("返回了另一条事实或另一个分组时不拿来覆盖草稿", () => {
    const snapshot = createCitationSampleDraft()[0];
    if (!snapshot) throw new Error("缺少样例草稿");
    const fact = new SampleMemory(NOW).readCitationFact(SAMPLE_CITATION_CURRENT, "main");
    if (!fact) throw new Error("缺少当前事实");
    const wrongUuid = observationFromFact({ ...fact, uuid: SAMPLE_CITATION_BURIED });
    const wrongGroup = observationFromFact({ ...fact, group_id: "lab" });
    const report = checkCitations({
      snapshots: [snapshot, snapshot],
      observations: [wrongUuid, wrongGroup],
      sources: [],
      now: NOW,
    });
    expect(report.items[0]?.detail).toContain("没有读到");
    expect(report.items[1]?.detail).toContain("不属于原来的分组");
    expect(report.items.every((item) => item.current === null)).toBe(true);
  });

  it("尚未生效仍算仍有效，expired_at 单独出现不把引用判成已失效", () => {
    const snapshot = createCitationSampleDraft().find((item) => item.factUuid === SAMPLE_CITATION_BURIED);
    if (!snapshot) throw new Error("缺少跌出 Top K 的草稿");
    const pending = {
      ...snapshot,
      factUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb47",
      validAt: "2027-01-01T00:00:00.000Z",
      invalidAt: null,
    };
    const fact = new SampleMemory(NOW).readCitationFact(SAMPLE_CITATION_BURIED, "main");
    const report = checkCitations({
      snapshots: [pending],
      observations: [
        observationFromFact(
          fact && {
            ...fact,
            uuid: pending.factUuid,
            valid_at: pending.validAt,
            invalid_at: null,
            expired_at: "2026-01-01T00:00:00.000Z",
            fact: pending.fact,
          },
        ),
      ],
      sources: [],
      now: NOW,
    });
    expect(report.items[0]?.verdict).toBe("current");
    expect(report.items[0]?.current?.temporal).toBe("pending");
    expect(report.items[0]?.expiredAtNote).toBe(CITATION_EXPIRED_AT_NOTE);
  });

  it("解析快照时丢掉重复项以外的多余字段，并拒绝像密钥的 UUID", () => {
    const parsed = parseCitationSnapshots([
      {
        groupId: "main",
        factUuid: SAMPLE_CITATION_CURRENT,
        fact: "  原文  ",
        name: "任务依据",
        validAt: "",
        invalidAt: null,
        episodeUuids: [SAMPLE_CITATION_EPISODE_OPEN, SAMPLE_CITATION_EPISODE_OPEN],
        historicalBackground: "yes",
        apiKey: "sk-test-secret",
      },
    ]);
    expect(parsed[0]).toEqual({
      groupId: "main",
      factUuid: SAMPLE_CITATION_CURRENT,
      fact: "原文",
      name: "任务依据",
      validAt: null,
      invalidAt: null,
      episodeUuids: [SAMPLE_CITATION_EPISODE_OPEN],
      historicalBackground: false,
    });
    expect(() =>
      parseCitationSnapshots([
        { groupId: "main", factUuid: "token: abcdefghijk", fact: "原文", historicalBackground: false },
      ]),
    ).toThrow(SettingsError);
    expect(() => parseCitationSnapshots([])).toThrow(/至少提供一条引用/);
  });

  it("样例超时是超时，普通 MCP 错误不是", () => {
    expect(isCitationLookupTimeout(new McpCallError("The operation was aborted due to timeout"))).toBe(true);
    const timeout = new Error("aborted");
    timeout.name = "TimeoutError";
    expect(isCitationLookupTimeout(timeout)).toBe(true);
    expect(isCitationLookupTimeout(new McpCallError("group missing"))).toBe(false);
  });
});
