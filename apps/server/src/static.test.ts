import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { SampleMemory } from "@graphiti-ui/domain";
import { createApp } from "./app.js";
import { resolveStaticFile } from "./static.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";

function appWithStatic(root: string) {
  const settings = new SettingsStore(null);
  return createApp({
    settings,
    logs: new LogBuffer(),
    mcp: new McpClient(
      {
        async post() {
          throw new Error("不应联网");
        },
      },
      () => settings.current.mcpUrl,
    ),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: false, detail: "未请求" }),
    processes: new ProcessControl(),
    sample: new SampleMemory(),
    now: () => new Date(),
    readLogFile: async () => "",
    staticRoot: root,
  });
}

describe("静态界面", () => {
  it("提供本目录里的页面，并拒绝目录穿越", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "graphiti-ui-"));
    writeFileSync(path.join(root, "index.html"), "<title>Graphiti 共享记忆</title>");
    expect(resolveStaticFile(root, "/../../etc/passwd").kind).toBe("forbidden");
    const app = appWithStatic(root);
    const page = await app.request("/");
    expect(await page.text()).toContain("Graphiti 共享记忆");
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
  });
});

describe("pack:mac", () => {
  it("在非 macOS 上失败且不声称生成了 DMG", () => {
    if (process.platform === "darwin") return;
    const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../../../apps/desktop/pack-mac.mjs")], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("macOS");
    expect(`${result.stdout}${result.stderr}`).not.toContain("已生成");
  });
});
