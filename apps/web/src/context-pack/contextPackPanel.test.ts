import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContextPackReady } from "./ContextPackPanel";
import type { ContextPackCitation, ContextPackResponse, ContextPackSectionName } from "./contextPackClient";

const SECTIONS: ContextPackResponse["sections"] = [
  { id: "current", title: "当前事实" },
  { id: "historical", title: "历史背景" },
  { id: "pending", title: "尚未生效" },
  { id: "expired", title: "已失效" },
  { id: "unverifiable", title: "无法核实" },
];

describe("上下文包弹窗", () => {
  it("默认可取消历史引用，复制下载按钮和预览是同一份全文", () => {
    installWindow(false);
    const pack = viewPack();
    const html = renderToStaticMarkup(createElement(ContextPackReady, { pack }));
    expect(html).toContain("这段说明只作历史对照");
    expect(html).toContain("取消勾选");
    expect(html).toContain("下载 .md");
    expect(html).toContain("复制给 Agent");
    expect(html).toContain("不能加入");
    expect(html).toContain("按事实 UUID 核实超时，不能加入交接。");
    expect(html).toContain(">取消勾选<");
    expect(html).not.toContain(">加入交接<");
    expect(html).toContain(pack.markdown);
    expect(html).toContain("完整预览。复制和下载都是这段全文。");
    expect(html.indexOf("当前事实")).toBeLessThan(html.indexOf("历史背景"));
    expect(html.indexOf("取消勾选")).toBeLessThan(html.indexOf("context-pack-preview"));
    expect(html.indexOf("context-pack-preview")).toBeLessThan(html.indexOf("下载 .md"));
  });

  it("没有可交接引用时给出空态，并且不能出现加入按钮", () => {
    installWindow(false);
    const pack = viewPack();
    const blocked: ContextPackResponse = {
      ...pack,
      citations: pack.citations
        .filter((item) => !item.selectable)
        .map((item) => ({ ...item, selectable: false, blockReason: item.blockReason ?? "不能加入" })),
    };
    const html = renderToStaticMarkup(createElement(ContextPackReady, { pack: blocked }));
    expect(html).toContain("没有可交接的引用");
    expect(html).not.toContain(">取消勾选<");
    expect(html).not.toContain(">加入交接<");
    expect(html).toContain("不能加入");
    expect(html).toContain("南窗事实不该进北窗");
    expect(html).toContain(pack.markdown);
    expect(html).toContain("下载 .md");
  });

  it("窄屏保留详情关闭、方向键列表和下载按钮", () => {
    installWindow(true);
    const html = renderToStaticMarkup(createElement(ContextPackReady, { pack: viewPack() }));
    expect(html).toContain("关闭详情");
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain("取消勾选");
    expect(html).toContain("下载 .md");
    expect(html.indexOf('role="option"')).toBeLessThan(html.indexOf("关闭详情"));
    expect(html.indexOf("关闭详情")).toBeLessThan(html.indexOf("下载 .md"));
  });
});

function installWindow(narrow: boolean) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      matchMedia: () => ({
        matches: narrow,
        addEventListener() {},
        removeEventListener() {},
      }),
    },
  });
}

function viewPack(): ContextPackResponse {
  return {
    draftId: "cccccccc-cccc-4ccc-8ccc-cccccccccc21",
    projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb21",
    projectName: "引用复核样例",
    groupId: "main",
    generatedAt: "2026-11-30T04:00:00.000Z",
    mode: "sample",
    markdown: "FULL_PREVIEW_MARKDOWN",
    counts: { current: 1, historical: 1, pending: 0, expired: 1, unverifiable: 2, offline: 0 },
    omitted: { current: 0, historical: 0, pending: 0, expired: 0, unverifiable: 0, total: 0 },
    charLimit: 16_000,
    preamble: "# 项目上下文包",
    sections: SECTIONS,
    citations: [
      row({
        factUuid: "cccccccc-cccc-4ccc-8ccc-cccccccccc01",
        section: "current",
        mark: "仍有效",
        text: "样例任务仍通过回环控制台读取共享记忆。",
        selectable: true,
      }),
      row({
        factUuid: "cccccccc-cccc-4ccc-8ccc-cccccccccc02",
        section: "historical",
        mark: "历史背景",
        text: "这段说明只作历史对照，有效期在保存前已经结束。",
        selectable: true,
        reviewHint: "选中的历史背景仍写在「历史背景」。即使当前已经失效，也不进入当前事实。",
      }),
      row({
        factUuid: "cccccccc-cccc-4ccc-8ccc-cccccccccc05",
        section: "unverifiable",
        mark: "无法核实·超时",
        text: "按这条 UUID 再读会超时。",
        selectable: false,
        blockReason: "按事实 UUID 核实超时，不能加入交接。",
      }),
      row({
        factUuid: "cccccccc-cccc-4ccc-8ccc-cccccccccc06",
        section: "unverifiable",
        mark: "无法核实·分组不符",
        text: "南窗事实不该进北窗。",
        selectable: false,
        blockReason: "这条引用的分组和草稿冻结分组不一致，不能加入交接。",
      }),
    ],
  };
}

function row(input: {
  factUuid: string;
  section: ContextPackSectionName;
  mark: string;
  text: string;
  selectable: boolean;
  blockReason?: string;
  reviewHint?: string;
}): ContextPackCitation {
  return {
    factUuid: input.factUuid,
    section: input.section,
    mark: input.mark,
    note: "标识说明",
    name: "关系",
    text: input.text,
    alternate: null,
    savedValidity: "2026/04/01 00:00:00（北京时间）起",
    currentValidity: "2026/04/01 00:00:00（北京时间）起",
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
    rest: `   事实 UUID：${input.factUuid}`,
  };
}
