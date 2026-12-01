import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(root, "apps/server/dist/liveAcceptance.js");

if (!existsSync(entry)) {
  console.error("还没有构建产物。先在仓库根目录运行 npm run build。");
  process.exit(1);
}

const { runCli } = await import(entry);
const code = await runCli(process.argv.slice(2));
process.exit(code);
