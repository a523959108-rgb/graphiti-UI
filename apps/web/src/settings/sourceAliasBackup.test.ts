import { describe, expect, it } from "vitest";
import { previewSourceAliasImport } from "@graphiti-ui/domain";
import { aliasImportCanApply, aliasImportRequest, aliasRestoreNotice, parseAliasBackupText } from "./sourceAliasBackup";

describe("来源别名备份", () => {
  it("畸形文本不会生成导入请求", () => {
    expect(() => parseAliasBackupText("{")).toThrow(/合法的 JSON/);
    expect(() => parseAliasBackupText("sk-abcdefghij")).toThrow(/已保留现有映射/);
  });

  it("导入请求只带映射文档、对照版本和勾选的冲突", () => {
    const request = aliasImportRequest({
      baseRevision: "abc",
      document: { version: 1, aliases: [{ sourceDescription: "desk-note", agentName: "书房助手" }] },
      overwrite: ["desk-note"],
      groupId: "main",
    });
    expect(request.path).toBe("/api/source-aliases/import");
    expect(request.body).toEqual({
      baseRevision: "abc",
      document: { version: 1, aliases: [{ sourceDescription: "desk-note", agentName: "书房助手" }] },
      overwrite: ["desk-note"],
      groupId: "main",
    });
    expect(request.body).not.toHaveProperty("path");
    expect(request.body).not.toHaveProperty("filePath");
  });

  it("没有新增且没有勾选冲突时不能写入", () => {
    const preview = previewSourceAliasImport(
      [{ sourceDescription: "desk-note", agentName: "甲" }],
      {
        version: 1,
        aliases: [
          { sourceDescription: "desk-note", agentName: "乙" },
          { sourceDescription: "desk-note", agentName: "甲" },
        ],
      },
    );
    expect(preview.conflicts).toHaveLength(0);
    expect(preview.duplicates).toEqual([{ sourceDescription: "desk-note", agentName: "甲" }]);
    expect(aliasImportCanApply(preview, [])).toBe(false);

    const conflict = previewSourceAliasImport([{ sourceDescription: "desk-note", agentName: "甲" }], {
      version: 1,
      aliases: [{ sourceDescription: "desk-note", agentName: "乙" }],
    });
    expect(aliasImportCanApply(conflict, [])).toBe(false);
    expect(aliasImportCanApply(conflict, ["desk-note"])).toBe(true);
    expect(aliasImportCanApply(conflict, ["desk-note-extra"])).toBe(false);
  });

  it("没有留下的冲突时，不说未勾选了 0 条", () => {
    const kept = aliasRestoreNotice({
      added: 1,
      overwritten: 0,
      kept: 1,
      duplicates: 1,
      rejected: [{ index: 4, reason: "来源说明 看起来像密钥，已拒绝保存" }],
    });
    expect(kept).toContain("未勾选的 1 条冲突仍用已保存的名称");
    expect(kept).toContain("1 条格式不对或像密钥，没有写入");
    const overwritten = aliasRestoreNotice({
      added: 0,
      overwritten: 1,
      kept: 0,
      duplicates: 2,
      rejected: [],
    });
    expect(overwritten).toBe("已写入：新增 0 条，覆盖 1 条。打开活动就能看到新的来源标签。");
    expect(overwritten).not.toContain("未勾选的 0");
  });
});
