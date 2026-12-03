// A client starts this local stdio transport. Only protocol replies go to stdout.
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline");

async function main() {
  const ticket = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const gateway = path.join(path.dirname(process.argv[2]), "gateway");
  const url = new URL(readFileSync(gateway, "utf8"));
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.pathname !== "/api/agent-mcp" || url.username || url.password || url.search || url.hash) {
    throw Error("无效的本机接入地址");
  }
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
      const response = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(65000),
        headers: { "content-type": "application/json", authorization: "Bearer " + ticket.token }, body: line });
      if (response.status === 202) continue;
      if (!response.ok) throw Error(response.status === 401 ? "授权无效或已撤销" : "工作台服务不可用");
      const reply = await response.json();
      if (message.id !== undefined) process.stdout.write(JSON.stringify(reply) + "\n");
    } catch (error) {
      if (!message || message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message?.id ?? null,
        error: { code: -32000, message: error.message === "授权无效或已撤销" ? error.message : "无法调用本机记忆服务，请检查工作台和授权" } }) + "\n");
    }
  }
}
main().catch(() => { process.stderr.write("无法读取 Agent 凭据，请在工作台检查授权。\n"); process.exitCode = 1; });
