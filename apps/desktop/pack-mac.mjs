import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

if (process.platform !== "darwin") {
  console.error(
    `Mac DMG 只能在 macOS 上构建，因为封装磁盘映像需要 hdiutil。当前系统是 ${process.platform}。本脚本不会生成 DMG，也不会留下占位文件。请在 Mac 上按 docs/PACKAGING.md 操作。`,
  );
  process.exit(1);
}

const desktop = path.dirname(fileURLToPath(import.meta.url));
const result = spawnSync("npx", ["electron-builder", "--mac", "dmg"], {
  cwd: desktop,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
