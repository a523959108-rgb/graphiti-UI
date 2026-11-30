import { ToolDeniedError } from "./errors.js";

/** 本控制台允许经 MCP 调用的工具。清空、删除都不在里面。 */
export const ALLOWED_TOOLS = [
  "get_status",
  "search_nodes",
  "search_memory_facts",
  "get_episodes",
  "get_episode_entities",
  "get_entity_edge",
  "add_memory",
] as const;

export type AllowedTool = (typeof ALLOWED_TOOLS)[number];

const ALLOWED = new Set<string>(ALLOWED_TOOLS);

export function assertAllowedTool(name: string): AllowedTool {
  if (!ALLOWED.has(name)) throw new ToolDeniedError(name);
  return name as AllowedTool;
}
