export { IntegrationDiagnosticPage } from "./IntegrationDiagnosticPage";

/** 公共导航和超时后的回执入口都用这一组标识。 */
export const INTEGRATION_DIAGNOSTIC_HANDOFF = {
  navId: "diagnostic",
  navLabel: "集成诊断",
  api: "/api/integration/diagnose",
  receiptCheck: "/api/receipts/:submissionId/check",
  hash: "#diagnostic",
  preview: "apps/web/diagnostic.html",
} as const;
