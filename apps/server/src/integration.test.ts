import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  diagnoseIntegration,
  integrationSampleSnapshot,
  INTEGRATION_SAMPLE_SECRET,
  type IntegrationProbe,
} from "@graphiti-ui/domain";
import { SampleMemory } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import {
  collectFromPorts,
  createConfiguredIntegrationProbe,
  type CodyncReadPort,
  type DiagnosticCodyncReads,
  type DiagnosticGraphitiReads,
  type GraphitiReadPort,
} from "./integrationProbe.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { ReceiptStore } from "./receiptStore.js";
import { SettingsStore } from "./settingsStore.js";

function deps(probe: IntegrationProbe | null = null): AppDeps {
  const settings = new SettingsStore(null);
  return {
    settings,
    logs: new LogBuffer(() => new Date("2026-12-01T02:00:00.000Z")),
    mcp: new McpClient(
      {
        async post() {
          throw new Error("集成诊断不应触达 Graphiti 传输层");
        },
      },
      () => settings.current.mcpUrl,
    ),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: true, detail: "healthy" }),
    processes: new ProcessControl(),
    sample: new SampleMemory(new Date("2026-12-01T02:00:00.000Z")),
    integrationProbe: probe,
    now: () => new Date("2026-12-01T02:00:00.000Z"),
    readLogFile: async () => "",
  };
}

async function diagnose(body: unknown, probe?: IntegrationProbe | null) {
  return createApp(deps(probe)).request("/api/integration/diagnose", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("集成诊断接口", () => {
  it("样例接口覆盖全部就绪、Codync 离线和无目标 Bot 权限", async () => {
    const ready = await diagnose({ source: "sample", scenario: "ready" });
    expect(ready.status).toBe(200);
    const readyBody = (await ready.json()) as { outcome: string; summary: string };
    expect(readyBody.outcome).toBe("ready");
    expect(readyBody.summary).not.toContain(INTEGRATION_SAMPLE_SECRET);
    expect(readyBody.summary).not.toContain("/Users/");

    const offline = await diagnose({ source: "sample", scenario: "codync-offline" });
    expect(((await offline.json()) as { outcome: string }).outcome).toBe("codync-offline");

    const permission = await diagnose({ source: "sample", scenario: "bot-permission" });
    const permissionBody = (await permission.json()) as {
      outcome: string;
      codync: { tasks: { kind: string; label: string } };
    };
    expect(permissionBody.outcome).toBe("bot-permission");
    expect(permissionBody.codync.tasks.kind).toBe("permission");
    expect(permissionBody.codync.tasks.label).toBe("权限不足");
  });

  it("样例诊断不调用已注入的本机探针", async () => {
    let called = false;
    const probe: IntegrationProbe = {
      async collect() {
        called = true;
        throw new Error("样例路径不应走到这里");
      },
    };
    const response = await diagnose({ source: "sample", scenario: "tasks-empty" }, probe);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { codync: { tasks: { kind: string } } }).codync.tasks.kind).toBe("empty");
    expect(called).toBe(false);
  });

  it("未接线的本机探测返回尚未接线，并脱敏探针抛出的令牌", async () => {
    const unwired = await diagnose({ source: "live", targetBotId: "sample-dispatch" });
    expect(((await unwired.json()) as { outcome: string }).outcome).toBe("unwired");

    const probe: IntegrationProbe = {
      async collect() {
        throw new Error(`CODYNC_MCP_TOKEN=${INTEGRATION_SAMPLE_SECRET}`);
      },
    };
    const failed = await diagnose({ source: "live" }, probe);
    expect(failed.status).toBe(502);
    const body = (await failed.json()) as { error: string };
    expect(body.error).toContain("[已隐藏]");
    expect(body.error).not.toContain(INTEGRATION_SAMPLE_SECRET);
  });

  it("本机探针的原始错误进入诊断前会被脱敏", async () => {
    const probe: IntegrationProbe = {
      async collect(request) {
        const raw = integrationSampleSnapshot("credential", {
          targetBotId: request.targetBotId,
          groupId: request.groupId,
        });
        return { ...raw, source: "live" as const };
      },
    };
    const response = await diagnose({ source: "live" }, probe);
    expect(response.status).toBe(200);
    const text = JSON.stringify(await response.json());
    expect(text).toContain("凭证失效");
    expect(text).not.toContain(INTEGRATION_SAMPLE_SECRET);
    expect(text).not.toContain("cdy_mcp_");
  });
});

describe("只读探测编排", () => {
  function graphiti(ok = true): GraphitiReadPort {
    return {
      async handshake() {
        return {
          attempted: true,
          ok,
          protocolVersion: ok ? "2025-03-26" : null,
          serverName: ok ? "graphiti" : null,
          serverVersion: ok ? "0.32.1" : null,
          failure: ok ? undefined : { code: "offline", message: "connect ECONNREFUSED 127.0.0.1:8765" },
        };
      },
      async searchFacts() {
        return { ok: true, count: 1 };
      },
    };
  }

  function codync(overrides: Partial<CodyncReadPort> = {}): CodyncReadPort & { calls: string[] } {
    const calls: string[] = [];
    const port: CodyncReadPort & { calls: string[] } = {
      calls,
      async inspectCommand() {
        calls.push("command");
        return {
          command: "codync-host",
          args: ["mcp", "network"],
          available: true,
          resolvedPath: "/opt/homebrew/bin/codync-host",
          detail: "",
        };
      },
      async handshake() {
        calls.push("handshake");
        return {
          ok: false,
          protocolVersion: null,
          serverName: null,
          serverVersion: null,
          failure: { code: "offline", message: "connect ECONNREFUSED 127.0.0.1:9" },
        };
      },
      async workerCapabilities() {
        calls.push("worker_capabilities");
        throw new Error("不应调用 worker_capabilities");
      },
      async listTasks() {
        calls.push("thread_list");
        throw new Error("不应调用 thread_list");
      },
      ...overrides,
    };
    return port;
  }

  it("Codync 握手失败后不再读取能力和任务", async () => {
    const port = codync();
    const searched: string[] = [];
    const snapshot = await collectFromPorts(
      {
        graphiti: {
          ...graphiti(),
          async searchFacts(input) {
            searched.push(input.query);
            return { ok: true, count: 1 };
          },
        },
        codync: port,
      },
      { targetBotId: "sample-dispatch", groupId: "main", now: "2026-12-01T02:00:00.000Z" },
    );
    expect(port.calls).toEqual(["command", "handshake"]);
    expect(searched).toEqual(["集成诊断"]);
    expect(snapshot.toolsCalled).toEqual([
      "initialize",
      "notifications/initialized",
      "search_memory_facts",
      "initialize",
    ]);
    expect(snapshot.codync.tasks).toBeNull();
    expect(diagnoseIntegration(snapshot).outcome).toBe("codync-offline");
  });

  it("Graphiti 握手失败时不发出只读查询", async () => {
    const searched: string[] = [];
    const snapshot = await collectFromPorts(
      {
        graphiti: {
          ...graphiti(false),
          async searchFacts() {
            searched.push("called");
            return { ok: true, count: 1 };
          },
        },
        codync: codync({
          async handshake() {
            return {
              ok: true,
              protocolVersion: "2025-03-26",
              serverName: "codync",
              serverVersion: "sample",
            };
          },
          async workerCapabilities() {
            return {
              ok: true,
              accessLevel: "allow",
              folders: [],
              bots: [
                {
                  botId: "sample-dispatch",
                  name: "样例派单",
                  folder: "/Users/example/Developer/sample-console",
                  level: "allow",
                },
              ],
            };
          },
          async listTasks() {
            return { ok: true, count: 1 };
          },
        }),
      },
      { targetBotId: "sample-dispatch", groupId: "main", now: "2026-12-01T02:00:00.000Z" },
    );
    expect(searched).toEqual([]);
    expect(snapshot.graphiti.query.attempted).toBe(false);
    expect(snapshot.toolsCalled).not.toContain("search_memory_facts");
    expect(diagnoseIntegration(snapshot).outcome).toBe("graphiti-offline");
  });

  it("worker_capabilities 报告凭证失效后不再调用 thread_list", async () => {
    const port = codync({
      async handshake() {
        return {
          ok: true,
          protocolVersion: "2025-03-26",
          serverName: "codync",
          serverVersion: "sample",
        };
      },
      async workerCapabilities() {
        return {
          ok: false,
          accessLevel: null,
          folders: [],
          bots: [],
          failure: { httpStatus: 401, code: "credential", message: `token ${INTEGRATION_SAMPLE_SECRET}` },
        };
      },
    });
    const snapshot = await collectFromPorts(
      { graphiti: graphiti(), codync: port },
      { targetBotId: "sample-dispatch", groupId: "main", now: "2026-12-01T02:00:00.000Z" },
    );
    expect(port.calls).not.toContain("thread_list");
    expect(snapshot.toolsCalled).toContain("worker_capabilities");
    expect(snapshot.toolsCalled).not.toContain("thread_list");
    expect(snapshot.toolsCalled).not.toContain("thread_launch");
    const report = diagnoseIntegration(snapshot);
    expect(report.outcome).toBe("credential");
    expect(JSON.stringify(report)).not.toContain(INTEGRATION_SAMPLE_SECRET);
  });
});

const RECEIPT_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_BODY = "线程正文不应进入诊断";
const FACT_BODY = "事实正文不应进入诊断";

describe("诊断接入与回执核对", () => {
  it("样例诊断不新增回执，核对失败可以再查，成功核对也不会重新提交", async () => {
    const settings = new SettingsStore(null);
    settings.current = { ...settings.current, mode: "sample" };
    const receipts = new ReceiptStore(null, () => new Date("2026-12-01T02:00:00.000Z"));
    const calls: string[] = [];
    const app = createApp({
      ...deps(null),
      settings,
      receipts,
      mcp: new McpClient(
        {
          async post(_url, body) {
            const message = body as { method?: string; params?: { name?: string } };
            calls.push(message.params?.name ?? message.method ?? "post");
            throw new Error("样例核对不应触达 MCP");
          },
        },
        () => settings.current.mcpUrl,
      ),
    });

    const missing = await app.request(`/api/receipts/${RECEIPT_ID}/check`, { method: "POST" });
    expect(missing.status).toBe(404);
    const missingAgain = await app.request(`/api/receipts/${RECEIPT_ID}/check`, { method: "POST" });
    expect(missingAgain.status).toBe(404);
    expect(receipts.book.list()).toHaveLength(0);

    await receipts.record({
      submissionId: RECEIPT_ID,
      name: "备忘",
      groupId: "main",
      source: "text",
      sourceDescription: "graphiti-console",
      body: FACT_BODY,
      status: "unconfirmed",
      kind: "write",
      original: null,
      mode: "sample",
    });
    const checked = await app.request(`/api/receipts/${RECEIPT_ID}/check`, { method: "POST" });
    expect(checked.status).toBe(200);
    const body = (await checked.json()) as { resubmitted: boolean; receipt: { status: string; mode: string; submissionId: string } };
    expect(body.resubmitted).toBe(false);
    expect(body.receipt.status).toBe("unconfirmed");
    expect(body.receipt.mode).toBe("sample");
    expect(body.receipt.submissionId).toBe(RECEIPT_ID);
    const again = await app.request(`/api/receipts/${RECEIPT_ID}/check`, { method: "POST" });
    expect(((await again.json()) as { resubmitted: boolean }).resubmitted).toBe(false);
    expect(receipts.book.list()).toHaveLength(1);

    const diagnosed = await app.request("/api/integration/diagnose", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "sample", scenario: "ready" }),
    });
    expect(diagnosed.status).toBe(200);
    expect(JSON.stringify(await diagnosed.json())).not.toContain(FACT_BODY);
    expect(receipts.book.list()).toHaveLength(1);
    expect(calls).not.toContain("add_memory");
    expect(calls).not.toContain("thread_launch");
  });

  it("未配置时不握手，已完成列表不带出正文，凭证失效不再列任务", async () => {
    const calls: string[] = [];
    const codync = trackingCodync(calls);
    const missing = createConfiguredIntegrationProbe({
      graphiti: trackingGraphiti(calls),
      codync,
      env: {},
      lookupCommand: () => ({ available: false, resolvedPath: null }),
    });
    const unwiredTools = await diagnoseLive(missing, calls);
    expect(unwiredTools.outcome).toBe("codync-offline");
    expect(unwiredTools.codync.command.kind).toBe("offline");
    expect(unwiredTools.codync.command.label).toBe("命令不可用");
    expect(unwiredTools.codync.handshake.kind).toBe("skipped");
    expect(unwiredTools.graphiti.handshake.kind).toBe("ready");
    expect(calls).toContain("search_memory_facts");
    expect(calls).not.toContain("codync-probe");
    expect(calls).not.toContain("add_memory");
    expect(calls).not.toContain("thread_launch");

    calls.length = 0;
    const offline = createConfiguredIntegrationProbe({
      graphiti: trackingGraphiti(calls),
      codync: trackingCodync(calls, { probeError: "connect ECONNREFUSED 127.0.0.1:9" }),
      env: {},
      lookupCommand: () => ({ available: true, resolvedPath: "/opt/homebrew/bin/codync-host" }),
    });
    const offlineReport = await diagnoseLive(offline, calls);
    expect(offlineReport.codync.handshake.kind).toBe("offline");
    expect(offlineReport.codync.tasks.kind).toBe("skipped");
    expect(calls).not.toContain("worker_capabilities");
    expect(calls).not.toContain("thread_list");

    calls.length = 0;
    const ready = createConfiguredIntegrationProbe({
      graphiti: trackingGraphiti(calls),
      codync: trackingCodync(calls),
      env: {},
      lookupCommand: () => ({ available: true, resolvedPath: "/opt/homebrew/bin/codync-host" }),
    });
    const readyReport = await diagnoseLive(ready, calls);
    expect(readyReport.outcome).toBe("ready");
    expect(readyReport.codync.tasks.label).toContain("1");
    const readyText = JSON.stringify(readyReport);
    expect(readyText).not.toContain(THREAD_BODY);
    expect(readyText).not.toContain(FACT_BODY);
    expect(readyText).not.toContain("/Users/");
    expect(readyText).toContain("~/Developer/sample-console");
    expect(calls).not.toContain("thread_launch");
    expect(calls).not.toContain("add_memory");

    calls.length = 0;
    const credential = createConfiguredIntegrationProbe({
      graphiti: trackingGraphiti(calls),
      codync: trackingCodync(calls, { capabilityError: `MCP HTTP 401 ${INTEGRATION_SAMPLE_SECRET}` }),
      env: {},
      lookupCommand: () => ({ available: true, resolvedPath: "/opt/homebrew/bin/codync-host" }),
    });
    const credentialReport = await diagnoseLive(credential, calls);
    expect(credentialReport.outcome).toBe("credential");
    expect(calls).not.toContain("thread_list");
    const credentialText = JSON.stringify(credentialReport);
    expect(credentialText).not.toContain(INTEGRATION_SAMPLE_SECRET);
    expect(credentialText).toContain("[已隐藏]");

    calls.length = 0;
    const leaked = createConfiguredIntegrationProbe({
      graphiti: trackingGraphiti(calls),
      codync: trackingCodync(calls),
      env: {
        CODYNC_MCP_TOKEN: INTEGRATION_SAMPLE_SECRET,
        CODYNC_MCP_ARGV: JSON.stringify(["codync-host", INTEGRATION_SAMPLE_SECRET]),
      },
      lookupCommand: () => {
        throw new Error("参数里有凭证时不应查找命令");
      },
    });
    const leakedReport = await diagnoseLive(leaked, calls);
    expect(leakedReport.codync.command.kind).toBe("offline");
    expect(calls).not.toContain("codync-probe");
    expect(JSON.stringify(leakedReport)).not.toContain(INTEGRATION_SAMPLE_SECRET);
  });

  it("诊断页只调用已有回执核对，导航挂着集成诊断", () => {
    const page = readFileSync(path.resolve(import.meta.dirname, "../../web/src/diagnostic/IntegrationDiagnosticPage.tsx"), "utf8");
    const handoff = readFileSync(path.resolve(import.meta.dirname, "../../web/src/diagnostic/handoff.ts"), "utf8");
    const app = readFileSync(path.resolve(import.meta.dirname, "../../web/src/App.tsx"), "utf8");
    const write = readFileSync(path.resolve(import.meta.dirname, "../../web/src/pages/WritePage.tsx"), "utf8");
    const codync = readFileSync(path.resolve(import.meta.dirname, "../../web/src/codync/CodyncPage.tsx"), "utf8");
    const receipt = readFileSync(path.resolve(import.meta.dirname, "../../web/src/codync/CodyncReceiptPanel.tsx"), "utf8");
    expect(page).toContain("checkReceipt");
    expect(page).not.toContain("submitMemory");
    expect(page).not.toContain('"/api/memory"');
    expect(page).not.toContain('"/api/codync/imports"');
    expect(handoff).toContain('navLabel: "集成诊断"');
    expect(app).toContain("IntegrationDiagnosticPage");
    expect(app).toContain("INTEGRATION_DIAGNOSTIC_HANDOFF");
    expect(write).toContain("到集成诊断核对");
    expect(codync).toContain("CodyncReceiptPanel");
    expect(codync).toContain("onOpenDiagnostic");
    expect(receipt).toContain("到集成诊断核对");
  });
});

async function diagnoseLive(probe: IntegrationProbe, calls: string[]) {
  const response = await createApp(deps(probe)).request("/api/integration/diagnose", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "live", targetBotId: "sample-dispatch", groupId: "main" }),
  });
  expect(response.status).toBe(200);
  const report = (await response.json()) as {
    outcome: string;
    graphiti: { handshake: { kind: string } };
    codync: { command: { kind: string; label: string }; handshake: { kind: string }; tasks: { kind: string; label: string } };
  };
  expect(calls).not.toContain("thread_launch");
  return report;
}

function trackingGraphiti(calls: string[]): DiagnosticGraphitiReads {
  return {
    async listTools() {
      calls.push("tools/list");
      return ["search_memory_facts"];
    },
    info() {
      return { name: "graphiti", version: "0.32.1" };
    },
    async callTool(name) {
      calls.push(name);
      if (name !== "search_memory_facts") throw new Error(`不应调用 ${name}`);
      return { facts: [{ fact: FACT_BODY }] };
    },
  };
}

function trackingCodync(
  calls: string[],
  options: { probeError?: string; capabilityError?: string } = {},
): DiagnosticCodyncReads {
  return {
    async probe() {
      calls.push("codync-probe");
      if (options.probeError) throw new Error(options.probeError);
      return undefined;
    },
    async capabilities() {
      calls.push("worker_capabilities");
      if (options.capabilityError) throw new Error(options.capabilityError);
      return {
        you: { level: "allow", folders: ["/Users/example/Developer/sample-console"] },
        bots: [
          {
            botId: "sample-dispatch",
            name: "样例派单",
            folder: "/Users/example/Developer/sample-console",
            level: "allow",
          },
        ],
      };
    },
    async listDone() {
      calls.push("thread_list");
      return {
        threads: [
          { botId: "sample-dispatch", taskId: "task-1", status: "done", title: "可见", result: THREAD_BODY },
          { botId: "other-bot", taskId: "task-2", status: "done", title: "别人的", result: "另一条正文" },
        ],
      };
    },
  };
}
