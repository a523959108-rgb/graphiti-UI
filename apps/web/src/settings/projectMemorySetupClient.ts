export interface ProjectMemorySetupChoice {
  projectId: string;
  groupId: string;
  mode: "" | "sample" | "live";
}

export function projectMemorySetupBody(choice: ProjectMemorySetupChoice): Record<string, string> {
  const body: Record<string, string> = {};
  if (choice.projectId) body.projectId = choice.projectId;
  else {
    const groupId = choice.groupId.trim();
    if (groupId) body.groupId = groupId;
  }
  if (choice.mode === "sample" || choice.mode === "live") body.mode = choice.mode;
  return body;
}

export function projectMemoryConfigRequest(choice: ProjectMemorySetupChoice): { path: string; body: Record<string, string> } {
  return { path: "/api/project-memory/config", body: projectMemorySetupBody(choice) };
}

export function projectMemoryTestRequest(choice: ProjectMemorySetupChoice): { path: string; body: Record<string, string> } {
  return { path: "/api/project-memory/test", body: projectMemorySetupBody(choice) };
}

export function projectMemoryCopyText(configText: string): string {
  return configText;
}

export function projectMemoryChoiceError(choice: ProjectMemorySetupChoice): string | null {
  if (choice.mode !== "sample" && choice.mode !== "live") return "请选择样例或实时。没有默认模式。";
  if (!choice.projectId && !choice.groupId.trim()) return "没有选择项目时必须填写分组，不会回退到 main。";
  return null;
}
