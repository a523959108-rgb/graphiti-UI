import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SampleMemory } from "@graphiti-ui/domain";
import { CodyncStore } from "./codyncStore.js";
import {
  ACCEPTANCE_FIXTURES,
  ACCEPTANCE_NOW,
  ACCEPTANCE_REDACTION_SECRET,
  ACCEPTANCE_REDACTION_TASK,
  ACCEPTANCE_SYNTHETIC_BODY,
  ACCEPTANCE_TEST_BOT,
  ACCEPTANCE_TEST_GROUP,
  AcceptanceUsageError,
  runAcceptance,
  runCli,
  type AcceptanceReport,
  type LiveClients,
} from "./liveAcceptance.js";
import { LogBuffer } from "./logBuffer.js";
import type { McpClient } from "./mcpClient.js";
import type { MemoryReceiptDeps } from "./memoryReceipt.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

const STEP_IDS = [
  "graphiti-config",
  "graphiti-handshake",
  "graphiti-query",
  "codync-config",
  "codync-handshake",
  "bot-capability",
  "tasks",
  "write",
  "redaction",
];

const HOME = "/Users/example/Developer/sample-console";

describe("Codync 本机验收", () => {
  it("未配置时不握手，也不写入", async () => {
    const report = await fixture("unconfigured");
    expect(report.ok).toBe(true);
    expect(report.outcome).toBe("unconfigured");
    expect(report.mode).toBe("read");
    expect(report.toolsCalled).toEqual([]);
    expect(report.write).toBeNull();
    expect(report.steps.map((item) => item.id)).toEqual(STEP_IDS);
    expect(report.steps.find((item) => item.id === "graphiti-config")?.label).toBe("未配置");
    expect(report.steps.find((item) => item.id === "codync-config")?.label).toBe("未配置");
    expect(report.steps.find((item) => item.id === "graphiti-handshake")?.status).toBe("skip");
    expect(report.steps.find((item) => item.id === "tasks")?.label).toBe("未检查");
    expect(report.steps.find((item) => item.id === "write")?.status).toBe("skip");
    expect(report.summary).toContain("没有发起握手");
  });

  it("只读夹具报告能力，不调用写入或派单", async () => {
    const report = await fixture("read-only");
    const text = JSON.stringify(report);
    expect(report.ok).toBe(true);
    expect(report.outcome).toBe("read-only");
    expect(report.write).toBeNull();
    expect(report.toolsCalled).toContain("search_memory_facts");
    expect(report.toolsCalled).toContain("worker_capabilities");
    expect(report.toolsCalled).toContain("thread_list");
    expect(report.toolsCalled).not.toContain("add_memory");
    expect(report.toolsCalled).not.toContain("thread_launch");
    expect(report.steps.find((item) => item.id === "bot-capability")?.label).toBe("只读");
    expect(report.steps.find((item) => item.id === "tasks")?.label).toBe("空任务列表");
    expect(report.steps.find((item) => item.id === "write")?.status).toBe("skip");
    expect(text).toContain("~/Developer/sample-console");
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
  });

  it("超时后仍能找到回执，重复提交不会再写", async () => {
    const report = await fixture("timeout");
    expect(report.ok).toBe(true);
    expect(report.outcome).toBe("timeout");
    expect(report.write).toMatchObject({
      attempted: true,
      duplicate: true,
      resubmitted: false,
      receiptFound: true,
      receiptStatus: "unconfirmed",
      writerCalls: 1,
    });
    expect(report.write?.memoryTools.filter((name) => name === "add_memory")).toEqual(["add_memory"]);
    expect(report.toolsCalled).not.toContain("add_memory");
    expect(report.toolsCalled).not.toContain("thread_launch");
    expect(report.summary).toContain("没有重新写入");
    expect(JSON.stringify(report)).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
  });

  it("重复提交返回同一条回执，并且能核对到片段", async () => {
    const report = await fixture("duplicate");
    expect(report.ok).toBe(true);
    expect(report.outcome).toBe("duplicate");
    expect(report.write).toMatchObject({
      duplicate: true,
      resubmitted: false,
      receiptFound: true,
      receiptStatus: "matched",
      writerCalls: 1,
    });
    expect(report.write?.submissionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(report.write?.memoryTools.filter((name) => name === "add_memory")).toEqual(["add_memory"]);
    expect(report.steps.find((item) => item.id === "write")?.detail).toContain("这条结论已经导入过这一分组，返回已有回执。");
    expect(JSON.stringify(report)).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
  });

  it("脱敏夹具去掉凭证、任务正文和家目录", async () => {
    const report = await fixture("redaction");
    const text = JSON.stringify(report);
    expect(report.ok).toBe(true);
    expect(report.steps.find((item) => item.id === "redaction")?.status).toBe("pass");
    expect(text).not.toContain(ACCEPTANCE_REDACTION_SECRET);
    expect(text).not.toContain(ACCEPTANCE_REDACTION_TASK);
    expect(text).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("/home/");
    expect(text).not.toContain("ada");
    expect(text).toContain("[已隐藏]");
    expect(text).toContain("~");
  });

  it("无权限夹具连得上，但不写入，也不把任务说成 0 条", async () => {
    const report = await fixture("permission");
    expect(report.ok).toBe(true);
    expect(report.mode).toBe("read");
    expect(report.outcome).toBe("bot-permission");
    expect(report.write).toBeNull();
    expect(report.toolsCalled).not.toContain("add_memory");
    expect(report.toolsCalled).not.toContain("thread_launch");
    expect(report.steps.find((item) => item.id === "bot-capability")).toMatchObject({ status: "fail", label: "权限不足" });
    expect(report.steps.find((item) => item.id === "tasks")?.label).not.toBe("空任务列表");
    expect(report.steps.find((item) => item.id === "write")?.status).toBe("skip");
    expect(report.summary).toContain("没有写入");
    expect(JSON.stringify(report)).not.toContain("/Users/");
  });

  it("全部夹具的输出都没有敏感内容", async () => {
    for (const name of ACCEPTANCE_FIXTURES) {
      const text = JSON.stringify(await fixture(name));
      expect(text).not.toContain(ACCEPTANCE_REDACTION_SECRET);
      expect(text).not.toContain(ACCEPTANCE_REDACTION_TASK);
      expect(text).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
      expect(text).not.toContain("/Users/");
      expect(text).not.toContain("/home/");
    }
  });

  it("命令行夹具不连接服务，错误参数不会回显路径", async () => {
    let out = "";
    expect(await runCli(["--fixture", "unconfigured"], { stdout: (line) => (out += line) })).toBe(0);
    expect(out).toContain("未配置");
    expect(out).toContain("没有发起握手");

    let redacted = "";
    expect(await runCli(["--fixture", "redaction", "--json"], { stdout: (line) => (redacted += line) })).toBe(0);
    expect(redacted).not.toContain(ACCEPTANCE_REDACTION_SECRET);
    expect(redacted).not.toContain("/Users/");
    expect(JSON.parse(redacted).ok).toBe(true);

    let help = "";
    expect(await runCli(["--help"], { stdout: (line) => (help += line) })).toBe(0);
    expect(help).toContain("--group");

    let missing = "";
    expect(await runCli(["--write"], { stderr: (line) => (missing += line) })).toBe(2);
    expect(missing).toContain("测试 Bot");

    let mainGroup = "";
    expect(
      await runCli(["--write", "--bot", ACCEPTANCE_TEST_BOT, "--group", "main"], { stderr: (line) => (mainGroup += line) }),
    ).toBe(2);
    expect(mainGroup).toContain("独立测试分组");

    let leaked = "";
    expect(
      await runCli(["--write", "--bot", "/home/ada/secret", "--group", ACCEPTANCE_TEST_GROUP], {
        stderr: (line) => (leaked += line),
      }),
    ).toBe(2);
    expect(leaked).not.toContain("/home/");
    expect(leaked).not.toContain("ada");
  });

  it("没有客户端时不会自己去连接", async () => {
    await expect(runAcceptance({ source: "live", mode: "read" })).rejects.toBeInstanceOf(AcceptanceUsageError);
  });

  it("非回环地址不会发起探测，输出里也没有主机名", async () => {
    const calls: string[] = [];
    const report = await runAcceptance({
      source: "live",
      mode: "read",
      now: ACCEPTANCE_NOW,
      clients: clients({
        env: { GRAPHITI_MCP_URL: "http://example.com/mcp" },
        calls,
        level: "allow",
        present: true,
      }),
    });
    expect(calls).toEqual([]);
    expect(report.ok).toBe(false);
    expect(report.outcome).toBe("unconfigured");
    expect(JSON.stringify(report)).not.toContain("example.com");
  });

  it("地址里的凭证不会进入报告", async () => {
    const report = await runAcceptance({
      source: "live",
      mode: "read",
      now: ACCEPTANCE_NOW,
      clients: clients({
        env: { GRAPHITI_MCP_URL: "http://user:s3cret-token@127.0.0.1:8765/mcp" },
        calls: [],
        level: "allow",
        present: true,
      }),
    });
    const text = JSON.stringify(report);
    expect(report.outcome).toBe("unconfigured");
    expect(text).not.toContain("s3cret-token");
    expect(text).not.toContain("user:");
    expect(text).toContain("凭证");
  });

  it("目标 Bot 不在授权列表里时不写入", async () => {
    const calls: string[] = [];
    const report = await runAcceptance({
      source: "live",
      mode: "write",
      targetBotId: ACCEPTANCE_TEST_BOT,
      groupId: ACCEPTANCE_TEST_GROUP,
      now: ACCEPTANCE_NOW,
      clients: clients({ calls, level: "allow", present: false }),
    });
    expect(report.ok).toBe(false);
    expect(report.outcome).toBe("refused");
    expect(report.write?.writerCalls).toBe(0);
    expect(calls).not.toContain("add_memory");
    expect(calls).not.toContain("thread_launch");
    expect(JSON.stringify(report)).not.toContain("/Users/");
  });

  it("只读级别仍走记忆回写，不派单", async () => {
    const calls: string[] = [];
    const report = await runAcceptance({
      source: "live",
      mode: "write",
      targetBotId: ACCEPTANCE_TEST_BOT,
      groupId: ACCEPTANCE_TEST_GROUP,
      now: ACCEPTANCE_NOW,
      clients: clients({ calls, level: "read", present: true }),
    });
    expect(report.ok).toBe(true);
    expect(report.write).toMatchObject({ duplicate: true, resubmitted: false, receiptStatus: "matched", writerCalls: 1 });
    expect(calls.filter((name) => name === "add_memory")).toEqual(["add_memory"]);
    expect(calls).not.toContain("thread_launch");
    expect(calls).not.toContain("thread_read");
    expect(JSON.stringify(report)).not.toContain(ACCEPTANCE_REDACTION_SECRET);
    expect(JSON.stringify(report)).toContain("~/Developer/sample-console");
  });

  it("再次运行沿用同一条回执，不再写入", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "codync-accept-"));
    const calls: string[] = [];
    const first = await runAcceptance({
      source: "live",
      mode: "write",
      targetBotId: ACCEPTANCE_TEST_BOT,
      groupId: ACCEPTANCE_TEST_GROUP,
      now: ACCEPTANCE_NOW,
      clients: await persistedClients(dir, calls),
    });
    const second = await runAcceptance({
      source: "live",
      mode: "write",
      targetBotId: ACCEPTANCE_TEST_BOT,
      groupId: ACCEPTANCE_TEST_GROUP,
      now: ACCEPTANCE_NOW,
      clients: await persistedClients(dir, calls),
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.write?.writerCalls).toBe(0);
    expect(second.write?.duplicate).toBe(true);
    expect(second.write?.resubmitted).toBe(false);
    expect(second.write?.submissionId).toBe(first.write?.submissionId);
    expect(second.write?.receiptFound).toBe(true);
    expect(calls.filter((name) => name === "add_memory")).toEqual(["add_memory"]);
    expect(JSON.stringify(second)).not.toContain(dir);
    expect(JSON.stringify(second)).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
  });

  it("探测越界时不写入", async () => {
    const calls: string[] = [];
    const report = await runAcceptance({
      source: "live",
      mode: "write",
      targetBotId: ACCEPTANCE_TEST_BOT,
      groupId: ACCEPTANCE_TEST_GROUP,
      now: ACCEPTANCE_NOW,
      clients: {
        ...clients({ calls, level: "allow", present: true }),
        probe: {
          async collect() {
            return {
              checkedAt: ACCEPTANCE_NOW,
              targetBotId: ACCEPTANCE_TEST_BOT,
              groupId: ACCEPTANCE_TEST_GROUP,
              source: "live",
              scenario: null,
              toolsCalled: ["initialize", "thread_launch"],
              graphiti: {
                handshake: { attempted: true, ok: true, protocolVersion: null, serverName: null, serverVersion: null },
                query: { tool: "search_memory_facts", attempted: true, ok: true, count: 0 },
              },
              codync: {
                command: { command: "codync-host", args: ["mcp"], available: true, resolvedPath: null, detail: "" },
                handshake: { attempted: true, ok: true, protocolVersion: null, serverName: null, serverVersion: null },
                capabilities: null,
                tasks: null,
              },
            };
          },
        },
      },
    });
    expect(report.ok).toBe(false);
    expect(report.outcome).toBe("probe-violation");
    expect(report.write).toBeNull();
    expect(calls).not.toContain("add_memory");
    expect(report.summary).toContain("没有写入");
  });
});

function fixture(name: (typeof ACCEPTANCE_FIXTURES)[number]): Promise<AcceptanceReport> {
  return runAcceptance({ source: "fixture", fixture: name, now: ACCEPTANCE_NOW });
}

function clients(input: {
  env?: NodeJS.ProcessEnv;
  calls: string[];
  level: "read" | "allow";
  present: boolean;
}): LiveClients {
  const memory = memoryDeps(null, input.calls, false);
  return {
    env: input.env ?? {},
    graphiti: {
      async listTools() {
        input.calls.push("listTools");
        return ["search_memory_facts"];
      },
      info: () => ({ name: "graphiti", version: "0" }),
      async callTool(name: string) {
        input.calls.push(name);
        return { facts: [] };
      },
    },
    codync: {
      async probe() {
        input.calls.push("probe");
        return { ok: true };
      },
      async capabilities() {
        input.calls.push("capabilities");
        return {
          you: { level: input.level, folders: [HOME] },
          bots: input.present
            ? [{ botId: ACCEPTANCE_TEST_BOT, name: "验收 Bot", folder: HOME, level: input.level }]
            : [{ botId: "other-bot", name: "其他 Bot", folder: HOME, level: "allow" }],
          token: ACCEPTANCE_REDACTION_SECRET,
        };
      },
      async listDone() {
        input.calls.push("listDone");
        return { threads: [] };
      },
    },
    lookupCommand: () => ({ available: true, resolvedPath: null }),
    memory: memory.deps,
    imports: memory.imports,
  };
}

async function persistedClients(dir: string, calls: string[]): Promise<LiveClients> {
  const memory = memoryDeps(dir, calls, false);
  await memory.deps.receipts.load();
  await memory.imports.load();
  return {
    env: {},
    graphiti: {
      async listTools() {
        return ["search_memory_facts"];
      },
      info: () => ({ name: "graphiti", version: "0" }),
      async callTool() {
        return { facts: [] };
      },
    },
    codync: {
      async probe() {
        return { ok: true };
      },
      async capabilities() {
        return {
          you: { level: "allow", folders: [HOME] },
          bots: [{ botId: ACCEPTANCE_TEST_BOT, name: "验收 Bot", folder: HOME, level: "allow" }],
        };
      },
      async listDone() {
        return { threads: [] };
      },
    },
    lookupCommand: () => ({ available: true, resolvedPath: null }),
    memory: memory.deps,
    imports: memory.imports,
  };
}

function memoryDeps(
  dir: string | null,
  calls: string[],
  timeout: boolean,
): { deps: MemoryReceiptDeps; imports: CodyncStore } {
  const settings = new SettingsStore(null);
  settings.current = {
    mcpUrl: "http://127.0.0.1:9/mcp",
    groupId: ACCEPTANCE_TEST_GROUP,
    logFilePath: "",
    startCommand: [],
    mode: "live",
    modelLabel: "",
    embedderLabel: "",
    embeddingDimensions: "",
  };
  const receipts = new ReceiptStore(dir ? path.join(dir, "receipts.json") : null, () => new Date(ACCEPTANCE_NOW));
  const imports = new CodyncStore(dir ? path.join(dir, "codync-imports.json") : null);
  const deps: MemoryReceiptDeps = {
    settings,
    logs: new LogBuffer(() => new Date(ACCEPTANCE_NOW)),
    mcp: fakeMcp(receipts, calls, timeout),
    sample: new SampleMemory(),
    now: () => new Date(ACCEPTANCE_NOW),
    receipts,
  };
  return { deps, imports };
}

function fakeMcp(receipts: ReceiptStore, calls: string[], timeout: boolean): McpClient {
  return {
    info: () => ({ name: "graphiti", version: "0" }),
    listTools: () => Promise.resolve(["add_memory", "get_episodes"]),
    callTool: (name: string) => {
      calls.push(name);
      if (name === "add_memory") {
        if (timeout) {
          const error = new Error("The operation was aborted due to timeout");
          error.name = "TimeoutError";
          throw error;
        }
        return Promise.resolve({ message: "queued" });
      }
      if (name === "get_episodes") {
        const receipt = receipts.book.list()[0];
        if (!receipt) return Promise.resolve({ episodes: [] });
        return Promise.resolve({
          episodes: [
            {
              uuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
              name: "验收片段",
              content: "",
              created_at: ACCEPTANCE_NOW,
              source: "text",
              source_description: `submission:${receipt.submissionId}`,
              group_id: receipt.groupId,
            },
          ],
        });
      }
      return Promise.resolve({});
    },
  } as unknown as McpClient;
}
