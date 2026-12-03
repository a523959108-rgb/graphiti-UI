// Run the selected agent as a transparent ACP stdio peer. Only session setup changes.
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const path = require("node:path");

async function main() {
  const [ticket, name, command, ...args] = process.argv.slice(2);
  if (!ticket || !name || !command) throw Error("缺少此 Agent 的启动配置");
  const env = { ...process.env };
  if (process.versions.electron) delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(command, args, { env, stdio: ["pipe", "inherit", "inherit"] });
  child.on("error", () => { console.error("无法启动所选 Agent，请先安装它的 ACP 程序。"); process.exit(1); });
  child.on("exit", code => process.exit(code ?? 1));
  child.stdin.on("error", () => child.kill());
  const stop = () => child.kill();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const entry = { name, command: process.execPath, args: [path.join(__dirname, "agent-bridge.cjs"), ticket],
    env: process.versions.electron ? [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }] : [] };
  const setup = new Set(["session/new", "session/load", "session/resume", "session/fork"]);
  for await (let line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (setup.has(msg.method) && msg.params && typeof msg.params === "object") {
      const servers = msg.params.mcpServers ?? [];
      if (!Array.isArray(servers) || servers.some(server => server?.name === name)) {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "MCP 列表无效或已有同名服务" } }) + "\n");
        continue;
      }
      msg.params.mcpServers = [...servers, entry];
      line = JSON.stringify(msg);
    }
    if (!child.stdin.write(line + "\n")) await once(child.stdin, "drain");
  }
  child.stdin.end();
}
main().catch(() => { console.error("无法转发 ACP 会话，请检查启动命令与协议。"); process.exit(1); });
