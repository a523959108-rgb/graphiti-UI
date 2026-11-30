import type { Hono } from "hono";
import { presentMemoryReview, stripSensitive } from "@graphiti-ui/domain";
import type { LogBuffer } from "./logBuffer.js";
import type { MemoryReviewStore } from "./memoryReviewStore.js";

export interface MemoryReviewRouteDeps {
  logs: LogBuffer;
  memoryReviews: MemoryReviewStore;
}

export function mountMemoryReviewRoutes(app: Hono, deps: MemoryReviewRouteDeps): void {
  app.get("/api/memory-reviews", (c) => {
    return c.json(stripSensitive({ reviews: deps.memoryReviews.book.list().map((item) => presentMemoryReview(item)) }));
  });

  app.put("/api/memory-reviews", async (c) => {
    const body = await readObject(c);
    const saved = await deps.memoryReviews.mark({
      groupId: body.groupId,
      factUuids: body.factUuids,
    });
    deps.logs.push("待核对", true, `已核对 ${saved.factUuids.length} 条，分组 ${saved.groupId}`);
    return c.json(presentList(deps, saved));
  });

  app.delete("/api/memory-reviews", async (c) => {
    const body = await readObject(c);
    const removed = await deps.memoryReviews.unmark({
      groupId: body.groupId,
      factUuids: body.factUuids,
    });
    if (!removed) return c.json({ error: "没有这条已核对记录" }, 404);
    deps.logs.push("待核对", true, "已取消核对");
    return c.json(presentList(deps));
  });
}

function presentList(deps: MemoryReviewRouteDeps, review?: unknown): unknown {
  return stripSensitive({
    ...(review ? { review } : {}),
    reviews: deps.memoryReviews.book.list(),
  });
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
