import { execFile } from "node:child_process";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { agentClients, canInstallAgent, type AgentClient, SettingsError } from "@graphiti-ui/domain";
import { agentServerName, type AgentGrant } from "./agentAccess.js";

const exec = promisify(execFile);
export function clientConfig(grant: AgentGrant, ticket: string) {
  const electron = Boolean(process.versions.electron);
  const bridge = fileURLToPath(new URL(electron ? "./agent-bridge.cjs" : "../agent-bridge.cjs", import.meta.url));
  const name = agentServerName(grant);
  const config = { command: process.execPath, args: [bridge, ticket], ...(electron ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}) };
  const toml = ["[mcp_servers." + name + "]", "command = " + JSON.stringify(config.command),
    "args = " + JSON.stringify(config.args), ...(electron ? ["env = { ELECTRON_RUN_AS_NODE = \"1\" }"] : [])].join("\n");
  const json = grant.client === "opencode"
    ? { mcp: { servers: { [name]: { type: "local", command: [config.command, ...config.args], environment: config.env } } } }
    : { mcpServers: { [name]: grant.client === "copilot" ? { type: "local", ...config, tools: ["*"] } : config } };
  const text = grant.client === "codex" ? toml : JSON.stringify(json, null, 2);
  return { name, config, text };
}

const commands: Partial<Record<AgentClient, string[]>> = {
  codex: ["codex"], "claude-code": ["claude"], gemini: ["gemini"], copilot: ["copilot"],
  cursor: ["cursor-agent", "agent"], opencode: ["opencode"],
};
async function findClient(client: AgentClient) {
  const dirs = [path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin",
    ...(process.env.PATH ?? "").split(path.delimiter).filter(dir => path.isAbsolute(dir))];
  const paths = (commands[client] ?? []).flatMap(name => dirs.map(dir => path.join(dir, name)));
  if (client === "codex") paths.push("/Applications/Codex.app/Contents/Resources/codex");
  const app = client === "claude-desktop" ? "Claude.app" : client === "cursor" ? "Cursor.app" : null;
  if (app && process.platform === "darwin") paths.push(path.join(os.homedir(), "Applications", app), path.join("/Applications", app));
  for (const file of paths) {
    try { await access(file, constants.X_OK); return file; } catch { /* Try the next installed location. */ }
  }
}

export async function clientCatalog() {
  return Promise.all((Object.keys(agentClients) as AgentClient[]).map(async id => ({
    id, label: agentClients[id], installed: id === "custom" ? null : Boolean(await findClient(id)), autoInstall: canInstallAgent(id),
  })));
}

export function terminalCommand(port: string) {
  const packaged = Boolean(process.versions.electron);
  const script = fileURLToPath(new URL(packaged ? "./graphiti-agents" : "../agents-cli.cjs", import.meta.url));
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  return (packaged ? "" : quote(process.execPath) + " ") + quote(script) + " --port " + port;
}

export async function installClient(grant: AgentGrant, ticket: string) {
  const { name, config } = clientConfig(grant, ticket);
  const client = grant.client;
  if (!canInstallAgent(client)) throw new SettingsError("请在客户端的 MCP 设置中添加生成的配置");
  if (client !== "claude-desktop" && client !== "cursor") {
    const bin = await findClient(client);
    if (!bin) throw new SettingsError("未检测到此客户端，可手动添加 MCP 配置");
    const options = { timeout: 20000, cwd: os.homedir(), env: { ...process.env,
      PATH: [path.dirname(bin), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH || "/usr/bin:/bin"].join(path.delimiter) } };
    const env = config.env ? ["--env", "ELECTRON_RUN_AS_NODE=1"] : [];
    const args = client === "claude-code" ? ["mcp", "add-json", "--scope", "user", name, JSON.stringify(config)]
      : client === "gemini" ? ["mcp", "add", "--scope", "user", ...env, name, config.command, ...config.args]
      : ["mcp", "add", name, ...env, "--", config.command, ...config.args];
    try { await exec(bin, args, options); }
    catch { throw new SettingsError("客户端未能添加配置。请检查是否已有同名配置，或使用「复制配置」。"); }
    return;
  }
  if (client === "claude-desktop" && process.platform !== "darwin") throw new SettingsError("请在 Mac 上安装 Claude 桌面版配置");
  const file = client === "cursor" ? path.join(os.homedir(), ".cursor/mcp.json")
    : path.join(os.homedir(), "Library/Application Support/Claude/claude_desktop_config.json");
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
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
