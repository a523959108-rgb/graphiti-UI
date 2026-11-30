import { describe, expect, it } from "vitest";
import { LoopbackError } from "./errors.js";
import { assertBindHost, assertLoopbackUrl, normalizeMcpUrl } from "./loopback.js";

describe("assertLoopbackUrl", () => {
  it("接受字面回环地址", () => {
    expect(assertLoopbackUrl("http://127.0.0.1:8765/mcp/").pathname).toBe("/mcp/");
    expect(assertLoopbackUrl("http://localhost:8765/mcp/").hostname).toBe("localhost");
    expect(assertLoopbackUrl("http://[::1]:8765/mcp/").pathname).toBe("/mcp/");
  });

  it("拒绝局域网、用户信息和非 http", () => {
    expect(() => assertLoopbackUrl("http://10.0.0.8:8765/mcp/")).toThrow(LoopbackError);
    expect(() => assertLoopbackUrl("http://0.0.0.0:8765/mcp/")).toThrow(LoopbackError);
    expect(() => assertLoopbackUrl("http://127.0.0.1.nip.io:8765/mcp/")).toThrow(LoopbackError);
    expect(() => assertLoopbackUrl("http://[::ffff:127.0.0.1]:8765/mcp/")).toThrow(LoopbackError);
    expect(() => assertLoopbackUrl("http://user:pass@127.0.0.1:8765/mcp/")).toThrow(/用户名/);
    expect(() => assertLoopbackUrl("file:///tmp/graph")).toThrow(LoopbackError);
    expect(() => assertLoopbackUrl("not a url")).toThrow(LoopbackError);
  });
});

describe("normalizeMcpUrl", () => {
  it("把 /mcp 与 /mcp/ 收成同一种无尾斜杠地址", () => {
    const plain = normalizeMcpUrl("http://127.0.0.1:8765/mcp");
    const slashed = normalizeMcpUrl("http://127.0.0.1:8765/mcp/");
    expect(plain).toBe("http://127.0.0.1:8765/mcp");
    expect(slashed).toBe(plain);
    expect(normalizeMcpUrl("http://localhost:8765/mcp/")).toBe("http://localhost:8765/mcp");
    expect(normalizeMcpUrl("http://[::1]:8765/mcp/")).toBe("http://[::1]:8765/mcp");
  });

  it("非回环地址仍然拒绝", () => {
    expect(() => normalizeMcpUrl("http://10.0.0.8:8765/mcp")).toThrow(LoopbackError);
    expect(() => normalizeMcpUrl("http://10.0.0.8:8765/mcp/")).toThrow(LoopbackError);
    expect(() => normalizeMcpUrl("http://0.0.0.0:8765/mcp")).toThrow(LoopbackError);
    expect(() => normalizeMcpUrl("http://example.com:8765/mcp/")).toThrow(LoopbackError);
  });
});

describe("assertBindHost", () => {
  it("只允许 127.0.0.1 与 ::1", () => {
    expect(() => assertBindHost("127.0.0.1")).not.toThrow();
    expect(() => assertBindHost("::1")).not.toThrow();
    expect(() => assertBindHost("0.0.0.0")).toThrow(/回环/);
    expect(() => assertBindHost("localhost")).toThrow(/回环/);
    expect(() => assertBindHost("::ffff:127.0.0.1")).toThrow(/回环/);
    expect(() => assertBindHost("10.0.0.8")).toThrow(/回环/);
  });
});
