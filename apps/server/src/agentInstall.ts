import { execFile } from "node:child_process";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { SettingsError } from "@graphiti-ui/domain";
import type { AgentGrant } from "./agentAccess.js";

const exec = promisify(execFile);
export function clientConfig(grant: AgentGrant, ticket: string) {
  const electron = Boolean(process.versions.electron);
  const bridge = fileURLToPath(new URL(electron ? "./agent-bridge.cjs" : "../agent-bridge.cjs", import.meta.url));
  const name = "graphiti_" + grant.id.replaceAll("-", "").slice(0, 16);
  const config = { command: process.execPath, args: [bridge, ticket], ...(electron ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}) };
  const toml = ["[mcp_servers." + name + "]", "command = " + JSON.stringify(config.command),
    "args = " + JSON.stringify(config.args), ...(electron ? ["env = { ELECTRON_RUN_AS_NODE = \"1\" }"] : [])].join("\n");
  const text = grant.client === "codex" ? toml : JSON.stringify({ mcpServers: { [name]: config } }, null, 2);
  return { name, config, text };
}

async function cli(name: string) {
  const paths = [path.join(os.homedir(), ".local/bin", name), "/opt/homebrew/bin/" + name, "/usr/local/bin/" + name,
    ...(name === "codex" ? ["/Applications/Codex.app/Contents/Resources/codex"] : [])];
  for (const file of paths) {
    try { await access(file, constants.X_OK); return file; } catch { /* Try the next installed location. */ }
  }
  throw new SettingsError("未找到客户端命令，可复制配置到客户端的 MCP 设置");
}

export async function installClient(grant: AgentGrant, ticket: string) {
  const { name, config } = clientConfig(grant, ticket);
  if (grant.client !== "claude-desktop") {
    const isCodex = grant.client === "codex";
    const bin = await cli(isCodex ? "codex" : "claude");
    const options = { timeout: 20000, cwd: os.homedir(), env: { ...process.env,
      PATH: [path.dirname(bin), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH || "/usr/bin:/bin"].join(path.delimiter) } };
    const args = isCodex ? ["mcp", "add", name, ...(config.env ? ["--env", "ELECTRON_RUN_AS_NODE=1"] : []), "--", config.command, ...config.args]
      : ["mcp", "add-json", "--scope", "user", name, JSON.stringify(config)];
    try { await exec(bin, args, options); }
    catch { throw new SettingsError("客户端未能添加配置。请检查是否已有同名配置，或使用「复制配置」。"); }
    return;
  }
  if (process.platform !== "darwin") throw new SettingsError("请在 Mac 上安装 Claude 桌面版配置");
  const dir = path.join(os.homedir(), "Library/Application Support/Claude");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "claude_desktop_config.json");
  const release = await lockfile.lock(file, { realpath: false, retries: 3 });
  const tmp = file + "." + grant.id + ".tmp";
  const read = () => readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return "{}"; throw e; });
  try {
    const original = await read();
    const root = JSON.parse(original);
    if (!root || typeof root !== "object" || Array.isArray(root) ||
        (root.mcpServers != null && (typeof root.mcpServers !== "object" || Array.isArray(root.mcpServers)))) throw Error("格式不正确");
    root.mcpServers ??= {};
    root.mcpServers[name] = config;
    await writeFile(tmp, JSON.stringify(root, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    if (await read() !== original) throw Error("配置已被修改");
    await rename(tmp, file);
  } catch { throw new SettingsError("已有配置格式异常或正在修改，请检查后重试。"); }
  finally { await rm(tmp, { force: true }); await release(); }
}
