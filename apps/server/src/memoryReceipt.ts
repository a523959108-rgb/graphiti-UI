import { Hono } from "hono";
import {
  CHECK_SUBMISSION_LABEL,
  EPISODE_RANGE_NOTE,
  EPISODE_READ_LIMIT,
  SettingsError,
  buildAddMemoryArgs,
  buildComparison,
  buildCorrectionDraft,
  buildEpisodeQuery,
  classifyWriteError,
  isSubmissionId,
  presentReceipt,
  queryReceiptHistory,
  receiptInScope,
  redact,
  stampSourceDescription,
  stripSensitive,
  type MemoryEpisode,
  type MemoryFact,
  type OriginalFactSnapshot,
  type SampleMemory,
  type WriteReceipt,
} from "@graphiti-ui/domain";
import type { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import type { ReceiptStore } from "./receiptStore.js";
import type { SettingsStore } from "./settingsStore.js";

export interface MemoryReceiptDeps {
  settings: SettingsStore;
  logs: LogBuffer;
  mcp: McpClient;
  sample: SampleMemory;
  now: () => Date;
  receipts: ReceiptStore;
}

export async function submitMemory(
  deps: MemoryReceiptDeps,
  body: Record<string, unknown>,
  options?: { submissionId?: string },
): Promise<{ status: 200 | 504; payload: Record<string, unknown> }> {
  const original = readCorrection(body.correction);
  const requested = options?.submissionId?.trim() ?? "";
  if (requested && !isSubmissionId(requested)) throw new SettingsError("提交标识不合法");
  const submissionId = requested ? requested.toLowerCase() : crypto.randomUUID();
  const userSource = textField(body, "sourceDescription");
  const input = {
    name: textField(body, "name"),
    body: textField(body, "body"),
    groupId: textField(body, "groupId") || deps.settings.current.groupId,
    source: textField(body, "source") || "text",
    sourceDescription: stampSourceDescription(userSource, submissionId),
    referenceTime: textField(body, "referenceTime"),
  };
  const args = buildAddMemoryArgs(input);
  const kind = original ? "correction" : "write";
  try {
    if (deps.settings.current.mode === "sample") {
      deps.sample.add({ ...input, now: deps.now() });
    } else {
      await deps.mcp.callTool("add_memory", args);
    }
  } catch (error) {
    if (classifyWriteError(error) !== "unconfirmed") throw error;
    const receipt = await deps.receipts.record({
      submissionId,
      name: String(args.name),
      groupId: String(args.group_id),
      source: String(args.source),
      sourceDescription: userSource,
      body: String(args.episode_body),
      status: "unconfirmed",
      kind,
      original,
      mode: deps.settings.current.mode,
    });
    const message = `请求超时，尚未确认是否入队。请使用「${CHECK_SUBMISSION_LABEL}」手动核对，本控制台不会自动重新提交。`;
    deps.logs.push("写入", false, `${args.name} 请求超时，未自动重新提交`);
    return {
      status: 504,
      payload: {
        error: message,
        mode: deps.settings.current.mode,
        queued: false,
        unconfirmed: true,
        message,
        receipt: presentReceipt(receipt),
        checkHint: CHECK_SUBMISSION_LABEL,
        resubmitted: false,
      },
    };
  }

  const receipt = await deps.receipts.record({
    submissionId,
    name: String(args.name),
    groupId: String(args.group_id),
    source: String(args.source),
    sourceDescription: userSource,
    body: String(args.episode_body),
    status: "queued",
    kind,
    original,
    mode: deps.settings.current.mode,
    submittedAt: deps.now().toISOString(),
  });
  if (deps.settings.current.mode === "sample") {
    const message = "已写入样例内存，没有发送到 Graphiti。";
    deps.logs.push("写入", true, `${args.name}（样例，${String(args.episode_body).length} 字）`);
    return {
      status: 200,
      payload: { mode: "sample", queued: false, message, receipt: presentReceipt(receipt), resubmitted: false },
    };
  }
  const message = `已入队，分组 ${String(args.group_id)}。抽取在后台进行，现在还搜不到。`;
  deps.logs.push("写入", true, `${args.name}（${String(args.episode_body).length} 字）已入队`);
  return {
    status: 200,
    payload: { mode: "live", queued: true, message, receipt: presentReceipt(receipt), resubmitted: false },
  };
}

export function mountReceiptRoutes(app: Hono, deps: MemoryReceiptDeps): void {
  app.get("/api/receipts", (c) => {
    const groupId = c.req.query("groupId");
    const status = c.req.query("status");
    const kind = c.req.query("kind");
    const query = c.req.query("q");
    const limit = c.req.query("limit");
    const cursor = c.req.query("cursor");
    const history = [groupId, status, kind, query, limit, cursor].some((item) => item != null);
    const stored = deps.receipts.book.list();
    if (!history) {
      const receipts = stored
        .filter((receipt) => receipt.mode === deps.settings.current.mode)
        .map((receipt) => stripSensitive(presentReceipt(receipt)));
      return c.json({ receipts });
    }
    const page = queryReceiptHistory(stored, {
      mode: deps.settings.current.mode,
      groupId: groupId ?? "",
      status,
      kind,
      query,
      limit: readHistoryLimit(limit),
      cursor,
    });
    const safe = stripSensitive(page);
    return c.json(safe && typeof safe === "object" && !Array.isArray(safe) ? safe : {});
  });

  app.get("/api/receipts/:submissionId", (c) => {
    const submissionId = c.req.param("submissionId");
    if (!isSubmissionId(submissionId)) throw new SettingsError("提交标识不合法");
    const groupId = c.req.query("groupId");
    if (!groupId) throw new SettingsError("请指定分组");
    const scoped = receiptInScope(deps.receipts.book.get(submissionId.toLowerCase()), {
      mode: deps.settings.current.mode,
      groupId,
    });
    if (!scoped) return c.json({ error: "没有这条回执" }, 404);
    return c.json({ receipt: stripSensitive(presentReceipt(scoped)) });
  });

  app.post("/api/receipts/:submissionId/check", async (c) => {
    const submissionId = c.req.param("submissionId");
    const current = scopedReceipt(deps, submissionId, c.req.query("groupId"));
    if (!current) return c.json({ error: "没有这条回执" }, 404);
    const episodes = await loadEpisodes(deps, current.groupId);
    const result = await deps.receipts.reconcile(submissionId, episodes);
    deps.logs.push(
      "核对回执",
      true,
      `${submissionId} ${result.receipt.status === "matched" ? "已找到对应片段" : result.receipt.status === "unconfirmed" ? "暂未确认" : "已入队"}`,
    );
    return c.json({
      receipt: stripSensitive(presentReceipt(result.receipt)),
      upgraded: result.upgraded,
      checkHint: result.receipt.status === "matched" ? null : CHECK_SUBMISSION_LABEL,
      resubmitted: false,
    });
  });

  app.get("/api/receipts/:submissionId/comparison", async (c) => {
    const submissionId = c.req.param("submissionId");
    const receipt = scopedReceipt(deps, submissionId, c.req.query("groupId"));
    if (!receipt) return c.json({ error: "没有这条回执" }, 404);
    const view = await loadComparison(deps, receipt);
    const safe = stripSensitive(view);
    return c.json(safe && typeof safe === "object" ? safe : {});
  });
}

function scopedReceipt(deps: MemoryReceiptDeps, submissionId: string, requestedGroup: string | undefined) {
  const current = deps.receipts.book.get(submissionId);
  if (!current || current.mode !== deps.settings.current.mode) return null;
  if (requestedGroup == null || requestedGroup === "") return current;
  return receiptInScope(current, { mode: deps.settings.current.mode, groupId: requestedGroup });
}

function readHistoryLimit(value: string | undefined): number | undefined {
  if (value == null || value.trim() === "") return undefined;
  if (!/^\d+$/.test(value.trim())) throw new SettingsError("回执页大小不合法");
  return Number(value.trim());
}

async function loadEpisodes(deps: MemoryReceiptDeps, groupId: string): Promise<MemoryEpisode[]> {
  if (deps.settings.current.mode === "sample") return deps.sample.episodesFor(groupId, EPISODE_READ_LIMIT);
  const payload = await deps.mcp.callTool("get_episodes", buildEpisodeQuery({ groupId, limit: EPISODE_READ_LIMIT }));
  return episodesFrom(payload);
}

async function loadComparison(deps: MemoryReceiptDeps, receipt: WriteReceipt) {
  const now = deps.now();
  let refreshed: MemoryFact | null = null;
  let episode: MemoryEpisode | null = null;
  let related: MemoryFact[] = [];
  let provenanceNote = "";
  if (receipt.original) {
    refreshed = await readOriginal(deps, receipt.original);
  }
  if (receipt.episodeUuid) {
    episode = await readEpisode(deps, receipt.groupId, receipt.episodeUuid);
    const traced = await readRelated(deps, receipt.groupId, receipt.episodeUuid);
    related = traced.facts;
    provenanceNote = traced.note;
  }
  const view = buildComparison({
    receipt,
    refreshedOriginal: refreshed,
    episode,
    relatedFacts: related,
    now,
    provenanceNote,
  });
  if (receipt.episodeUuid && !episode) {
    view.note = `${view.note}${EPISODE_RANGE_NOTE}`;
  }
  return view;
}

async function readOriginal(deps: MemoryReceiptDeps, original: OriginalFactSnapshot): Promise<MemoryFact | null> {
  if (deps.settings.current.mode === "sample") return deps.sample.factByUuid(original.uuid, original.groupId);
  try {
    const fact = factFrom(await deps.mcp.callTool("get_entity_edge", { uuid: original.uuid, group_id: original.groupId }));
    if (!fact) return null;
    if (fact.group_id && fact.group_id !== original.groupId) return null;
    if (!fact.group_id) fact.group_id = original.groupId;
    return fact;
  } catch (error) {
    deps.logs.push("对照", false, redact(error instanceof Error ? error.message : "读取原事实失败"));
    return null;
  }
}

async function readEpisode(deps: MemoryReceiptDeps, groupId: string, uuid: string): Promise<MemoryEpisode | null> {
  if (deps.settings.current.mode === "sample") {
    return deps.sample.episodes.find((episode) => episode.uuid === uuid && episode.group_id === groupId) ?? null;
  }
  try {
    const episodes = await loadEpisodes(deps, groupId);
    return episodes.find((episode) => episode.uuid === uuid) ?? null;
  } catch (error) {
    deps.logs.push("对照", false, redact(error instanceof Error ? error.message : "读取片段失败"));
    return null;
  }
}

async function readRelated(
  deps: MemoryReceiptDeps,
  groupId: string,
  episodeUuid: string,
): Promise<{ facts: MemoryFact[]; note: string }> {
  if (deps.settings.current.mode === "sample") {
    return { facts: deps.sample.provenance([episodeUuid]).edges, note: "" };
  }
  try {
    const payload = await deps.mcp.callTool(
      "get_episode_entities",
      { episode_uuids: [episodeUuid], group_id: groupId },
      30_000,
    );
    return { facts: factsFrom(payload), note: "" };
  } catch (error) {
    const detail = redact(error instanceof Error ? error.message : "失败");
    return { facts: [], note: `关联结果没有取到（${detail}）。` };
  }
}

function readCorrection(value: unknown): OriginalFactSnapshot | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new SettingsError("更正内容不完整");
  const record = value as Record<string, unknown>;
  return buildCorrectionDraft({
    uuid: textField(record, "uuid"),
    name: textField(record, "name"),
    fact: textField(record, "fact"),
    groupId: textField(record, "groupId"),
    source: textField(record, "source"),
    sourceDescription: textField(record, "sourceDescription"),
    validAt: textField(record, "validAt") || null,
    invalidAt: textField(record, "invalidAt") || null,
  }).original;
}

function textField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function episodesFrom(value: unknown): MemoryEpisode[] {
  const episodes = asRecord(value).episodes;
  if (!Array.isArray(episodes)) return [];
  return episodes.map(asEpisode).filter((episode): episode is MemoryEpisode => episode !== null);
}

function factsFrom(value: unknown): MemoryFact[] {
  const record = asRecord(value);
  const list = Array.isArray(record.edges) ? record.edges : Array.isArray(record.facts) ? record.facts : [];
  return list.map(asFact).filter((fact): fact is MemoryFact => fact !== null);
}

function factFrom(value: unknown): MemoryFact | null {
  const record = asRecord(value);
  return asFact(record) ?? asFact(record.edge) ?? asFact(record.fact);
}

function asEpisode(value: unknown): MemoryEpisode | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string") return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : "",
    content: typeof record.content === "string" ? record.content : "",
    created_at: typeof record.created_at === "string" ? record.created_at : null,
    source: typeof record.source === "string" ? record.source : "",
    source_description: typeof record.source_description === "string" ? record.source_description : "",
    group_id: typeof record.group_id === "string" ? record.group_id : "",
  };
}

function asFact(value: unknown): MemoryFact | null {
  const record = asRecord(value);
  if (typeof record.uuid !== "string" || typeof record.fact !== "string") return null;
  if (typeof record.source_node_uuid !== "string" || typeof record.target_node_uuid !== "string") return null;
  return {
    uuid: record.uuid,
    name: typeof record.name === "string" ? record.name : "",
    fact: record.fact,
    source_node_uuid: record.source_node_uuid,
    target_node_uuid: record.target_node_uuid,
    group_id: typeof record.group_id === "string" ? record.group_id : "",
    created_at: typeof record.created_at === "string" ? record.created_at : null,
    valid_at: typeof record.valid_at === "string" ? record.valid_at : null,
    invalid_at: typeof record.invalid_at === "string" ? record.invalid_at : null,
    expired_at: typeof record.expired_at === "string" ? record.expired_at : null,
    episodes: Array.isArray(record.episodes) ? record.episodes.filter((item): item is string => typeof item === "string") : [],
    attributes: asRecord(record.attributes),
  };
}
