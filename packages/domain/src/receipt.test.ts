import { describe, expect, it } from "vitest";
import { McpCallError } from "./errors.js";
import { buildAddMemoryArgs } from "./args.js";
import { unwrapToolResult } from "./mcpParse.js";
import { SampleMemory } from "./sample.js";
import { buildComparison, buildCorrectionDraft } from "./correction.js";
import { stripSensitive } from "./redact.js";
import {
  CHECK_SUBMISSION_LABEL,
  RECEIPT_HISTORY_MAX_LIMIT,
  ReceiptBook,
  classifyWriteError,
  matchReceiptEpisode,
  queryReceiptHistory,
  receiptInScope,
  stampSourceDescription,
  textCarriesSubmission,
  type EpisodeCandidate,
  type WriteReceipt,
} from "./receipt.js";

const NOW = new Date("2026-11-30T04:00:00.000Z");
const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const ID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";

function episode(partial: Partial<EpisodeCandidate> & Pick<EpisodeCandidate, "uuid" | "name">): EpisodeCandidate {
  return {
    content: "",
    group_id: "main",
    source_description: "",
    ...partial,
  };
}

function bookWith(status: "queued" | "unconfirmed", submissionId: string, name = "备忘") {
  const book = new ReceiptBook(() => NOW);
  book.record({
    submissionId,
    name,
    groupId: "main",
    source: "text",
    sourceDescription: "graphiti-console",
    body: `${name} 的正文`,
    status,
    kind: "write",
    original: null,
    mode: "sample",
  });
  return book;
}

describe("写入回执", () => {
  it("唯一提交标识能把两条同名记忆分开", () => {
    const book = new ReceiptBook(() => NOW);
    const first = book.record({
      submissionId: ID_A,
      name: "备忘",
      groupId: "main",
      source: "text",
      sourceDescription: "第一处来源",
      body: "第一件同名的事",
      status: "queued",
      kind: "write",
      original: null,
      mode: "sample",
    });
    const second = book.record({
      submissionId: ID_B,
      name: "备忘",
      groupId: "lab",
      source: "message",
      sourceDescription: "第二处来源",
      body: "第二件同名的事",
      status: "queued",
      kind: "write",
      original: null,
      mode: "sample",
    });
    const episodes = [
      episode({
        uuid: "ep-decoy",
        name: "备忘",
        content: "只是同名，没有提交标识",
        source_description: "graphiti-console",
      }),
      episode({
        uuid: "ep-a",
        name: "备忘",
        source_description: stampSourceDescription("第一处来源", ID_A),
      }),
      episode({
        uuid: "ep-b",
        name: "备忘",
        group_id: "lab",
        source_description: stampSourceDescription("第二处来源", ID_B),
      }),
    ];
    const matchedA = book.reconcile(first.submissionId, episodes);
    const matchedB = book.reconcile(second.submissionId, episodes);
    expect(matchedA.upgraded).toBe(true);
    expect(matchedB.upgraded).toBe(true);
    expect(matchedA.receipt.episodeUuid).toBe("ep-a");
    expect(matchedB.receipt.episodeUuid).toBe("ep-b");
    expect(matchedA.receipt.episodeUuid).not.toBe(matchedB.receipt.episodeUuid);
    expect(matchedA.receipt.status).toBe("matched");
    expect(matchedA.receipt.groupId).toBe("main");
    expect(matchedB.receipt.groupId).toBe("lab");
    expect(matchedA.receipt.submittedAt).toBe(NOW.toISOString());
    expect(matchedB.receipt.submittedAt).toBe(NOW.toISOString());
  });

  it("只在恰好一个片段带有提交标识时升级，同名或歧义都不升级", () => {
    const book = bookWith("queued", ID_A);
    const sameName = [
      episode({ uuid: "ep-1", name: "备忘", content: "备忘", source_description: "graphiti-console" }),
      episode({ uuid: "ep-2", name: ID_A, content: "名称碰巧是标识" }),
    ];
    expect(matchReceiptEpisode(book.get(ID_A)!, sameName)).toBeNull();
    expect(book.reconcile(ID_A, sameName).upgraded).toBe(false);
    expect(book.get(ID_A)?.status).toBe("queued");

    const wrongGroup = [
      episode({
        uuid: "ep-other",
        name: "备忘",
        group_id: "lab",
        source_description: stampSourceDescription("", ID_A),
      }),
    ];
    expect(book.reconcile(ID_A, wrongGroup).receipt.status).toBe("queued");

    const ambiguous = [
      episode({ uuid: "ep-1", name: "备忘", content: stampSourceDescription("", ID_A) }),
      episode({ uuid: "ep-2", name: "另一条", source_description: stampSourceDescription("", ID_A) }),
    ];
    expect(book.reconcile(ID_A, ambiguous).upgraded).toBe(false);
    expect(book.get(ID_A)?.status).toBe("queued");

    const reliable = [episode({ uuid: "ep-ok", name: "备忘", content: `前文 ${stampSourceDescription("", ID_A)}` })];
    expect(book.reconcile(ID_A, reliable).receipt).toMatchObject({
      status: "matched",
      episodeUuid: "ep-ok",
    });
    expect(book.reconcile(ID_A, []).receipt.status).toBe("matched");
  });

  it("超时记为暂未确认，核对不会新增提交；工具 error 不是已入队", () => {
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    expect(classifyWriteError(timeout)).toBe("unconfirmed");
    const abort = new Error("The operation was aborted due to timeout");
    abort.name = "AbortError";
    expect(classifyWriteError(abort)).toBe("unconfirmed");
    expect(classifyWriteError(new Error("connect ECONNREFUSED"))).toBe("rejected");

    let toolError: unknown;
    try {
      unwrapToolResult({ result: { structuredContent: { error: "not queued" } } });
    } catch (error) {
      toolError = error;
    }
    expect(toolError).toBeInstanceOf(McpCallError);
    expect(classifyWriteError(toolError)).toBe("rejected");

    let enveloped: unknown;
    try {
      unwrapToolResult({ result: { structuredContent: { result: { error: "queue rejected" } } } });
    } catch (error) {
      enveloped = error;
    }
    expect(classifyWriteError(enveloped)).toBe("rejected");

    const book = bookWith("unconfirmed", ID_A);
    const before = book.list();
    const checked = book.reconcile(ID_A, [
      episode({ uuid: "ep-name", name: "备忘", source_description: "没有标识" }),
    ]);
    expect(checked.upgraded).toBe(false);
    expect(checked.receipt.status).toBe("unconfirmed");
    expect(book.list()).toHaveLength(before.length);
    expect(CHECK_SUBMISSION_LABEL).toBe("查一下是否已提交");
  });

  it("来源说明被截断时仍保留提交标识，本地摘录会脱敏", () => {
    const stamped = stampSourceDescription(`${"来源".repeat(200)} OPENAI_API_KEY=sk-test-secret`, ID_A);
    const args = buildAddMemoryArgs({
      name: "备忘",
      body: "正文 OPENAI_API_KEY=sk-test-secret",
      groupId: "main",
      source: "text",
      sourceDescription: stamped,
    });
    expect(String(args.source_description).startsWith(`submission:${ID_A}`)).toBe(true);
    expect(String(args.source_description).length).toBeLessThanOrEqual(300);
    expect(textCarriesSubmission(String(args.source_description), ID_A)).toBe(true);

    const book = new ReceiptBook(() => NOW);
    const receipt = book.record({
      submissionId: ID_A,
      name: "备忘",
      groupId: "main",
      source: "text",
      sourceDescription: "OPENAI_API_KEY=sk-test-secret",
      body: "正文里有 OPENAI_API_KEY=sk-test-secret",
      status: "queued",
      kind: "write",
      original: null,
      mode: "live",
    });
    expect(JSON.stringify(receipt)).not.toContain("sk-test-secret");
    expect(receipt.bodyExcerpt).toContain("[已隐藏]");
    expect(receipt.groupId).toBe("main");
    expect(receipt.submittedAt).toBe(NOW.toISOString());
  });

  it("样例里两条同名写入也能靠标识对上各自片段", () => {
    const memory = new SampleMemory(NOW);
    const firstArgs = buildAddMemoryArgs({
      name: "备忘",
      body: "样例第一件",
      groupId: "main",
      source: "text",
      sourceDescription: stampSourceDescription("控制台", ID_A),
    });
    const secondArgs = buildAddMemoryArgs({
      name: "备忘",
      body: "样例第二件",
      groupId: "main",
      source: "text",
      sourceDescription: stampSourceDescription("控制台", ID_B),
    });
    const first = memory.add({
      name: String(firstArgs.name),
      body: String(firstArgs.episode_body),
      groupId: String(firstArgs.group_id),
      source: String(firstArgs.source),
      sourceDescription: String(firstArgs.source_description),
      now: NOW,
    });
    const second = memory.add({
      name: String(secondArgs.name),
      body: String(secondArgs.episode_body),
      groupId: String(secondArgs.group_id),
      source: String(secondArgs.source),
      sourceDescription: String(secondArgs.source_description),
      now: NOW,
    });
    const episodes = memory.episodesFor("main", 30);
    const book = new ReceiptBook(() => NOW);
    book.record({
      submissionId: ID_A,
      name: "备忘",
      groupId: "main",
      source: "text",
      sourceDescription: "控制台",
      body: "样例第一件",
      status: "queued",
      kind: "write",
      original: null,
      mode: "sample",
    });
    book.record({
      submissionId: ID_B,
      name: "备忘",
      groupId: "main",
      source: "text",
      sourceDescription: "控制台",
      body: "样例第二件",
      status: "queued",
      kind: "write",
      original: null,
      mode: "sample",
    });
    expect(book.reconcile(ID_A, episodes).receipt.episodeUuid).toBe(first.episode.uuid);
    expect(book.reconcile(ID_B, episodes).receipt.episodeUuid).toBe(second.episode.uuid);
  });
});

describe("更正记忆", () => {
  it("预填原事实、分组和来源，并排对照原事实与关联结果", () => {
    const draft = buildCorrectionDraft({
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
      name: "USES",
      fact: "本机控制台通过回环 MCP 使用共享记忆服务。",
      groupId: "main",
      source: "message",
      sourceDescription: "对话记录",
      validAt: "2026-11-30T02:00:00.000Z",
      invalidAt: null,
    });
    expect(draft.body).toBe("本机控制台通过回环 MCP 使用共享记忆服务。");
    expect(draft.groupId).toBe("main");
    expect(draft.source).toBe("message");
    expect(draft.sourceDescription).toBe("对话记录");
    expect(draft.original.fact).toBe(draft.body);
    expect(draft.name).toBe("USES");

    const book = new ReceiptBook(() => NOW);
    const receipt = book.record({
      submissionId: ID_A,
      name: "USES",
      groupId: draft.groupId,
      source: draft.source,
      sourceDescription: draft.sourceDescription,
      body: "更正：本机控制台只通过已有 MCP 使用共享记忆服务。",
      status: "queued",
      kind: "correction",
      original: draft.original,
      mode: "sample",
    });
    book.reconcile(ID_A, [
      episode({
        uuid: "ep-fix",
        name: "USES",
        content: "更正：本机控制台只通过已有 MCP 使用共享记忆服务。",
        source_description: stampSourceDescription(draft.sourceDescription, ID_A),
      }),
    ]);
    const saved = book.get(ID_A)!;
    const view = buildComparison({
      receipt: saved,
      refreshedOriginal: {
        uuid: draft.original.uuid,
        name: "USES",
        fact: draft.original.fact,
        source_node_uuid: "a",
        target_node_uuid: "b",
        group_id: "main",
        created_at: "2026-11-30T02:00:00.000Z",
        valid_at: "2026-11-30T02:00:00.000Z",
        invalid_at: "2026-11-30T03:00:00.000Z",
        expired_at: null,
        episodes: ["ep-old"],
        attributes: {},
      },
      episode: {
        uuid: "ep-fix",
        name: "USES",
        content: "更正：本机控制台只通过已有 MCP 使用共享记忆服务。",
        created_at: NOW.toISOString(),
        source: "message",
        source_description: stampSourceDescription(draft.sourceDescription, ID_A),
        group_id: "main",
      },
      relatedFacts: [
        {
          uuid: "fact-new",
          name: "USES",
          fact: "更正：本机控制台只通过已有 MCP 使用共享记忆服务。",
          source_node_uuid: "a",
          target_node_uuid: "b",
          group_id: "main",
          created_at: NOW.toISOString(),
          valid_at: NOW.toISOString(),
          invalid_at: null,
          expired_at: null,
          episodes: ["ep-fix"],
          attributes: { fact_embedding: [0.1] },
        },
      ],
      now: NOW,
    });
    expect(receipt.kind).toBe("correction");
    expect(view.original?.fact).toBe(draft.original.fact);
    expect(view.original?.groupId).toBe("main");
    expect(view.original?.source).toBe("message");
    expect(view.original?.sourceDescription).toBe("对话记录");
    expect(view.original?.temporal).toBe("expired");
    expect(view.original?.temporalLabel).toBe("已失效");
    expect(view.matched?.episodeUuid).toBe("ep-fix");
    expect(view.matched?.facts[0]?.fact).toContain("更正：");
    expect(view.matched?.facts[0]?.temporal).toBe("current");
    expect(JSON.stringify(view)).not.toContain("fact_embedding");
    expect(view.note).toContain("不会删除或覆盖");
  });
});

describe("回执历史", () => {
  const SAME_OLD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12";
  const SAME_NEW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11";
  const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb13";
  const LIVE = "cccccccc-cccc-4ccc-8ccc-cccccccccc14";
  const FIX = "dddddddd-dddd-4ddd-8ddd-dddddddddd15";
  const EXTRA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee16";

  function saved(partial: Partial<WriteReceipt> & Pick<WriteReceipt, "submissionId" | "submittedAt">): WriteReceipt {
    return {
      name: "同名备忘",
      groupId: "main",
      status: "queued",
      source: "text",
      sourceDescription: "graphiti-console",
      bodyExcerpt: partial.name ?? "同名备忘",
      episodeUuid: null,
      episodeName: null,
      kind: "write",
      original: null,
      mode: "sample",
      ...partial,
    };
  }

  function history() {
    return [
      saved({
        submissionId: SAME_OLD,
        submittedAt: "2026-11-30T01:00:00.000Z",
        status: "matched",
        bodyExcerpt: "早的一件 OPENAI_API_KEY=sk-old-secret",
        episodeUuid: "ep-old",
        episodeName: "同名备忘",
      }),
      saved({
        submissionId: FIX,
        name: "更正备忘",
        submittedAt: "2026-11-30T02:00:00.000Z",
        status: "unconfirmed",
        kind: "correction",
        bodyExcerpt: "更正后的说法",
        original: {
          uuid: "fact-old",
          name: "更正备忘",
          fact: "更正前的事实",
          groupId: "main",
          source: "text",
          sourceDescription: "手工",
          validAt: null,
          invalidAt: null,
        },
      }),
      saved({
        submissionId: EXTRA,
        name: "分页备忘",
        submittedAt: "2026-11-30T03:00:00.000Z",
        bodyExcerpt: "用来翻页",
      }),
      saved({
        submissionId: OTHER,
        submittedAt: "2026-11-30T04:00:00.000Z",
        groupId: "lab",
        bodyExcerpt: "另一个分组的同名备忘",
      }),
      saved({
        submissionId: LIVE,
        submittedAt: "2026-11-30T05:00:00.000Z",
        mode: "live",
        bodyExcerpt: "实时模式的同名备忘",
      }),
      saved({
        submissionId: SAME_NEW,
        submittedAt: "2026-11-30T06:00:00.000Z",
        bodyExcerpt: "新的一件",
      }),
    ];
  }

  it("同名提交、另一分组和样例实时都分开，旧记录保持原样", () => {
    const items = history();
    const before = structuredClone(items);
    const byName = queryReceiptHistory(items, { mode: "sample", groupId: "main", query: "同名备忘", kind: "write" });
    expect(byName.receipts.map((item) => item.submissionId)).toEqual([SAME_NEW, SAME_OLD]);
    expect(byName.total).toBe(2);
    expect(byName.receipts[0]?.bodyExcerpt).toBe("新的一件");
    expect(byName.receipts[1]?.episodeUuid).toBe("ep-old");
    expect(byName.receipts[0]?.submissionId).not.toBe(byName.receipts[1]?.submissionId);

    const byId = queryReceiptHistory(items, { mode: "sample", groupId: "main", query: SAME_OLD.toUpperCase() });
    expect(byId.receipts.map((item) => item.submissionId)).toEqual([SAME_OLD]);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "main", query: "早的一件" }).receipts).toEqual([]);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "main", query: "sk-old-secret" }).receipts).toEqual([]);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "main", query: OTHER }).receipts).toEqual([]);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "lab" }).receipts.map((item) => item.submissionId)).toEqual([
      OTHER,
    ]);
    expect(queryReceiptHistory(items, { mode: "live", groupId: "main" }).receipts.map((item) => item.submissionId)).toEqual([
      LIVE,
    ]);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "main", status: "matched" }).receipts).toEqual([
      expect.objectContaining({ submissionId: SAME_OLD, statusLabel: "已找到对应片段" }),
    ]);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "main", kind: "correction" }).receipts).toEqual([
      expect.objectContaining({
        submissionId: FIX,
        kind: "correction",
        original: expect.objectContaining({ fact: "更正前的事实" }),
      }),
    ]);

    const safe = stripSensitive(byName);
    expect(JSON.stringify(safe)).not.toContain("sk-old-secret");
    expect(JSON.stringify(safe)).toContain("[已隐藏]");
    expect(items).toEqual(before);
    expect(receiptInScope(items[0] ?? null, { mode: "live", groupId: "main" })).toBeNull();
    expect(receiptInScope(items[0] ?? null, { mode: "sample", groupId: "lab" })).toBeNull();
    expect(receiptInScope(items[0] ?? null, { mode: "sample", groupId: "main" })?.episodeUuid).toBe("ep-old");
  });

  it("按提交时间从新到旧分页，页大小有上限", () => {
    const items = history();
    const first = queryReceiptHistory(items, { mode: "sample", groupId: "main", limit: 2 });
    expect(first.receipts.map((item) => item.submissionId)).toEqual([SAME_NEW, EXTRA]);
    expect(first.total).toBe(4);
    expect(first.nextCursor).toBeTruthy();
    const second = queryReceiptHistory(items, {
      mode: "sample",
      groupId: "main",
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.receipts.map((item) => item.submissionId)).toEqual([FIX, SAME_OLD]);
    expect(second.nextCursor).toBeNull();
    expect(first.receipts.map((item) => item.submissionId)).not.toEqual(
      expect.arrayContaining(second.receipts.map((item) => item.submissionId)),
    );
    const capped = queryReceiptHistory(items, { mode: "sample", groupId: "main", limit: 1000 });
    expect(capped.limit).toBe(RECEIPT_HISTORY_MAX_LIMIT);
    expect(capped.receipts).toHaveLength(4);
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "unused" })).toMatchObject({
      receipts: [],
      total: 0,
      nextCursor: null,
    });
  });

  it("空结果和非法请求是两回事，查询不会改状态", () => {
    const items = history();
    expect(queryReceiptHistory(items, { mode: "sample", groupId: "main", query: "没有这件" }).receipts).toEqual([]);
    expect(() => queryReceiptHistory(items, { mode: "sample", groupId: "有空格" })).toThrow("group_id");
    expect(() => queryReceiptHistory(items, { mode: "sample", groupId: "main", status: "done" })).toThrow("回执状态");
    expect(() => queryReceiptHistory(items, { mode: "sample", groupId: "main", cursor: "not-a-cursor" })).toThrow(
      "分页位置",
    );
    const page = queryReceiptHistory(items, { mode: "sample", groupId: "main", status: "queued" });
    const shown = page.receipts[0];
    if (!shown) throw new Error("缺少已入队回执");
    shown.status = "matched";
    expect(items.find((item) => item.submissionId === shown.submissionId)?.status).toBe("queued");
  });
});
