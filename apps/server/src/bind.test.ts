import type { Server } from "node:http";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { listenLoopback } from "./bind.js";
import { LogBuffer } from "./logBuffer.js";
import { McpClient } from "./mcpClient.js";
import { ProcessControl } from "./processControl.js";
import { SettingsStore } from "./settingsStore.js";
import { SampleMemory } from "@graphiti-ui/domain";

function idleApp() {
  const settings = new SettingsStore(null);
  return createApp({
    settings,
    logs: new LogBuffer(),
    mcp: new McpClient(
      { async post() { throw new Error("不应联网"); } },
      () => settings.current.mcpUrl,
    ),
    probe: async () => ({ listening: false, pid: null, command: null }),
    fetchHealth: async () => ({ ok: false, detail: "未请求" }),
    processes: new ProcessControl(),
    sample: new SampleMemory(),
    now: () => new Date(),
    readLogFile: async () => "",
  });
}

describe("listenLoopback", () => {
  it("拒绝 0.0.0.0，并且不会开始监听", async () => {
    await expect(listenLoopback(idleApp(), "0.0.0.0", 0)).rejects.toThrow(/回环/);
  });

  it("只监听 127.0.0.1", async () => {
    const server: Server = await listenLoopback(idleApp(), "127.0.0.1", 0);
    const address = server.address();
    expect(address && typeof address === "object" ? address.address : "").toBe("127.0.0.1");
    server.close();
    await once(server, "close");
  });
});
