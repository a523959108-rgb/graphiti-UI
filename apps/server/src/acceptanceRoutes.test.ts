import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SampleMemory } from "@graphiti-ui/domain";
import { Hono } from "hono";
import { mountAcceptanceRoutes, type AcceptanceRouteDeps } from "./acceptanceRoutes.js";
import { createApp, type AppDeps } from "./app.js";
import {
  ACCEPTANCE_NOW,
  ACCEPTANCE_REDACTION_SECRET,
  ACCEPTANCE_REDACTION_TASK,
  ACCEPTANCE_SYNTHETIC_BODY,
  type AcceptanceReport,
} from "./liveAcceptance.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";

const NOW = new Date(ACCEPTANCE_NOW);

function routeDeps(opened: { count: number }): AcceptanceRouteDeps {
  return {
    logs: new LogBuffer(() => NOW),
    now: () => NOW,
    openLive: async () => {
      opened.count += 1;
      throw new Error(`连接失败 /home/ada/secret ${ACCEPTANCE_REDACTION_SECRET}`);
    },
  };
}

function appWith(opened: { count: number }) {
  const app = new Hono();
  mountAcceptanceRoutes(app, routeDeps(opened));
  return app;
}

function post(app: Hono, body: unknown, headers: Record<string, string> = {}) {
  return app.request("/api/integration/acceptance", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function payload(response: Response) {
  return (await response.json()) as { report: AcceptanceReport; text: string; error?: string };
}

describe("Codync 验收接口", () => {
  it("只读夹具不连接，也不调用写入或派单", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), { source: "fixture", fixture: "read-only" });
    expect(response.status).toBe(200);
    const body = await payload(response);
    expect(opened.count).toBe(0);
    expect(body.report.ok).toBe(true);
    expect(body.report.mode).toBe("read");
    expect(body.report.outcome).toBe("read-only");
    expect(body.report.write).toBeNull();
    expect(body.report.toolsCalled).not.toContain("add_memory");
    expect(body.report.toolsCalled).not.toContain("thread_launch");
    expect(body.report.steps.find((item) => item.id === "write")?.status).toBe("skip");
    expect(body.text).toContain("只读");
    expect(body.text).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
    expect(body.text).not.toContain("/Users/");
  });

  it("未配置夹具不握手", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), { source: "fixture", fixture: "unconfigured" });
    const body = await payload(response);
    expect(response.status).toBe(200);
    expect(opened.count).toBe(0);
    expect(body.report.outcome).toBe("unconfigured");
    expect(body.report.toolsCalled).toEqual([]);
    expect(body.report.steps.find((item) => item.id === "graphiti-handshake")?.status).toBe("skip");
    expect(body.report.steps.find((item) => item.id === "write")?.status).toBe("skip");
  });

  it("无权限夹具失败在 Bot，不写成空任务列表，也不写入", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), { source: "fixture", fixture: "permission" });
    const body = await payload(response);
    expect(response.status).toBe(200);
    expect(opened.count).toBe(0);
    expect(body.report.ok).toBe(true);
    expect(body.report.outcome).toBe("bot-permission");
    expect(body.report.write).toBeNull();
    expect(body.report.toolsCalled).not.toContain("add_memory");
    expect(body.report.toolsCalled).not.toContain("thread_launch");
    expect(body.report.steps.find((item) => item.id === "bot-capability")?.label).toBe("权限不足");
    expect(body.report.steps.find((item) => item.id === "tasks")?.label).not.toBe("空任务列表");
    expect(body.report.steps.find((item) => item.id === "write")?.status).toBe("skip");
  });

  it("超时夹具留下暂未确认的回执，并且没有重新写入", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), { source: "fixture", fixture: "timeout" });
    const body = await payload(response);
    expect(response.status).toBe(200);
    expect(opened.count).toBe(0);
    expect(body.report.outcome).toBe("timeout");
    expect(body.report.write).toMatchObject({
      duplicate: true,
      resubmitted: false,
      receiptFound: true,
      receiptStatus: "unconfirmed",
      writerCalls: 1,
    });
    expect(body.report.write?.memoryTools.filter((name) => name === "add_memory")).toEqual(["add_memory"]);
    expect(body.text).toContain("没有重新写入");
    expect(body.text).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
  });

  it("重复提交夹具返回同一条已对上的回执", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), { source: "fixture", fixture: "duplicate" });
    const body = await payload(response);
    expect(response.status).toBe(200);
    expect(opened.count).toBe(0);
    expect(body.report.outcome).toBe("duplicate");
    expect(body.report.write).toMatchObject({
      duplicate: true,
      resubmitted: false,
      receiptFound: true,
      receiptStatus: "matched",
      writerCalls: 1,
    });
    expect(JSON.stringify(body)).not.toContain(ACCEPTANCE_SYNTHETIC_BODY);
  });

  it("脱敏夹具去掉凭证、任务正文和家目录", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), { source: "fixture", fixture: "redaction" });
    const body = await payload(response);
    const text = JSON.stringify(body);
    expect(response.status).toBe(200);
    expect(opened.count).toBe(0);
    expect(body.report.steps.find((item) => item.id === "redaction")?.status).toBe("pass");
    expect(text).not.toContain(ACCEPTANCE_REDACTION_SECRET);
    expect(text).not.toContain(ACCEPTANCE_REDACTION_TASK);
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("/home/");
    expect(text).toContain("[已隐藏]");
  });

  it("拒绝命令、凭证和多余字段，也不回显它们", async () => {
    const opened = { count: 0 };
    const response = await post(appWith(opened), {
      source: "fixture",
      fixture: "read-only",
      command: "npm run accept:codync -- --write",
      token: ACCEPTANCE_REDACTION_SECRET,
      url: "http://user:secret@example.com/mcp",
    });
    const text = await response.text();
    expect(response.status).toBe(400);
    expect(opened.count).toBe(0);
    expect(text).not.toContain(ACCEPTANCE_REDACTION_SECRET);
    expect(text).not.toContain("npm run");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("secret");
  });

  it("样例不能顺带要求写入，分组也不能是 main", async () => {
    const opened = { count: 0 };
    const mixed = await post(appWith(opened), {
      source: "fixture",
      fixture: "timeout",
      mode: "write",
      targetBotId: "accept-bot",
      groupId: "accept-codync",
    });
    expect(mixed.status).toBe(400);
    const mainGroup = await post(appWith(opened), {
      source: "live",
      mode: "write",
      targetBotId: "accept-bot",
      groupId: "main",
    });
    expect(mainGroup.status).toBe(400);
    expect(await mainGroup.text()).toContain("独立测试分组");
    const missing = await post(appWith(opened), { source: "live", mode: "write", groupId: "accept-codync" });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain("测试 Bot");
    expect(opened.count).toBe(0);
  });

  it("本机请求先校验，错误会被脱敏，并且过大的请求不会被解析", async () => {
    const opened = { count: 0 };
    const live = await post(appWith(opened), { source: "live", mode: "read" });
    const liveText = await live.text();
    expect(live.status).toBe(500);
    expect(opened.count).toBe(1);
    expect(liveText).not.toContain(ACCEPTANCE_REDACTION_SECRET);
    expect(liveText).not.toContain("/home/");
    expect(liveText).not.toContain("ada");

    const huge = await post(appWith(opened), { source: "fixture", fixture: "read-only" }, { "content-length": "9000" });
    expect(huge.status).toBe(400);
    expect(opened.count).toBe(1);
  });

  it("诊断接口保持只读，验收面板只接到验收模块", async () => {
    const settings = new SettingsStore(null);
    const deps: AppDeps = {
      settings,
      logs: new LogBuffer(() => NOW),
      mcp: new McpClient(
        {
          async post() {
            throw new Error("诊断接口不应触达传输层");
          },
        },
        () => settings.current.mcpUrl,
      ),
      probe: async () => ({ listening: false, pid: null, command: null }),
      fetchHealth: async () => ({ ok: true, detail: "healthy" }),
      processes: new ProcessControl(),
      sample: new SampleMemory(NOW),
      now: () => NOW,
      readLogFile: async () => "",
    };
    const diagnosed = await createApp(deps).request("/api/integration/diagnose", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: "sample",
        scenario: "ready",
        mode: "write",
        command: "npm run accept:codync",
        token: ACCEPTANCE_REDACTION_SECRET,
      }),
    });
    expect(diagnosed.status).toBe(200);
    const diagnosedText = await diagnosed.text();
    const diagnosedBody = JSON.parse(diagnosedText) as { outcome: string; write?: unknown };
    expect(diagnosedBody.outcome).toBe("ready");
    expect(diagnosedBody.write).toBeUndefined();
    expect(diagnosedText).not.toContain(ACCEPTANCE_REDACTION_SECRET);

    const accepted = await createApp(deps).request("/api/integration/acceptance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "fixture", fixture: "read-only" }),
    });
    expect(accepted.status).toBe(200);

    const routes = readFileSync(new URL("./integrationRoutes.ts", import.meta.url), "utf8");
    const appSource = readFileSync(new URL("./app.ts", import.meta.url), "utf8");
    const page = readFileSync(new URL("../../web/src/diagnostic/IntegrationDiagnosticPage.tsx", import.meta.url), "utf8");
    const panel = readFileSync(new URL("../../web/src/diagnostic/AcceptancePanel.tsx", import.meta.url), "utf8");
    expect(routes).not.toContain("runAcceptance");
    expect(routes).not.toContain("submitMemory");
    expect(appSource).toContain("mountAcceptanceRoutes");
    expect(page).toContain("<AcceptancePanel");
    expect(panel).toContain("Button");
    expect(panel).toContain("Feedback");
    expect(panel).toContain("StatusLabel");
    expect(panel).not.toContain('"/api/memory"');
    expect(panel).not.toContain("submitMemory");
    expect(panel).not.toContain("child_process");
  });
});
