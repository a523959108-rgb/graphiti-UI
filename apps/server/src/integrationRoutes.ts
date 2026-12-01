import {
  diagnoseIntegration,
  integrationSampleSnapshot,
  isIntegrationSampleId,
  normalizeGroupId,
  redactDiagnosticText,
  SettingsError,
  stripSensitive,
  unwiredIntegrationSnapshot,
  INTEGRATION_SAMPLE_SCENARIOS,
  INTEGRATION_SAMPLE_TARGET,
  type IntegrationProbe,
  type IntegrationSampleId,
} from "@graphiti-ui/domain";
import type { Hono } from "hono";
import type { LogBuffer } from "./logBuffer.js";

export interface IntegrationRouteDeps {
  logs: LogBuffer;
  probe: IntegrationProbe | null;
  now: () => Date;
}

function textField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

async function readObject(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}

function targetBotIdOf(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return INTEGRATION_SAMPLE_TARGET;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(trimmed)) {
    throw new SettingsError("目标 Bot 标识只允许字母、数字、点、下划线和短横线");
  }
  return trimmed;
}

export function mountIntegrationRoutes(app: Hono, deps: IntegrationRouteDeps): void {
  app.get("/api/integration/scenarios", (c) =>
    c.json({
      scenarios: INTEGRATION_SAMPLE_SCENARIOS,
      live: "source=live 使用已注入的 IntegrationProbe。未注入时返回尚未接线，不会连接本机服务。",
    }),
  );

  app.post("/api/integration/diagnose", async (c) => {
    const body = await readObject(c);
    const sourceText = textField(body, "source");
    const source = sourceText === "live" ? "live" : sourceText === "" || sourceText === "sample" ? "sample" : null;
    if (!source) throw new SettingsError("source 只能是 sample 或 live");
    const targetBotId = targetBotIdOf(textField(body, "targetBotId"));
    const groupId = normalizeGroupId(textField(body, "groupId") || "main");
    const now = deps.now().toISOString();

    if (source === "sample") {
      const requested = textField(body, "scenario") || "ready";
      if (!isIntegrationSampleId(requested)) throw new SettingsError("未知的样例场景");
      const scenario: IntegrationSampleId = requested;
      const report = diagnoseIntegration(integrationSampleSnapshot(scenario, { targetBotId, groupId }));
      deps.logs.push("集成诊断", true, `样例 ${report.outcomeLabel}`);
      return c.json(stripSensitive(report));
    }

    if (!deps.probe) {
      const report = diagnoseIntegration(unwiredIntegrationSnapshot(now, targetBotId, groupId));
      deps.logs.push("集成诊断", true, report.outcomeLabel);
      return c.json(stripSensitive(report));
    }

    let snapshot;
    try {
      snapshot = await deps.probe.collect({ targetBotId, groupId, now });
    } catch (error) {
      const message = redactDiagnosticText(error instanceof Error ? error.message : "探测失败");
      deps.logs.push("集成诊断", false, message);
      return c.json({ error: message }, 502);
    }
    const report = diagnoseIntegration({ ...snapshot, source: "live", targetBotId, groupId });
    deps.logs.push("集成诊断", report.outcome !== "probe-violation", report.outcomeLabel);
    return c.json(stripSensitive(report));
  });
}
