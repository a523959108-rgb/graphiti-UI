import type { AgentMemoryPreview } from "@graphiti-ui/domain";

export function agentMemoryPreviewRequest(projectId: string, botId: string): {
  path: string;
  body: { projectId: string; botId: string };
} {
  return {
    path: "/api/project-memory/visibility",
    body: { projectId: projectId.trim(), botId: botId.trim() },
  };
}

export type { AgentMemoryPreview };
