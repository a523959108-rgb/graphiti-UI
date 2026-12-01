import type { RetrievalSuiteDownload } from "@graphiti-ui/domain";

/** 下载名只保留分组里安全的字符，避免被当成路径。 */
export function retrievalSuiteFilename(groupId: string): string {
  const safe = groupId.replace(/[^A-Za-z0-9._-]+/g, "") || "group";
  return `retrieval-suite-${safe}.json`;
}

export function retrievalSuiteDocument(download: RetrievalSuiteDownload): string {
  return `${JSON.stringify(download, null, 2)}\n`;
}

export function saveRetrievalSuiteDownload(download: RetrievalSuiteDownload): void {
  const json = retrievalSuiteDocument(download);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = retrievalSuiteFilename(download.scope.groupId);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
