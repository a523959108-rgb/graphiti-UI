import { describe, expect, it } from "vitest";
import { createActivitySample } from "./activitySample.js";
import { buildActivityFeed } from "./activity.js";
import { stampSourceDescription } from "./receipt.js";
import {
  SourceAliasBook,
  SourceAliasRevisionError,
  applySourceAliasImport,
  listSourceAliasRows,
  parseSourceAliasInput,
  parseSourceAliases,
  previewSourceAliasImport,
  resolveSourceWithAliases,
  sourceAliasExportText,
  sourceAliasId,
  sourceAliasRevision,
  type SourceAlias,
} from "./sourceAlias.js";
import {
  IMPORT_DRAFT_SOURCE_ID,
  IMPORT_MIGRATION_SOURCE_ID,
  UNKNOWN_SOURCE_LABEL,
} from "./sourceMap.js";
import type { MemoryEpisode } from "./types.js";

const MIGRATION = "local-agent-migration import-ready";
const DRAFT = "共享记忆-可导入事实草稿.md (2026-11-30)";
const SELFTEST = "graphiti-memory self-test";

function episode(partial: Partial<MemoryEpisode> & Pick<MemoryEpisode, "uuid" | "name">): MemoryEpisode {
  return {
    content: partial.content ?? "正文",
    created_at: partial.created_at === undefined ? "2026-11-30T00:00:00.000Z" : partial.created_at,
    source: partial.source ?? "text",
    source_description: partial.source_description ?? "",
    group_id: partial.group_id ?? "main",
    uuid: partial.uuid,
    name: partial.name,
  };
}

describe("来源别名", () => {
  it("用户映射优先，同一个 Agent 名称共用一个筛选项", () => {
    const aliases: SourceAlias[] = [
      { sourceDescription: MIGRATION, agentName: "导入助手" },
      { sourceDescription: DRAFT, agentName: "导入助手" },
    ];
    expect(resolveSourceWithAliases(`  ${MIGRATION}  `, aliases).id).toBe("alias:导入助手");
    expect(resolveSourceWithAliases(DRAFT, aliases)).toMatchObject({
      id: "alias:导入助手",
      label: "导入助手",
      kind: "agent",
    });
    const sample = createActivitySample();
    const feed = buildActivityFeed({ episodes: sample.episodes, groupId: "main", aliases });
    const merged = feed.sources.filter((source) => source.label === "导入助手");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: "alias:导入助手", count: 3, sourceDescription: "" });
    expect(feed.sources.find((source) => source.sourceDescription === SELFTEST)?.count).toBe(1);
    expect(feed.sources.find((source) => source.id === IMPORT_MIGRATION_SOURCE_ID)).toBeUndefined();
    expect(feed.sources.find((source) => source.id === IMPORT_DRAFT_SOURCE_ID)).toBeUndefined();

    const filtered = buildActivityFeed({
      episodes: sample.episodes,
      groupId: "main",
      aliases,
      sourceId: "alias:导入助手",
    });
    expect(filtered.items).toHaveLength(3);
    expect(filtered.items.every((item) => item.source.label === "导入助手")).toBe(true);
    expect(new Set(filtered.items.map((item) => item.source.sourceDescription))).toEqual(new Set([MIGRATION, DRAFT]));
    expect(filtered.sources.filter((source) => source.label === "导入助手")).toHaveLength(1);
  });

  it("没有用户别名时，两条手动导入仍然分开", () => {
    const sample = createActivitySample();
    const plain = buildActivityFeed({ episodes: sample.episodes, groupId: "main" });
    const empty = buildActivityFeed({ episodes: sample.episodes, groupId: "main", aliases: [] });
    expect(empty.sources.map((source) => source.id)).toEqual(plain.sources.map((source) => source.id));
    expect(plain.sources.map((source) => source.sourceDescription)).toEqual([MIGRATION, DRAFT, SELFTEST]);
  });

  it("取消映射后回到来源未知，未映射的也仍是来源未知", () => {
    const aliases: SourceAlias[] = [{ sourceDescription: MIGRATION, agentName: null }];
    const sample = createActivitySample();
    const feed = buildActivityFeed({ episodes: sample.episodes, groupId: "main", aliases });
    const migration = feed.items.filter((item) => item.source.sourceDescription === MIGRATION);
    expect(migration.every((item) => item.source.label === UNKNOWN_SOURCE_LABEL)).toBe(true);
    expect(feed.sources.find((source) => source.id === "unknown")).toMatchObject({ count: 2 });
    expect(feed.sources.find((source) => source.id === IMPORT_DRAFT_SOURCE_ID)?.label).toBe("手动导入");
    expect(resolveSourceWithAliases("没见过的说明", aliases).label).toBe(UNKNOWN_SOURCE_LABEL);
  });

  it("只做 trim 后全文相等，前缀接近的说明不归并", () => {
    const aliases: SourceAlias[] = [{ sourceDescription: "desk-note", agentName: "书房助手" }];
    const episodes = [
      episode({ uuid: "exact", name: "正好", source_description: "desk-note" }),
      episode({ uuid: "padded", name: "带空白", source_description: "  desk-note  " }),
      episode({ uuid: "prefix", name: "前缀", source_description: "desk-note-extra" }),
      episode({ uuid: "contains", name: "包含", source_description: "see desk-note" }),
    ];
    const feed = buildActivityFeed({ episodes, groupId: "main", aliases });
    expect(feed.sources.find((source) => source.label === "书房助手")?.count).toBe(2);
    expect(feed.sources.find((source) => source.id === "unknown")?.count).toBe(2);
    expect(feed.items.find((item) => item.uuid === "prefix")?.source.label).toBe(UNKNOWN_SOURCE_LABEL);
    expect(feed.items.find((item) => item.uuid === "contains")?.source.label).toBe(UNKNOWN_SOURCE_LABEL);
    const filtered = buildActivityFeed({ episodes, groupId: "main", aliases, sourceId: "alias:书房助手" });
    expect(filtered.items.map((item) => item.uuid).sort()).toEqual(["exact", "padded"]);
  });

  it("Agent 名称只有全文一致才自动认得，其余要靠别名，并且能和自动项归并", () => {
    const aliases: SourceAlias[] = [{ sourceDescription: "desk-note", agentName: "Ori" }];
    const episodes = [
      episode({ uuid: "exact", name: "原文", source_description: "Ori" }),
      episode({ uuid: "alias", name: "别名", source_description: "desk-note" }),
      episode({ uuid: "lower", name: "小写", source_description: "ori" }),
      episode({ uuid: "phrase", name: "短语", source_description: "来自 Ori 的笔记" }),
    ];
    const feed = buildActivityFeed({ episodes, groupId: "main", aliases });
    expect(feed.sources.find((source) => source.id === "agent:ori")).toMatchObject({ label: "Ori", count: 2 });
    expect(feed.sources.find((source) => source.id === "unknown")?.count).toBe(2);
    const filtered = buildActivityFeed({ episodes, groupId: "main", aliases, sourceId: "agent:ori" });
    expect(filtered.items.map((item) => item.uuid).sort()).toEqual(["alias", "exact"]);
    expect(filtered.items.every((item) => item.source.label === "Ori")).toBe(true);
    expect(resolveSourceWithAliases("来自 Ori 的笔记", []).label).toBe(UNKNOWN_SOURCE_LABEL);
  });

  it("改别名后下一次装配就换标签，不用另存一份规则表", () => {
    const sample = createActivitySample();
    const first: SourceAlias[] = [
      { sourceDescription: MIGRATION, agentName: "导入助手" },
      { sourceDescription: DRAFT, agentName: "导入助手" },
    ];
    const before = buildActivityFeed({ episodes: sample.episodes, groupId: "main", aliases: first });
    expect(before.items.filter((item) => item.source.label === "导入助手")).toHaveLength(3);
    const second: SourceAlias[] = [
      { sourceDescription: MIGRATION, agentName: "归档助手" },
      { sourceDescription: DRAFT, agentName: "归档助手" },
    ];
    const after = buildActivityFeed({ episodes: sample.episodes, groupId: "main", aliases: second });
    expect(after.sources.filter((source) => source.label === "导入助手")).toHaveLength(0);
    expect(after.sources.find((source) => source.label === "归档助手")?.count).toBe(3);
    expect(after.items.filter((item) => item.source.sourceDescription === MIGRATION).every((item) => item.source.label === "归档助手")).toBe(true);
  });

  it("目录包含出现过的说明，以及还没出现的别名和内置种子", () => {
    const sample = createActivitySample();
    const aliases: SourceAlias[] = [{ sourceDescription: "尚未出现的笔记", agentName: "书房助手" }];
    const rows = listSourceAliasRows({ episodes: sample.episodes, groupId: "main", aliases });
    expect(rows.filter((row) => row.sourceDescription === MIGRATION)).toHaveLength(1);
    expect(rows.find((row) => row.sourceDescription === MIGRATION)).toMatchObject({
      seen: true,
      count: 2,
      origin: "builtin",
      label: "手动导入",
      agentName: null,
    });
    expect(rows.find((row) => row.sourceDescription === "尚未出现的笔记")).toMatchObject({
      seen: false,
      origin: "user",
      label: "书房助手",
    });
    expect(rows.find((row) => row.sourceDescription === "Ori")).toMatchObject({
      seen: false,
      origin: "builtin",
      label: "Ori",
    });
    expect(rows.filter((row) => row.sourceDescription === "Ori")).toHaveLength(1);
    const secret = "sk-abcdefghij";
    const hidden = listSourceAliasRows({
      episodes: [...sample.episodes, episode({ uuid: "secret", name: "密钥", source_description: secret })],
      groupId: "main",
      aliases,
    });
    expect(JSON.stringify(hidden)).not.toContain(secret);
  });

  it("拒绝像密钥的来源说明和 Agent 名称，并丢掉未声明字段", () => {
    expect(() => parseSourceAliasInput({ sourceDescription: "sk-abcdefgh", agentName: "助手" })).toThrow(/密钥/);
    expect(() => parseSourceAliasInput({ sourceDescription: "plain", agentName: "sk-abcdefgh" })).toThrow(/密钥/);
    expect(() =>
      parseSourceAliasInput({ sourceDescription: "OPENAI_API_KEY=sk-test-secret", agentName: "助手" }),
    ).toThrow(/密钥/);
    expect(parseSourceAliasInput({ sourceDescription: "note=hello", agentName: "助手" })).toEqual({
      sourceDescription: "note=hello",
      agentName: "助手",
    });
    expect(parseSourceAliasInput({ sourceDescription: "  desk-note  ", agentName: "  " })).toEqual({
      sourceDescription: "desk-note",
      agentName: null,
    });
    const parsed = parseSourceAliases({
      version: 1,
      apiKey: "sk-livekey",
      startCommand: ["drop-me"],
      aliases: [
        { sourceDescription: "desk-note", agentName: "书房助手", token: "sk-othertoken", password: "hidden" },
        { sourceDescription: "desk-note", agentName: "后写的", mcpUrl: "http://127.0.0.1:8765/mcp" },
      ],
    });
    expect(parsed).toEqual([{ sourceDescription: "desk-note", agentName: "后写的" }]);
    expect(JSON.stringify(parsed)).not.toContain("sk-livekey");
    expect(JSON.stringify(parsed)).not.toContain("sk-othertoken");
    expect(JSON.stringify(parsed)).not.toContain("password");
    expect(JSON.stringify(parsed)).not.toContain("mcpUrl");
    expect(() => parseSourceAliases({ version: 2, aliases: [] })).toThrow(/版本/);
  });

  it("别名本按说明覆盖，取消后仍留在本里", () => {
    const book = new SourceAliasBook();
    book.upsert({ sourceDescription: "desk-note", agentName: "甲" });
    book.upsert({ sourceDescription: "desk-note", agentName: "乙", token: "sk-should-drop" });
    expect(book.list()).toEqual([{ sourceDescription: "desk-note", agentName: "乙" }]);
    expect(JSON.stringify(book.list())).not.toContain("sk-should-drop");
    book.upsert({ sourceDescription: "desk-note", agentName: null });
    expect(book.list()).toEqual([{ sourceDescription: "desk-note", agentName: null }]);
    expect(() => book.upsert({ sourceDescription: "rk-abcdefgh", agentName: "助手" })).toThrow(/密钥/);
    expect(book.list()).toEqual([{ sourceDescription: "desk-note", agentName: null }]);
  });

  it("提交标识不参与来源比较，同一 Codync 说明归到同一个 Agent", () => {
    const paper = "11111111-1111-4111-8111-111111111111";
    const spring = "22222222-2222-4222-8222-222222222222";
    const description = "Codync 纸样助手";
    const aliases: SourceAlias[] = [{ sourceDescription: description, agentName: "纸样助手" }];
    const aliasId = sourceAliasId("纸样助手");
    const first = stampSourceDescription(description, paper);
    const second = stampSourceDescription(description, spring);
    expect(first).toBe(`submission:${paper} ${description}`);
    expect(second).toBe(`submission:${spring} ${description}`);
    expect(first).not.toBe(second);

    const firstResolved = resolveSourceWithAliases(first, aliases);
    const secondResolved = resolveSourceWithAliases(second, aliases);
    expect(firstResolved.id).toBe(aliasId);
    expect(secondResolved.id).toBe(aliasId);
    expect(aliasId).toBe("alias:纸样助手");
    expect(firstResolved.label).toBe("纸样助手");
    expect(secondResolved.label).toBe("纸样助手");
    expect(firstResolved.kind).toBe("agent");
    expect(secondResolved.kind).toBe("agent");
    expect(firstResolved.sourceDescription).toBe(first);
    expect(secondResolved.sourceDescription).toBe(second);

    expect(resolveSourceWithAliases(description, aliases)).toMatchObject({
      id: aliasId,
      label: "纸样助手",
      sourceDescription: description,
    });
    expect(resolveSourceWithAliases(`  ${MIGRATION}  `, [{ sourceDescription: MIGRATION, agentName: "导入助手" }])).toMatchObject({
      id: "alias:导入助手",
      sourceDescription: MIGRATION,
    });

    expect(resolveSourceWithAliases(`submission:${paper}a ${description}`, aliases).id).toBe("unknown");
    expect(resolveSourceWithAliases(`submission:${paper}-extra ${description}`, aliases).id).toBe("unknown");
    expect(resolveSourceWithAliases(`submission:${paper} ${description} 额外`, aliases).id).toBe("unknown");
    expect(resolveSourceWithAliases(`submission:${paper}${description}`, aliases).sourceDescription).toBe(
      `submission:${paper}${description}`,
    );

    const stampedOri = stampSourceDescription("Ori", paper);
    expect(resolveSourceWithAliases(stampedOri, [])).toMatchObject({
      id: "agent:ori",
      label: "Ori",
      sourceDescription: stampedOri,
    });
    expect(resolveSourceWithAliases(stampedOri, [{ sourceDescription: "Ori", agentName: null }])).toMatchObject({
      id: "unknown",
      label: UNKNOWN_SOURCE_LABEL,
      sourceDescription: stampedOri,
    });

    const episodes = [
      episode({
        uuid: "ep-paper-shelf",
        name: "整理纸样柜的结论",
        source_description: first,
        created_at: "2026-11-30T04:00:00.000Z",
      }),
      episode({
        uuid: "ep-paper-spring",
        name: "纸样柜第二层的结论",
        source_description: second,
        created_at: "2026-11-30T05:00:00.000Z",
      }),
    ];
    const feed = buildActivityFeed({ episodes, groupId: "main", aliases });
    const shelf = feed.items.find((item) => item.uuid === "ep-paper-shelf");
    const later = feed.items.find((item) => item.uuid === "ep-paper-spring");
    expect(shelf?.source.id).toBe(aliasId);
    expect(later?.source.id).toBe(aliasId);
    expect(shelf?.source.label).toBe("纸样助手");
    expect(later?.source.label).toBe("纸样助手");
    expect(shelf?.source.sourceDescription).toBe(first);
    expect(later?.source.sourceDescription).toBe(second);
    expect(feed.sources.filter((item) => item.id === aliasId)).toEqual([
      expect.objectContaining({ id: aliasId, label: "纸样助手", count: 2 }),
    ]);

    const rows = listSourceAliasRows({ episodes, groupId: "main", aliases });
    expect(rows.filter((row) => row.sourceDescription === description)).toHaveLength(1);
    expect(rows.find((row) => row.sourceDescription === description)).toMatchObject({
      seen: true,
      count: 2,
      origin: "user",
      id: aliasId,
      label: "纸样助手",
    });
    expect(rows.some((row) => row.sourceDescription === first || row.sourceDescription === second)).toBe(false);
  });
});

describe("来源别名备份", () => {
  const secret = "sk-abcdefghij";

  it("导出的文件只有版本和映射，并接受当前 source-aliases.json", () => {
    const saved: SourceAlias[] = [
      { sourceDescription: "desk-note", agentName: "书房助手" },
      { sourceDescription: "other", agentName: null },
    ];
    const text = sourceAliasExportText([
      ...saved,
      { sourceDescription: "desk-note", agentName: "书房助手", token: secret } as SourceAlias,
    ]);
    expect(text).not.toContain(secret);
    expect(text).not.toContain("token");
    expect(text).not.toContain("apiKey");
    const document = JSON.parse(text) as { version: number; aliases: SourceAlias[] };
    expect(document).toEqual({
      version: 1,
      aliases: [
        { sourceDescription: "desk-note", agentName: "书房助手" },
        { sourceDescription: "other", agentName: null },
        { sourceDescription: "desk-note", agentName: "书房助手" },
      ],
    });
    const currentFile = {
      version: 1,
      apiKey: secret,
      startCommand: ["drop-me"],
      aliases: [{ sourceDescription: "desk-note", agentName: "书房助手", token: secret, password: "hidden" }],
    };
    const preview = previewSourceAliasImport([], currentFile);
    expect(preview.additions).toEqual([{ sourceDescription: "desk-note", agentName: "书房助手" }]);
    expect(JSON.stringify(preview)).not.toContain(secret);
    expect(JSON.stringify(preview)).not.toContain("password");
    expect(previewSourceAliasImport(parseSourceAliases(currentFile), currentFile).duplicates).toEqual([
      { sourceDescription: "desk-note", agentName: "书房助手" },
    ]);
    expect(previewSourceAliasImport([], [{ sourceDescription: "  desk-note  ", agentName: "  书房助手  " }]).additions).toEqual([
      { sourceDescription: "desk-note", agentName: "书房助手" },
    ]);
  });

  it("预览区分新增、重复和冲突，拒绝无效或像密钥的行", () => {
    const saved: SourceAlias[] = [
      { sourceDescription: "desk-note", agentName: "书房助手" },
      { sourceDescription: "keep-me", agentName: "留着" },
    ];
    const preview = previewSourceAliasImport(saved, {
      version: 1,
      aliases: [
        { sourceDescription: "  desk-note  ", agentName: "  书房助手  " },
        { sourceDescription: "desk-note-extra", agentName: "别人" },
        { sourceDescription: "ori", agentName: "别人" },
        { sourceDescription: "keep-me", agentName: "改掉" },
        { sourceDescription: secret, agentName: "助手" },
        { sourceDescription: "plain", agentName: secret },
        { sourceDescription: "broken\nline", agentName: "助手" },
        { agentName: "助手" },
        { sourceDescription: "submission:11111111-1111-4111-8111-111111111111 desk-note", agentName: "书房助手" },
      ],
    });
    expect(preview.duplicates).toEqual([{ sourceDescription: "desk-note", agentName: "书房助手" }]);
    expect(preview.additions.map((item) => item.sourceDescription)).toEqual([
      "desk-note-extra",
      "ori",
      "submission:11111111-1111-4111-8111-111111111111 desk-note",
    ]);
    expect(preview.conflicts).toEqual([
      { sourceDescription: "keep-me", savedAgentName: "留着", incomingAgentName: "改掉" },
    ]);
    expect(preview.rejected.map((item) => item.index)).toEqual([5, 6, 7, 8]);
    expect(preview.rejected.every((item) => /密钥|换行|字符串|空的/.test(item.reason))).toBe(true);
    expect(JSON.stringify(preview)).not.toContain(secret);
    expect(preview.limitExceeded).toBe(false);

    const lastWins = previewSourceAliasImport([{ sourceDescription: "desk-note", agentName: "甲" }], {
      version: 1,
      aliases: [
        { sourceDescription: "desk-note", agentName: "乙" },
        { sourceDescription: "desk-note", agentName: "甲" },
      ],
    });
    expect(lastWins.duplicates).toEqual([{ sourceDescription: "desk-note", agentName: "甲" }]);
    expect(lastWins.conflicts).toEqual([]);

    expect(() => previewSourceAliasImport(saved, { version: 2, aliases: [] })).toThrow(/版本/);
    expect(() => previewSourceAliasImport(saved, { aliases: "nope" })).toThrow(/格式/);
    expect(() => previewSourceAliasImport(saved, null)).toThrow(/格式/);
    expect(() => previewSourceAliasImport(saved, { version: 1, aliases: Array.from({ length: 201 }, () => ({})) })).toThrow(/过多/);
  });

  it("默认保留已保存的值，只有点名的冲突才覆盖", () => {
    const saved: SourceAlias[] = [
      { sourceDescription: "desk-note", agentName: "书房助手" },
      { sourceDescription: "keep-me", agentName: "留着" },
    ];
    const document = {
      version: 1,
      aliases: [
        { sourceDescription: "desk-note", agentName: "归档助手" },
        { sourceDescription: "keep-me", agentName: null },
        { sourceDescription: "added", agentName: "新的" },
        { sourceDescription: secret, agentName: "助手" },
      ],
    };
    const revision = sourceAliasRevision(saved);
    const kept = applySourceAliasImport({ saved, document, overwrite: [], baseRevision: revision });
    expect(kept.aliases).toEqual([
      { sourceDescription: "desk-note", agentName: "书房助手" },
      { sourceDescription: "keep-me", agentName: "留着" },
      { sourceDescription: "added", agentName: "新的" },
    ]);
    expect(kept.kept.map((item) => item.sourceDescription)).toEqual(["desk-note", "keep-me"]);
    expect(kept.rejected).toHaveLength(1);
    expect(JSON.stringify(kept)).not.toContain(secret);
    expect(saved).toEqual([
      { sourceDescription: "desk-note", agentName: "书房助手" },
      { sourceDescription: "keep-me", agentName: "留着" },
    ]);

    const overwritten = applySourceAliasImport({
      saved,
      document,
      overwrite: [" desk-note ", "不存在"],
      baseRevision: revision,
    });
    expect(overwritten.aliases).toEqual([
      { sourceDescription: "desk-note", agentName: "归档助手" },
      { sourceDescription: "keep-me", agentName: "留着" },
      { sourceDescription: "added", agentName: "新的" },
    ]);
    expect(overwritten.overwritten).toEqual([{ sourceDescription: "desk-note", agentName: "归档助手" }]);

    const cleared = applySourceAliasImport({
      saved,
      document,
      overwrite: ["keep-me"],
      baseRevision: revision,
    });
    expect(cleared.aliases.find((item) => item.sourceDescription === "keep-me")).toEqual({
      sourceDescription: "keep-me",
      agentName: null,
    });

    expect(() =>
      applySourceAliasImport({ saved, document, overwrite: [], baseRevision: "stale" }),
    ).toThrow(SourceAliasRevisionError);
    expect(() => applySourceAliasImport({ saved, document: { version: 2, aliases: [] }, overwrite: [], baseRevision: "stale" })).toThrow(
      /版本/,
    );

    const onlyRejected = applySourceAliasImport({
      saved,
      document: { version: 1, aliases: [{ sourceDescription: secret, agentName: "助手" }] },
      overwrite: [],
      baseRevision: revision,
    });
    expect(onlyRejected.aliases).toEqual(saved);
    expect(onlyRejected.added).toEqual([]);
    expect(onlyRejected.revision).toBe(revision);

    expect(sourceAliasRevision([saved[1], saved[0]])).toBe(revision);
    expect(sourceAliasRevision([{ sourceDescription: "desk-note", agentName: "另一个" }])).not.toBe(
      sourceAliasRevision([{ sourceDescription: "desk-note", agentName: "书房助手" }]),
    );
  });

  it("合并后超过上限时拒绝，不返回截断结果", () => {
    const saved = Array.from({ length: 200 }, (_, index) => ({
      sourceDescription: `saved-${index}`,
      agentName: "甲",
    }));
    const revision = sourceAliasRevision(saved);
    const preview = previewSourceAliasImport(saved, {
      version: 1,
      aliases: [{ sourceDescription: "one-more", agentName: "乙" }],
    });
    expect(preview.limitExceeded).toBe(true);
    expect(preview.additions).toHaveLength(1);
    expect(() =>
      applySourceAliasImport({
        saved,
        document: { version: 1, aliases: [{ sourceDescription: "one-more", agentName: "乙" }] },
        overwrite: [],
        baseRevision: revision,
      }),
    ).toThrow(/过多/);
  });
});
