import { existsSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { McpClient, fetchTransport, type McpTransport, type TransportResponse } from "./mcpClient.js";
import { readLogTail } from "./logFile.js";
import { fetchHealth } from "./runtime.js";
import { SettingsStore } from "./settingsStore.js";

function jsonResponse(body: unknown, sessionId: string | null = "sess"): TransportResponse {
  return {
    status: 200,
    contentType: "application/json",
    sessionId,
    body: JSON.stringify(body),
  };
}

describe("设置文件", () => {
  it("写入失败时不改内存里的设置", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-settings-"));
    const file = path.join(dir, "settings.json");
    await mkdir(file);
    const store = new SettingsStore(file);
    await expect(store.save({ mode: "sample", groupId: "lab" })).rejects.toThrow();
    expect(store.current.mode).toBe("live");
    expect(store.current.groupId).toBe("main");
  });

  it("读入带尾斜杠的 MCP 地址时收成无尾斜杠", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-settings-"));
    const file = path.join(dir, "settings.json");
    await writeFile(file, `${JSON.stringify({ mcpUrl: "http://127.0.0.1:8765/mcp/" })}\n`, "utf8");
    const store = new SettingsStore(file);
    await store.load();
    expect(store.current.mcpUrl).toBe("http://127.0.0.1:8765/mcp");
    const saved = await store.save({ mcpUrl: "http://127.0.0.1:8765/mcp" });
    expect(saved.mcpUrl).toBe("http://127.0.0.1:8765/mcp");
    await expect(store.save({ mcpUrl: "http://10.0.0.8:8765/mcp" })).rejects.toThrow(/回环/);
  });

  it("拒绝把密钥落盘", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-settings-"));
    const file = path.join(dir, "settings.json");
    const store = new SettingsStore(file);
    await expect(store.save({ startCommand: ["env", 'OPENAI_API_KEY="super-secret-value"'] })).rejects.toThrow(/密钥/);
    expect(existsSync(file)).toBe(false);
  });
});

describe("日志文件", () => {
  it("脱敏引号赋值，并拒绝指向 .env 的符号链接", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "graphiti-logs-"));
    const logPath = path.join(dir, "mcp.log");
    await writeFile(logPath, 'note=hello\nOPENAI_API_KEY="super-secret-value"\n', "utf8");
    const text = await readLogTail(logPath);
    expect(text).toContain("note=hello");
    expect(text).toContain('OPENAI_API_KEY="[已隐藏]"');
    expect(text).not.toContain("super-secret-value");

    const envPath = path.join(dir, ".env");
    await writeFile(envPath, "OPENAI_API_KEY=sk-test-secret\n", "utf8");
    const alias = path.join(dir, "alias.log");
    await symlink(envPath, alias);
    await expect(readLogTail(alias)).rejects.toThrow(/\.env/);
  });
});

describe("出站请求", () => {
  it("健康检查不跟随重定向，并先脱敏", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return new Response("ok OPENAI_API_KEY=sk-test-secret", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchImpl);
    try {
      const blocked = await fetchHealth("http://10.0.0.8:8765/health");
      expect(blocked.ok).toBe(false);
      expect(blocked.detail).toMatch(/回环/);
      expect(fetchImpl).not.toHaveBeenCalled();
      const result = await fetchHealth("http://127.0.0.1:8765/health");
      expect(result.detail).toContain("OPENAI_API_KEY=[已隐藏]");
      expect(result.detail).not.toContain("sk-test-secret");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("MCP 传输不跟随重定向", async () => {
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toContain("127.0.0.1");
      expect(init?.redirect).toBe("error");
      return new Response("", { status: 202 });
    });
    const transport = fetchTransport(fetchImpl as typeof fetch);
    await transport.post("http://127.0.0.1:8765/mcp/", { jsonrpc: "2.0" }, null, 1000);
  });
});

describe("MCP 地址", () => {
  it("带尾斜杠的地址在请求前收成无尾斜杠", async () => {
    const urls: string[] = [];
    const transport: McpTransport = {
      async post(url, body, sessionId) {
        urls.push(url);
        const message = body as { id?: number; method?: string; params?: { protocolVersion?: string } };
        if (message.method === "notifications/initialized") {
          return { status: 202, contentType: "application/json", sessionId, body: "" };
        }
        if (message.method === "initialize") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: message.params?.protocolVersion,
              serverInfo: { name: "fake", version: "0.32.1" },
            },
          });
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "get_status" }] } });
      },
    };
    const client = new McpClient(transport, () => "http://127.0.0.1:8765/mcp/");
    await client.listTools();
    expect(urls.length).toBeGreaterThan(0);
    expect(new Set(urls)).toEqual(new Set(["http://127.0.0.1:8765/mcp"]));
  });

  it("收到 307 时不改去 Location", async () => {
    const urls: string[] = [];
    const transport: McpTransport = {
      async post(url) {
        urls.push(url);
        return {
          status: 307,
          contentType: "text/plain",
          sessionId: null,
          body: "",
        };
      },
    };
    const client = new McpClient(transport, () => "http://127.0.0.1:8765/mcp/");
    await expect(client.listTools()).rejects.toThrow(/不会跟随重定向/);
    expect(urls).toEqual(["http://127.0.0.1:8765/mcp"]);
  });

  it("非回环地址在发出请求前被拒绝", async () => {
    const transport: McpTransport = {
      async post() {
        throw new Error("不应该发出请求");
      },
    };
    const client = new McpClient(transport, () => "http://10.0.0.8:8765/mcp");
    await expect(client.listTools()).rejects.toThrow(/回环/);
  });
});

describe("MCP 会话", () => {
  it("重置排在当前调用之后，进行中的请求仍带会话", async () => {
    let inits = 0;
    let seen: string | null = "unset";
    let client!: McpClient;
    const transport: McpTransport = {
      async post(_url, body, sessionId) {
        const message = body as { id?: number; method?: string; params?: { protocolVersion?: string; name?: string } };
        if (message.method === "initialize") {
          inits += 1;
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: message.params?.protocolVersion,
              serverInfo: { name: "fake", version: "0.32.1" },
            },
          });
        }
        if (message.method === "notifications/initialized") {
          client.reset();
          return { status: 202, contentType: "application/json", sessionId, body: "" };
        }
        if (message.method === "tools/call") {
          seen = sessionId;
          return jsonResponse({
            jsonrpc: "2.0",
            id: message.id,
            result: { structuredContent: { status: "ok", message: "up" } },
          });
        }
        return jsonResponse({ jsonrpc: "2.0", id: message.id, error: { message: "unexpected" } });
      },
    };
    client = new McpClient(transport, () => "http://127.0.0.1:8765/mcp/");
    await client.callTool("get_status", {});
    expect(seen).toBe("sess");
    await client.callTool("get_status", {});
    expect(inits).toBe(2);
  });
});
