import { describe, expect, it } from "vitest";
import {
  DISPATCH_SAMPLE_DRAFT,
  DISPATCH_SAMPLE_FOLDER,
  DISPATCH_SAMPLE_GROUP,
  parseTaskDraftFile,
  parseWorkerCapabilities,
  sampleCapabilitiesPayload,
  type DispatchRole,
  type WorkerCapabilities,
} from "./dispatch.js";
import { inspectWorkerCapabilities, suggestDispatchBots, type BotAssignment, type BotSuggestDraft } from "./botSuggest.js";

const OTHER_GROUP = "dispatch-south";

function ready(mutate?: (raw: Record<string, unknown>) => void): WorkerCapabilities {
  const raw = sampleCapabilitiesPayload();
  mutate?.(raw);
  const inspected = inspectWorkerCapabilities(raw);
  if (inspected.state !== "ready") throw new Error(inspected.detail);
  return inspected.capabilities;
}

function botsOf(raw: Record<string, unknown>): Record<string, unknown>[] {
  return raw.bots as Record<string, unknown>[];
}

function suggest(role: DispatchRole, capabilities: WorkerCapabilities | null, draft: BotSuggestDraft = DISPATCH_SAMPLE_DRAFT, extra?: {
  connected?: boolean;
  history?: BotAssignment[];
  capabilityDetail?: string;
}) {
  return suggestDispatchBots({
    role,
    draft,
    connected: extra?.connected ?? true,
    capabilities,
    capabilityDetail: extra?.capabilityDetail,
    history: extra?.history,
  });
}

describe("选 Bot 建议", () => {
  it("样例里实施建议纸样 Cursor，评审建议墨线 Codex", () => {
    const capabilities = ready();
    const implement = suggest("implement", capabilities);
    const review = suggest("review", capabilities);
    expect(implement.status).toBe("ready");
    expect(implement.choices.find((item) => item.recommended)?.botId).toBe("bot-cursor");
    expect(implement.choices.find((item) => item.botId === "bot-cursor")?.reasons.join("")).toContain("建议担任实施");
    expect(review.choices.find((item) => item.recommended)?.botId).toBe("bot-codex");
    expect(review.choices.find((item) => item.botId === "bot-cursor")?.selectable).toBe(false);
    expect(review.choices.find((item) => item.botId === "bot-cursor")?.reasons.join("")).toContain("已知角色是实施，这次要选评审");
    expect(review.choices.find((item) => item.botId === "bot-codex")?.selectable).toBe(true);
  });

  it("授权撤回后不再建议原来的 Bot", () => {
    const capabilities = ready((raw) => {
      const bots = botsOf(raw);
      const cursor = bots.find((bot) => bot.botId === "bot-cursor");
      if (cursor) cursor.level = "read";
      bots.push({
        botId: "bot-spare",
        name: "备用纸样",
        agent: "cursor",
        folder: DISPATCH_SAMPLE_FOLDER,
        projects: [DISPATCH_SAMPLE_FOLDER],
        level: "ask",
        roles: ["implement"],
      });
    });
    const result = suggest("implement", capabilities);
    const cursor = result.choices.find((item) => item.botId === "bot-cursor");
    const spare = result.choices.find((item) => item.botId === "bot-spare");
    expect(result.status).toBe("ready");
    expect(cursor?.selectable).toBe(false);
    expect(cursor?.reasons.join("")).toContain("授权已撤回");
    expect(spare?.recommended).toBe(true);
    expect(result.choices[0]?.botId).toBe("bot-spare");

    const readOnly = ready((raw) => {
      (raw.you as Record<string, unknown>).level = "read";
    });
    const blocked = suggest("implement", readOnly);
    expect(blocked.status).toBe("read-only");
    expect(blocked.statusLabel).toBe("只读");
    expect(blocked.choices.some((item) => item.selectable)).toBe(false);
    expect(blocked.statusDetail).toContain("read");
  });

  it("目录不符的 Bot 不可选，并说明草稿目录和授权目录", () => {
    const capabilities = ready((raw) => {
      (raw.you as Record<string, unknown>).folders = ["/tmp/other-studio"];
      const cursor = botsOf(raw).find((bot) => bot.botId === "bot-cursor");
      if (cursor) {
        cursor.folder = "/tmp/other-studio";
        cursor.projects = ["/tmp/other-studio"];
      }
    });
    const result = suggest("implement", capabilities);
    const cursor = result.choices.find((item) => item.botId === "bot-cursor");
    expect(cursor?.selectable).toBe(false);
    expect(cursor?.reasons.join("")).toContain("工作目录不符");
    expect(cursor?.reasons.join("")).toContain(DISPATCH_SAMPLE_FOLDER);
    expect(cursor?.reasons.join("")).toContain("/tmp/other-studio");
    expect(result.choices.find((item) => item.recommended)?.botId).not.toBe("bot-cursor");
  });

  it("评审只接受已知评审角色，返回的角色优先于别的分组里的记录", () => {
    const capabilities = ready();
    const otherGroup: BotAssignment = {
      botId: "bot-cursor",
      role: "review",
      folder: DISPATCH_SAMPLE_FOLDER,
      projectId: DISPATCH_SAMPLE_DRAFT.projectId,
      groupId: OTHER_GROUP,
    };
    const leaked = suggest("review", capabilities, DISPATCH_SAMPLE_DRAFT, { history: [otherGroup] });
    expect(leaked.choices.find((item) => item.recommended)?.botId).toBe("bot-codex");
    expect(leaked.choices.find((item) => item.botId === "bot-cursor")?.reasons.join("")).not.toContain("已有偏好");

    const unlabeled = ready((raw) => {
      for (const bot of botsOf(raw)) delete bot.roles;
    });
    const sameScope: BotAssignment[] = [
      {
        botId: "bot-cursor",
        role: "implement",
        folder: DISPATCH_SAMPLE_FOLDER,
        projectId: DISPATCH_SAMPLE_DRAFT.projectId,
        groupId: DISPATCH_SAMPLE_GROUP,
      },
      {
        botId: "bot-codex",
        role: "review",
        folder: DISPATCH_SAMPLE_FOLDER,
        projectId: DISPATCH_SAMPLE_DRAFT.projectId,
        groupId: DISPATCH_SAMPLE_GROUP,
      },
    ];
    const fromHistory = suggest("review", unlabeled, DISPATCH_SAMPLE_DRAFT, { history: sameScope });
    expect(fromHistory.choices.find((item) => item.recommended)?.botId).toBe("bot-codex");
    expect(fromHistory.choices.find((item) => item.botId === "bot-cursor")?.selectable).toBe(false);
    expect(fromHistory.choices.find((item) => item.botId === "bot-cursor")?.reasons.join("")).toContain("已知角色是实施");

    const overridden = suggest("implement", capabilities, DISPATCH_SAMPLE_DRAFT, {
      history: [
        {
          botId: "bot-codex",
          role: "implement",
          folder: DISPATCH_SAMPLE_FOLDER,
          projectId: DISPATCH_SAMPLE_DRAFT.projectId,
          groupId: DISPATCH_SAMPLE_GROUP,
        },
      ],
    });
    expect(overridden.choices.find((item) => item.botId === "bot-codex")?.selectable).toBe(false);
    expect(overridden.choices.find((item) => item.botId === "bot-codex")?.reasons.join("")).toContain("这次要选实施");
  });

  it("能力未知和服务断开时不给建议", () => {
    const mystery = inspectWorkerCapabilities({ you: { level: "mystery" }, bots: [{ botId: "bot-cursor", level: "auto" }] });
    expect(mystery.state).toBe("unknown");
    if (mystery.state !== "unknown") return;
    const unknown = suggest("implement", null, DISPATCH_SAMPLE_DRAFT, { capabilityDetail: mystery.detail });
    expect(unknown.status).toBe("unknown");
    expect(unknown.statusLabel).toBe("能力未知");
    expect(unknown.choices).toEqual([]);
    expect(unknown.statusDetail).toContain("无法识别");

    const missingLevel = parseWorkerCapabilities({ you: { folders: [DISPATCH_SAMPLE_FOLDER] }, bots: [] });
    expect(missingLevel.levelKnown).toBe(false);
    expect(suggest("review", missingLevel).statusLabel).toBe("能力未知");

    const disconnected = suggest("implement", ready(), DISPATCH_SAMPLE_DRAFT, { connected: false });
    expect(disconnected.status).toBe("disconnected");
    expect(disconnected.statusLabel).toBe("服务断开");
    expect(disconnected.choices).toEqual([]);
  });

  it("旧草稿按名称对齐，没有目录时使用 Bot 当前目录", () => {
    const [named] = parseTaskDraftFile({
      version: 1,
      drafts: [
        {
          id: "draft-old",
          projectId: DISPATCH_SAMPLE_DRAFT.projectId,
          projectName: "北窗纸样",
          groupId: DISPATCH_SAMPLE_GROUP,
          goal: "旧草稿只记了 Bot 名称",
          codyncBot: "纸样 Cursor",
          workdir: DISPATCH_SAMPLE_FOLDER,
        },
      ],
    });
    expect(named?.botId).toBe("纸样 Cursor");
    const namedResult = suggest("implement", ready(), named);
    const cursor = namedResult.choices.find((item) => item.botId === "bot-cursor");
    expect(cursor?.recommended).toBe(true);
    expect(cursor?.reasons.join("")).toContain("旧草稿没有单独的 Bot ID");
    expect(cursor?.launchFolder).toBe(DISPATCH_SAMPLE_FOLDER);

    const [bare] = parseTaskDraftFile({
      version: 1,
      drafts: [
        {
          id: "draft-old-dir",
          projectId: DISPATCH_SAMPLE_DRAFT.projectId,
          projectName: "北窗纸样",
          groupId: DISPATCH_SAMPLE_GROUP,
          goal: "旧草稿没有目录",
          codyncBot: "纸样 Cursor",
        },
      ],
    });
    expect(bare?.folder).toBe("");
    const bareResult = suggest("implement", ready(), bare);
    const bareCursor = bareResult.choices.find((item) => item.botId === "bot-cursor");
    expect(bareCursor?.selectable).toBe(true);
    expect(bareCursor?.launchFolder).toBe(DISPATCH_SAMPLE_FOLDER);
    expect(bareCursor?.reasons.join("")).toContain("旧草稿没有工作目录");
  });
});
