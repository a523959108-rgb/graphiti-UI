import { describe, expect, it } from "vitest";
import {
  diagnoseIntegration,
  integrationSampleSnapshot,
  INTEGRATION_SAMPLE_SECRET,
  type IntegrationProbe,
} from "@graphiti-ui/domain";
import { SampleMemory } from "@graphiti-ui/domain";
import { createApp, type AppDeps } from "./app.js";
import { collectFromPorts, type CodyncReadPort, type GraphitiReadPort } from "./integrationProbe.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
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
