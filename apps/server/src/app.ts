import { Hono } from "hono";

/** 阶段 1 只暴露本控制台自己的健康检查。Graphiti 探测在阶段 2。 */
export function createApp(): Hono {
  const app = new Hono();

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "graphiti-ui",
      bind: "loopback-only",
    }),
  );

  return app;
}
