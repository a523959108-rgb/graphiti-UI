import { describe, expect, it } from "vitest";
import { contextPackCopyText, contextPackPreviewText, contextPackRequest } from "./contextPackClient";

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
    const request = contextPackRequest("cccccccc-cccc-4ccc-8ccc-cccccccccc21");
    expect(request).toEqual({
      path: "/api/context-packs",
      body: { draftId: "cccccccc-cccc-4ccc-8ccc-cccccccccc21" },
    });
    expect(Object.keys(request.body)).toEqual(["draftId"]);
  });
});
