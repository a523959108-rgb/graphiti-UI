import type { Server } from "node:http";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { listenLoopback } from "./bind.js";

describe("本控制台 API", () => {
  it("健康检查不涉及 Graphiti", async () => {
    const response = await createApp().request("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      service: "graphiti-ui",
      bind: "loopback-only",
    });
  });
});

describe("listenLoopback", () => {
  it("拒绝 0.0.0.0，并且不会开始监听", async () => {
    await expect(listenLoopback(createApp(), "0.0.0.0", 0)).rejects.toThrow(/回环/);
  });

  it("只监听 127.0.0.1", async () => {
    const server: Server = await listenLoopback(createApp(), "127.0.0.1", 0);
    const address = server.address();
    expect(address && typeof address === "object" ? address.address : "").toBe("127.0.0.1");
    server.close();
    await once(server, "close");
  });
});
