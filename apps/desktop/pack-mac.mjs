import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error("首写候选包需要在 Apple Silicon macOS 上构建。");
  process.exit(1);
}
const require = createRequire(import.meta.url);
const desktop = path.dirname(fileURLToPath(import.meta.url));
function run(command,args,cwd) {
  const result = spawnSync(command,args,{cwd,stdio:"inherit"});
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run("npm",["run","build"],path.resolve(desktop,"../.."));
run("/bin/bash",["managed/build-runtime.sh"],desktop);
await build({entryPoints:[path.join(desktop,"../server/dist/index.js")],outfile:path.join(desktop,"dist/service.mjs"),
  bundle:true,platform:"node",format:"esm",target:"node20",
  banner:{js:'import {createRequire} from "node:module";const require=createRequire(import.meta.url);'}});
run(process.execPath,[require.resolve("electron-builder/cli.js"),"--mac","dmg","--arm64","--publish","never",
  "--config.electronVersion="+require("electron/package.json").version],desktop);
