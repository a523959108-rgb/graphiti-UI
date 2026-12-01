import { describe, expect, it } from "vitest";
import {
  contextPackCanSelect,
  contextPackCopyText,
  contextPackDelivery,
  contextPackDownloadText,
  contextPackFileName,
  contextPackPreviewText,
  contextPackRequest,
  contextPackSelectableCitations,
  contextPackSelection,
  toggleContextPackCitation,
  type ContextPackCitation,
  type ContextPackResponse,
  type ContextPackSectionName,
} from "./contextPackClient";

const SECTIONS: ContextPackResponse["sections"] = [
  { id: "current", title: "当前事实" },
  { id: "historical", title: "历史背景" },
  { id: "pending", title: "尚未生效" },
  { id: "expired", title: "已失效" },
  { id: "unverifiable", title: "无法核实" },
];

const CURRENT = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const HISTORICAL = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
const PENDING = "cccccccc-cccc-4ccc-8ccc-cccccccccc03";
const EXPIRED = "cccccccc-cccc-4ccc-8ccc-cccccccccc04";
const TIMEOUT = "cccccccc-cccc-4ccc-8ccc-cccccccccc05";
const FOREIGN = "cccccccc-cccc-4ccc-8ccc-cccccccccc06";
const OFFLINE = "cccccccc-cccc-4ccc-8ccc-cccccccccc07";
const SUSPICIOUS = "cccccccc-cccc-4ccc-8ccc-cccccccccc08";
const DRAFT = "cccccccc-cccc-4ccc-8ccc-cccccccccc21";

describe("项目上下文包客户端", () => {
  it("复制文本就是预览文本，请求只带草稿编号", () => {
    const markdown = [
      "# 项目上下文包",
      "生成时间：2026/12/01 12:26:00（北京时间）",
      "## 当前事实",
      "1. 【仍有效】保持暖色纸面",
      "## 已失效",
      "（没有）",
      "## 省略条数",
      "当前事实 0，历史背景 0，已失效 0，无法核实 0，合计 0。",
    ].join("\n");
    expect(contextPackPreviewText({ markdown })).toBe(markdown);
    expect(contextPackCopyText({ markdown })).toBe(contextPackPreviewText({ markdown }));
    expect(contextPackDownloadText({ markdown })).toBe(contextPackPreviewText({ markdown }));
    const request = contextPackRequest("cccccccc-cccc-4ccc-8ccc-cccccccccc21");
    expect(request).toEqual({
      path: "/api/context-packs",
      body: { draftId: "cccccccc-cccc-4ccc-8ccc-cccccccccc21" },
    });
    expect(Object.keys(request.body)).toEqual(["draftId"]);
  });

  it("样例里取消一条历史引用后，复制和下载与预览逐字相同", () => {
    const pack = samplePack();
    const full = contextPackDelivery(pack, { kind: "full" });
    expect(full.text).toBe(pack.markdown);
    expect(full.copyText).toBe(full.downloadText);
    expect(full.copyText).toBe(full.text);
    expect(contextPackSelection(pack.citations, null)).toEqual({ kind: "full" });

    const excluded = toggleContextPackCitation(pack.citations, null, HISTORICAL);
    const selection = contextPackSelection(pack.citations, excluded);
    expect(selection).toEqual({ kind: "trimmed", factUuids: [CURRENT, PENDING] });
    const trimmed = contextPackDelivery(pack, selection);
    expect(trimmed.copyText).toBe(trimmed.downloadText);
    expect(trimmed.downloadText).toBe(trimmed.text);
    expect(trimmed.text).toBe(contextPackPreviewText(pack, selection));
    expect(trimmed.text.startsWith(pack.preamble)).toBe(true);
    expect(trimmed.text).not.toContain("SHOULD_NOT_LEAK");
    expect(trimmed.text).toContain("本次交接已选 2 条：当前事实 1，历史背景 0，尚未生效 1。");
    expect(trimmed.text).toContain("主动拿掉 1 条可交接引用");
    expect(trimmed.text).toContain("已失效 1 条、无法核实 3 条（其中离线 1 条）不能加入，也不会写成当前事实。");
    expect(trimmed.text).toContain("尚未生效的引用写在「尚未生效」，不进入当前事实。");
    expect(trimmed.text).not.toContain("选中的历史背景仍写在「历史背景」");
    expect(trimmed.text).toContain("样例任务仍通过回环控制台读取共享记忆。");
    expect(trimmed.text).not.toContain("这段说明只作历史对照");
    expect(section(trimmed.text, "历史背景")).toContain("（没有）");
    expect(section(trimmed.text, "当前事实")).not.toContain("这段说明只作历史对照");
    expect(trimmed.fileName).toBe(contextPackFileName({ draftId: DRAFT }));
    expect(contextPackFileName({ draftId: "../secret" })).toBe("context-pack-draft.md");
    const restored = toggleContextPackCitation(pack.citations, excluded, HISTORICAL);
    expect(restored).toBeNull();
    expect(contextPackPreviewText(pack, contextPackSelection(pack.citations, restored))).toBe(pack.markdown);
  });

  it("无法核实、跨分组、离线、已失效和依据已变的引用无法被加入", () => {
    const pack = samplePack();
    for (const id of [EXPIRED, TIMEOUT, FOREIGN, OFFLINE, SUSPICIOUS]) {
      expect(contextPackCanSelect(pack.citations.find((item) => item.factUuid === id)!)).toBe(false);
      expect(toggleContextPackCitation(pack.citations, null, id)).toBeNull();
    }
    const attacked = contextPackPreviewText(pack, {
      kind: "trimmed",
      factUuids: [CURRENT, EXPIRED, TIMEOUT, FOREIGN, OFFLINE, SUSPICIOUS],
    });
    expect(attacked).toContain("样例任务仍通过回环控制台读取共享记忆。");
    expect(attacked).toContain("本次交接已选 1 条：当前事实 1，历史背景 0，尚未生效 0。");
    expect(attacked).not.toContain("样例窗口已经关闭");
    expect(attacked).not.toContain("按这条 UUID 再读会超时");
    expect(attacked).not.toContain("南窗事实不该进北窗");
    expect(attacked).not.toContain("服务没有返回时保留的旧快照");
    expect(attacked).not.toContain("复核后的新依据");
    expect(section(attacked, "当前事实")).not.toContain("无法核实");
    expect(section(attacked, "当前事实")).not.toContain("已失效");

    const forged = {
      ...pack.citations.find((item) => item.factUuid === EXPIRED)!,
      selectable: true,
      blockReason: null,
    };
    expect(contextPackCanSelect(forged)).toBe(false);
    const suspiciousForged = {
      ...pack.citations.find((item) => item.factUuid === SUSPICIOUS)!,
      selectable: true,
    };
    expect(contextPackCanSelect(suspiciousForged)).toBe(false);
  });

  it("没有可交接引用时不能切成裁剪预览", () => {
    const pack = samplePack();
    const blocked = {
      ...pack,
      citations: pack.citations.map((item) => ({ ...item, selectable: false, blockReason: item.blockReason ?? "不能加入" })),
    };
    expect(contextPackSelectableCitations(blocked.citations)).toEqual([]);
    expect(contextPackSelection(blocked.citations, new Set([CURRENT]))).toEqual({ kind: "full" });
    expect(contextPackPreviewText(blocked, { kind: "full" })).toBe(blocked.markdown);
  });

  it("裁剪超出上限时整条省略，并且不把被省略的引用写进当前事实", () => {
    const pack = samplePack();
    const long = "纸".repeat(180);
    const first = citation({
      factUuid: CURRENT,
      section: "current",
      mark: "仍有效",
      text: `第一条 ${long}`,
      selectable: true,
    });
    const second = citation({
      factUuid: PENDING,
      section: "pending",
      mark: "尚未生效",
      text: `第二条 ${long}`,
      selectable: true,
    });
    const tight = {
      ...pack,
      charLimit: 900,
      preamble: "头".repeat(80),
      citations: [first, second],
      counts: { ...pack.counts, current: 1, historical: 0, pending: 1, expired: 0, unverifiable: 0, offline: 0 },
    };
    const text = contextPackPreviewText(tight, { kind: "trimmed", factUuids: [CURRENT, PENDING] });
    expect(text.length).toBeLessThanOrEqual(tight.charLimit);
    expect(text).toContain("合计");
    const written = [CURRENT, PENDING].filter((id) => text.includes(id));
    expect(written.length).toBe(1);
    expect(text).toContain("省略 1 条");
  });
});

function samplePack(): ContextPackResponse {
  const citations = [
    citation({
      factUuid: CURRENT,
      section: "current",
      mark: "仍有效",
      text: "派单引用探针乙：样例任务仍通过回环控制台读取共享记忆。",
      selectable: true,
    }),
    citation({
      factUuid: HISTORICAL,
      section: "historical",
      mark: "历史背景",
      text: "派单引用探针丁：这段说明只作历史对照，有效期在保存前已经结束。",
      selectable: true,
      reviewHint: "选中的历史背景仍写在「历史背景」。即使当前已经失效，也不进入当前事实。",
      currentValidity: "2025/01/01 00:00:00（北京时间）至 2026/01/01 00:00:00（北京时间）（已失效）",
    }),
    citation({
      factUuid: PENDING,
      section: "pending",
      mark: "尚未生效",
      text: "派单引用探针：这条说明尚未生效。",
      selectable: true,
      reviewHint: "尚未生效的引用写在「尚未生效」，不进入当前事实。",
    }),
    citation({
      factUuid: EXPIRED,
      section: "expired",
      mark: "已失效",
      text: "派单引用探针丙：样例窗口已经关闭。",
      selectable: false,
      blockReason: "这条引用已经失效，不能当作当前证据加入。",
    }),
    citation({
      factUuid: TIMEOUT,
      section: "unverifiable",
      mark: "无法核实·超时",
      text: "派单引用探针：保存草稿时记下的说明。按这条 UUID 再读会超时。",
      selectable: false,
      blockReason: "按事实 UUID 核实超时，不能加入交接。",
    }),
    citation({
      factUuid: FOREIGN,
      section: "unverifiable",
      mark: "无法核实·分组不符",
      text: "南窗事实不该进北窗。",
      selectable: false,
      blockReason: "这条引用的分组和草稿冻结分组不一致，不能加入交接。",
    }),
    citation({
      factUuid: OFFLINE,
      section: "unverifiable",
      mark: "无法核实·离线",
      text: "上下文包探针：服务没有返回时保留的旧快照。",
      selectable: false,
      blockReason: "服务没有返回这条引用。离线不能当作当前证据加入。",
    }),
    citation({
      factUuid: SUSPICIOUS,
      section: "current",
      mark: "仍有效",
      text: "复核后的新依据，和保存时不一样。",
      selectable: false,
      blockReason: "依据或来源和保存时的快照不一致，不能当作当前证据加入。",
    }),
  ];
  return {
    draftId: DRAFT,
    projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb21",
    projectName: "引用复核样例",
    groupId: "main",
    generatedAt: "2026-11-30T04:00:00.000Z",
    mode: "sample",
    markdown: "SHOULD_NOT_LEAK\n# 完整预览",
    counts: { current: 2, historical: 1, pending: 1, expired: 1, unverifiable: 3, offline: 1 },
    omitted: { current: 0, historical: 0, pending: 0, expired: 0, unverifiable: 0, total: 0 },
    charLimit: 16_000,
    preamble: ["# 项目上下文包", "数据来源：样例内存。", "按已保存草稿的冻结项目和分组做只读复核。"].join("\n"),
    sections: SECTIONS,
    citations,
  };
}

function citation(input: {
  factUuid: string;
  section: ContextPackSectionName;
  mark: string;
  text: string;
  selectable: boolean;
  blockReason?: string | null;
  reviewHint?: string | null;
  currentValidity?: string;
}): ContextPackCitation {
  return {
    factUuid: input.factUuid,
    section: input.section,
    mark: input.mark,
    note: "标识说明",
    name: "关系",
    text: input.text,
    alternate: null,
    savedValidity: "2026/04/01 00:00:00（北京时间）起，当前有效",
    currentValidity: input.currentValidity ?? "2026/04/01 00:00:00（北京时间）起，当前有效",
    savedSourceUuids: ["dddddddd-dddd-4ddd-8ddd-dddddddddd01"],
    currentSourceUuids: ["dddddddd-dddd-4ddd-8ddd-dddddddddd01"],
    sources: [
      {
        uuid: "dddddddd-dddd-4ddd-8ddd-dddddddddd01",
        createdAt: "2026-04-01T00:00:00.000Z",
        createdAtText: "2026/04/01 08:00:00（北京时间）",
      },
    ],
    selectable: input.selectable,
    blockReason: input.blockReason ?? null,
    reviewHint: input.reviewHint ?? null,
    lead: `【${input.mark}】${input.text}`,
    rest: `   标识说明：标识说明\n   事实 UUID：${input.factUuid}`,
  };
}

function section(markdown: string, title: string): string {
  const marker = `## ${title}\n`;
  const start = markdown.indexOf(marker);
  expect(start, title).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + marker.length);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}
