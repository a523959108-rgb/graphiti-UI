import type { Hono } from "hono";
import { collectProjectDecisions, normalizeGroupId, stripSensitive } from "@graphiti-ui/domain";
import type { DispatchStore } from "./dispatchStore.js";
import type { HandoffStore } from "./handoffStore.js";
import type { ReceiptStore } from "./receiptStore.js";

/**
 * 决策日志只读本地派单交接、交接单和回执。
 * 不调用 Codync，也不调用 Graphiti。
 */
export function mountDecisionLogRoutes(
  app: Hono,
  deps: {
    dispatch?: DispatchStore | null;
    handoffs: HandoffStore;
    receipts: ReceiptStore;
  },
): void {
  app.get("/api/decision-log", (c) => {
    const projectId = c.req.query("projectId") ?? "";
    const groupId = c.req.query("groupId") ?? "";
    const decisions = collectProjectDecisions({
      projectId,
      groupId,
      dispatchHandoffs: deps.dispatch?.book.listHandoffs() ?? [],
      sheets: deps.handoffs.book.list(),
      receipts: deps.receipts.book.list(),
    });
    return c.json(
      stripSensitive({
        projectId: projectId.trim(),
        groupId: normalizeGroupId(groupId),
        decisions,
      }),
    );
  });
}
