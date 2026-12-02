import { mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

  it("拒绝通过符号链接读到根目录外面", () => {
    const root = mkdtempSync(path.join(tmpdir(), "graphiti-ui-"));
    const outside = mkdtempSync(path.join(tmpdir(), "graphiti-ui-outside-"));
    writeFileSync(path.join(outside, "secret.txt"), "OPENAI_API_KEY=sk-test-secret");
    symlinkSync(path.join(outside, "secret.txt"), path.join(root, "secret.txt"));
    expect(resolveStaticFile(root, "/secret.txt").kind).toBe("forbidden");
  });
});

describe("界面约束", () => {
  it("页面源码没有 Cypher 输入，也没有清空全图的调用", () => {
    const root = path.resolve(import.meta.dirname, "../../web/src");
    const source = readTree(root);
    expect(source).toContain("没有只读 Cypher");
    expect(source).not.toMatch(/<(input|textarea)[^>]*cypher/i);
    expect(source).not.toMatch(/["'`](?:read_|write_|query_)?cypher["'`]/i);
    expect(source).not.toMatch(/["'`]clear_graph["'`]/);
    expect(source).not.toMatch(/<button[^>]*>[^<]*清空/);
    const desktop = readFileSync(path.resolve(import.meta.dirname, "../../desktop/main.cjs"), "utf8");
    const manager = readFileSync(path.resolve(import.meta.dirname, "../../desktop/managed/service.cjs"), "utf8");
    expect(manager).toContain("'http://127.0.0.1:' + ports[name]");
    expect(manager).toContain("OLLAMA_HOST:'127.0.0.1:'");
    expect(manager).toContain("transport:'http',host:'127.0.0.1'");
    expect(desktop + manager).not.toContain("0.0.0.0");
  });
});

function readTree(dir: string): string {
  return readdirSync(dir)
    .flatMap((name) => {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) return [readTree(file)];
      return [readFileSync(file, "utf8")];
    })
    .join("\n");
}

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
