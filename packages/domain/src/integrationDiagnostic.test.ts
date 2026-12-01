import { describe, expect, it } from "vitest";
import {
  accessFromLevel,
  classifyProbeFailure,
  diagnoseIntegration,
  DIAGNOSTIC_NEXT,
  formatDiagnosticTime,
  redactDiagnosticText,
} from "./integrationDiagnostic.js";
import {
  INTEGRATION_SAMPLE_CHECKED_AT,
  INTEGRATION_SAMPLE_HOME,
  INTEGRATION_SAMPLE_SECRET,
  INTEGRATION_SAMPLE_SCENARIOS,
  integrationSampleSnapshot,
  unwiredIntegrationSnapshot,
} from "./integrationSample.js";

const SECRET_MARKS = [INTEGRATION_SAMPLE_SECRET, "cdy_mcp_", "/Users/", "/home/"];

function assertRedacted(value: unknown) {
  const text = JSON.stringify(value);
  for (const mark of SECRET_MARKS) expect(text).not.toContain(mark);
}

describe("集成诊断分类", () => {
  it("把拒绝连接、401、403 分成三种失败", () => {
    expect(classifyProbeFailure({ message: "connect ECONNREFUSED 127.0.0.1:9" })).toBe("offline");
    expect(classifyProbeFailure({ message: "unauthorized", httpStatus: 401 })).toBe("credential");
    expect(classifyProbeFailure({ message: "forbidden", httpStatus: 403 })).toBe("permission");
    expect(classifyProbeFailure({ message: "anything", code: "credential" })).toBe("credential");
  });

  it("按 Codync 级别区分读取和派单", () => {
    expect(accessFromLevel("read")).toEqual({ canRead: true, canDispatch: false });
    expect(accessFromLevel("ask")).toEqual({ canRead: true, canDispatch: true });
    expect(accessFromLevel("allow")).toEqual({ canRead: true, canDispatch: true });
    expect(accessFromLevel("deny")).toEqual({ canRead: false, canDispatch: false });
  });

  it("抹掉令牌和家目录", () => {
    expect(redactDiagnosticText(`CODYNC_MCP_TOKEN=${INTEGRATION_SAMPLE_SECRET}`)).toBe("CODYNC_MCP_TOKEN=[已隐藏]");
    expect(redactDiagnosticText(INTEGRATION_SAMPLE_HOME)).toBe("~/Developer/sample-console");
    expect(redactDiagnosticText("Bearer cdy_mcp_anotherSecretValue")).toBe("Bearer [已隐藏]");
  });
});

describe("样例诊断", () => {
  it("全部就绪时两边都可握手，目标 Bot 可读取也可派单", () => {
    const report = diagnoseIntegration(integrationSampleSnapshot("ready"));
    expect(report.outcome).toBe("ready");
    expect(report.tone).toBe("ok");
    expect(report.accepted).toBe(true);
    expect(report.graphiti.handshake.kind).toBe("ready");
    expect(report.graphiti.query.label).toBe("查询成功");
    expect(report.graphiti.query.detail).toContain("2 条");
    expect(report.codync.command.label).toBe("命令可用");
    expect(report.codync.handshake.label).toBe("已握手");
    expect(report.codync.bots.map((bot) => bot.botId)).toEqual(["sample-dispatch", "sample-review"]);
    expect(report.codync.workingDirectory.detail).toBe("~/Developer/sample-console");
    expect(report.codync.read.label).toBe("可以读取");
    expect(report.codync.dispatch.label).toBe("可以派单");
    expect(report.codync.tasks.kind).toBe("ready");
    expect(report.toolsCalled).not.toContain("thread_launch");
    expect(report.toolsCalled).not.toContain("add_memory");
    expect(report.checkedAtLabel).toBe(formatDiagnosticTime(INTEGRATION_SAMPLE_CHECKED_AT));
    expect(report.checkedAtLabel).toContain("10:00");
    expect(report.summary).toContain("结论：全部就绪");
    expect(report.summary).toContain("~/Developer/sample-console");
    assertRedacted(report);
  });

  it("Codync 离线时 Graphiti 仍单独显示成功，并且不会把任务说成空列表", () => {
    const report = diagnoseIntegration(integrationSampleSnapshot("codync-offline"));
    expect(report.outcome).toBe("codync-offline");
    expect(report.graphiti.handshake.kind).toBe("ready");
    expect(report.graphiti.query.kind).toBe("ready");
    expect(report.codync.command.kind).toBe("ready");
    expect(report.codync.handshake.kind).toBe("offline");
    expect(report.codync.handshake.label).toBe("服务断开");
    expect(report.codync.tasks.kind).toBe("skipped");
    expect(report.codync.tasks.label).not.toBe("空任务列表");
    expect(report.codync.read.kind).toBe("skipped");
    expect(report.nextStep).toBe(DIAGNOSTIC_NEXT.codyncOffline);
    assertRedacted(report);
  });

  it("连得上但没有目标 Bot 时标成权限不足，而不是空任务列表", () => {
    const report = diagnoseIntegration(integrationSampleSnapshot("bot-permission"));
    expect(report.outcome).toBe("bot-permission");
    expect(report.codync.handshake.kind).toBe("ready");
    expect(report.codync.bots.map((bot) => bot.botId)).toEqual(["sample-review"]);
    expect(report.codync.bots.some((bot) => bot.target)).toBe(false);
    expect(report.codync.workingDirectory.kind).toBe("permission");
    expect(report.codync.read.kind).toBe("permission");
    expect(report.codync.dispatch.kind).toBe("permission");
    expect(report.codync.tasks.kind).toBe("permission");
    expect(report.codync.tasks.label).toBe("权限不足");
    expect(report.codync.tasks.detail).not.toContain("0 条");
    expect(report.nextStep).toBe(DIAGNOSTIC_NEXT.botPermission);
    expect(report.summary).toContain("权限不足");
    assertRedacted(report);
  });

  it("空任务列表是一次成功的 thread_list，结论仍可以是全部就绪", () => {
    const report = diagnoseIntegration(integrationSampleSnapshot("tasks-empty"));
    expect(report.outcome).toBe("ready");
    expect(report.codync.tasks.kind).toBe("empty");
    expect(report.codync.tasks.label).toBe("空任务列表");
    expect(report.codync.tasks.detail).toContain("0 条");
    expect(report.codync.read.kind).toBe("ready");
    expect(report.codync.dispatch.kind).toBe("ready");
    expect(report.nextStep).toContain(DIAGNOSTIC_NEXT.tasksEmpty);
    expect(report.summary).toContain("空任务列表");
    assertRedacted(report);
  });

  it("凭证失效会抹掉令牌，并且不会继续列出线程", () => {
    const report = diagnoseIntegration(integrationSampleSnapshot("credential"));
    expect(report.outcome).toBe("credential");
    expect(report.codync.command.kind).toBe("ready");
    expect(report.codync.handshake.kind).toBe("credential");
    expect(report.codync.handshake.label).toBe("凭证失效");
    expect(report.codync.handshake.detail).toContain("[已隐藏]");
    expect(report.codync.tasks.kind).toBe("skipped");
    expect(report.codync.bots).toEqual([]);
    expect(report.nextStep).toBe(DIAGNOSTIC_NEXT.credential);
    expect(report.summary).not.toContain(INTEGRATION_SAMPLE_SECRET);
    assertRedacted(report);
  });

  it("级别为 read 时可以读取线程，但不能派单", () => {
    const report = diagnoseIntegration(integrationSampleSnapshot("read-only"));
    expect(report.outcome).toBe("read-only");
    expect(report.tone).toBe("warn");
    expect(report.codync.read.label).toBe("可以读取");
    expect(report.codync.dispatch.kind).toBe("permission");
    expect(report.codync.dispatch.label).toBe("不可派单");
    expect(report.codync.tasks.kind).toBe("ready");
    expect(report.nextStep).toBe(DIAGNOSTIC_NEXT.readOnly);
    assertRedacted(report);
  });

  it("命令不存在时提示安装路径，任务列表保持未检查", () => {
    const snapshot = integrationSampleSnapshot("codync-offline");
    snapshot.codync.command = {
      command: "codync-host",
      args: ["mcp", "network"],
      available: false,
      resolvedPath: null,
      detail: "command not found",
    };
    snapshot.codync.handshake = {
      attempted: false,
      ok: false,
      protocolVersion: null,
      serverName: null,
      serverVersion: null,
    };
    const report = diagnoseIntegration(snapshot);
    expect(report.outcome).toBe("codync-offline");
    expect(report.codync.command.label).toBe("命令不可用");
    expect(report.codync.handshake.kind).toBe("skipped");
    expect(report.codync.tasks.kind).toBe("skipped");
    expect(report.nextStep).toBe(DIAGNOSTIC_NEXT.commandMissing);
  });

  it("调用了派单工具就中止，不把其余条目当成通过", () => {
    const snapshot = integrationSampleSnapshot("ready");
    snapshot.toolsCalled = [...snapshot.toolsCalled, "thread_launch"];
    const report = diagnoseIntegration(snapshot);
    expect(report.accepted).toBe(false);
    expect(report.outcome).toBe("probe-violation");
    expect(report.forbiddenTools).toEqual(["thread_launch"]);
    expect(report.summary).toContain("thread_launch");
    expect(report.summary).not.toContain("结论：全部就绪");
    assertRedacted(report);
  });

  it("尚未接线时不伪装成 Codync 离线", () => {
    const report = diagnoseIntegration(unwiredIntegrationSnapshot(INTEGRATION_SAMPLE_CHECKED_AT, "sample-dispatch", "main"));
    expect(report.outcome).toBe("unwired");
    expect(report.graphiti.handshake.title).toBe("MCP 握手");
    expect(report.codync.command.title).toBe("stdio 命令");
    expect(report.codync.command.label).toBe("未检查");
    expect(report.codync.handshake.title).toBe("MCP 握手");
    expect(report.codync.workingDirectory.title).toBe("工作目录");
    expect(report.codync.read.title).toBe("读取能力");
    expect(report.codync.dispatch.title).toBe("派单能力");
    expect(report.codync.tasks.title).toBe("任务列表");
    expect(report.codync.tasks.label).toBe("未检查");
    expect(report.nextStep).toBe(DIAGNOSTIC_NEXT.unwired);
    expect(report.toolsCalled).toEqual([]);
  });

  it("样例场景名称与页面按钮一致", () => {
    expect(INTEGRATION_SAMPLE_SCENARIOS.map((item) => item.id)).toEqual([
      "ready",
      "codync-offline",
      "bot-permission",
      "tasks-empty",
      "credential",
      "read-only",
    ]);
  });
});
