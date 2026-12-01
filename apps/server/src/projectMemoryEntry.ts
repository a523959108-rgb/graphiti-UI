import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_MEMORY_ENTRY_FILE } from "@graphiti-ui/domain";

export interface ProjectMemoryEntry {
  entryPoint: string;
  entryReady: boolean;
}

/** 只解析本包 dist 里的连接器文件，不读取请求里的路径。 */
export function resolveProjectMemoryEntry(moduleUrl = import.meta.url): ProjectMemoryEntry {
  const here = path.dirname(fileURLToPath(moduleUrl));
  const distDir = path.basename(here) === "src" ? path.resolve(here, "../dist") : here;
  const entryPoint = path.join(distDir, PROJECT_MEMORY_ENTRY_FILE);
  return { entryPoint, entryReady: existsSync(entryPoint) };
}
