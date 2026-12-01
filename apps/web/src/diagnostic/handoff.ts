export { IntegrationDiagnosticPage } from "./IntegrationDiagnosticPage";

/**
 * 最终集成者把这一页放进公共导航。本分支不修改 App.tsx。
 * 跨分支的派单、交接单和结论导入也不在这里接线。
 */
export const INTEGRATION_DIAGNOSTIC_HANDOFF = {
  navId: "diagnostic",
  navLabel: "集成诊断",
  api: "/api/integration/diagnose",
  preview: "apps/web/diagnostic.html",
} as const;
