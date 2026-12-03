#!/usr/bin/env node
const { parseArgs } = require("node:util");
const { createInterface } = require("node:readline/promises");

const help = `Graphiti · Agent 接入
graphiti-agents [--port 端口]                 交互菜单
graphiti-agents clients | list               查看支持的 Agent 或已有连接
graphiti-agents add <客户端编号> [--name 名称 | --bot 名称] [--write] [--install]
graphiti-agents status | config | install | revoke <连接 ID>
自定义 Agent 使用 add custom --name 名称。默认生成只读 MCP 配置。`;

async function request(base, route, body) {
  const res = await fetch(base + route, { redirect: "error", signal: AbortSignal.timeout(30000),
    ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "服务请求失败");
  return data;
}

async function main() {
  const {values, positionals} = parseArgs({ allowPositionals: true, options: {
    port: { type: "string" }, name: { type: "string" }, bot: { type: "string" }, write: { type: "boolean" },
    install: { type: "boolean" }, help: { type: "boolean", short: "h" },
  }});
  if (values.help) { console.log(help); return; }
  const {port} = values;
  if (port !== undefined && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) throw Error("端口无效");
  const ports = port ? [+port] : [4187, 4188, 4189, 4177];
  const found = (await Promise.all(ports.map(async p => {
    const base = "http://127.0.0.1:" + p;
    try {
      const health = await (await fetch(base + "/api/health", { redirect: "error", signal: AbortSignal.timeout(1700) })).json();
      if (health.service === "graphiti-ui" && health.agentRoster >= 5) return base;
    } catch { /* Try the other local workbench instances. */ }
  }))).filter(Boolean);
  if (!found.length) throw Error("未找到支持 Agent 接入的服务。请在服务中心打开记忆库，或指定 --port。");
  if (found.length > 1) throw Error("检测到多个记忆库。请用 --port 选择 " + found.map(url => new URL(url).port).join("、"));
  const base = found[0];
  const api = (route, body) => request(base, route, body);
  const {clients} = await api("/api/agents/clients");
  const client = id => clients.find(c => c.id === id);
  const options = [...clients].sort((a,b) => Number(b.installed) - Number(a.installed));
  const roster = async () => (await api("/api/agents")).grants.filter(g => !g.revoked);
  const label = g => g.name + " · " + g.group + " · " + (g.access === "write" ? "读写" : "只读") + " · " +
    (g.paused ? "已暂停" : g.online ? "MCP 在线" : g.monitored ? "MCP 离线" : g.lastHandshake || g.verified ? "等待会话上报" : g.installedAt ? "等待首次连接" : "待接入");
  const config = async id => console.log((await api("/api/agents/" + id + "/config")).text);
  const installed = g => g.via === "acp" ? "已创建专用启动器" : "已写入客户端配置";
  const verify = g => {
    if (g.via === "acp") console.log("在目标 Bot 的设置中选择 Agent → Custom command，粘贴启动命令，再打开新会话。");
    if (g.client === "cursor" && g.via !== "acp") console.log("先在 Cursor 的 MCP 设置中启用此服务，或运行 cursor-agent mcp enable " + g.serverName);
    console.log("在客户端新会话中发送：请使用 MCP 服务 " + g.serverName + " 的 get_episodes 读取最近一条记忆。");
  };
  async function add(id, customName, write, install, bot) {
    const c = client(id);
    if (!c) throw Error("未知客户端。使用 clients 查看编号，或使用 custom。");
    if (bot !== undefined && (!c.supportsAcp || !bot.trim())) throw Error("请为支持 ACP 的 Agent 提供 Bot 名称");
    const acp = Boolean(bot) || c.method === "ACP 会话接入";
    const name = acp ? bot?.trim() || customName?.trim() || c.label : id === "custom" ? customName?.trim() : c.label;
    if (!name) throw Error("请填写自定义 Agent 的名称");
    if (install && !acp && !c.autoInstall) throw Error("此 Agent 使用生成的配置接入");
    const s = await api("/api/settings");
    const grant = await api("/api/agents", { name, client: id, via: acp ? "acp" : "native", group: s.groupId, endpoint: s.mcpUrl, personal: true, access: write ? "write" : "read" });
    console.log("已创建连接 " + grant.id);
    if (install) { await api("/api/agents/" + grant.id + "/install", {}); console.log(installed(grant)); }
    if (!install || acp) await config(grant.id);
    verify(grant);
  }
  const [action, id] = positionals;
  if (positionals.length > 2) throw Error(help);
  if (action === "clients") { for (const c of options) console.log(c.id + "\t" + c.label + " · " + c.method + (c.installed ? " · 已在本机找到" : "")); return; }
  if (action === "list") { const rows = await roster(); for (const g of rows) console.log(g.id + "\t" + label(g)); if (!rows.length) console.log("还没有连接"); return; }
  if (action === "add") { await add(id, values.name, values.write, values.install, values.bot); return; }
  if (["status","config","install","revoke"].includes(action)) {
    const g = (await roster()).find(g => g.id === id);
    if (!g) throw Error("请选择有效的连接 ID");
    if (action === "status") { console.log(label(g)); if (g.lastHandshake) console.log("最近握手 " + g.lastHandshake); if (g.events[0]) console.log("最近调用 " + g.events[0].at + " · " + g.events[0].detail); return; }
    if (action === "config") { await config(id); verify(g); }
    else { await api("/api/agents/" + id + "/" + action, {}); console.log(action === "install" ? installed(g) : "已撤销连接"); }
    return;
  }
  if (action) throw Error(help);
  if (!process.stdin.isTTY) throw Error(help);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const rows = await roster();
      console.log("\nGraphiti · 客户端接入  " + base);
      rows.forEach((g,i) => console.log((i+1) + ". " + label(g)));
      if (!rows.length) console.log("还没有连接");
      const choice = (await rl.question("选择连接编号，A 添加，Q 退出 › ")).trim().toLowerCase();
      if (choice === "q") break;
      try {
        if (choice === "a") {
          options.forEach((c,i) => console.log((i+1) + ". " + c.label + " · " + c.method + (c.installed ? " · 已在本机找到" : "")));
          const input = (await rl.question("输入 Agent 编号或名称 › ")).trim().toLowerCase();
          const c = options[Number(input) - 1] ?? options.find(item => item.id === input || item.label.toLowerCase() === input);
          if (!c) continue;
          const name = c.id === "custom" ? await rl.question("Agent 名称 › ") : c.label;
          const bot = c.supportsAcp && (c.method === "ACP 会话接入" || (await rl.question("接入单个 Bot？[y/N] ")).trim().toLowerCase() === "y")
            ? (await rl.question("Bot 名称（回车使用 Agent 名称）› ")).trim() || c.label : undefined;
          const write = (await rl.question("允许写入记忆？[y/N] ")).trim().toLowerCase() === "y";
          const install = (bot || c.autoInstall) && (await rl.question(bot ? "创建专用启动器？[y/N] " : "自动写入客户端配置？[y/N] ")).trim().toLowerCase() === "y";
          await add(c.id, name, write, install, bot);
        } else {
          const g = rows[Number(choice) - 1]; if (!g) continue;
          console.log(label(g)); verify(g);
          const canInstall = g.via === "acp" || client(g.client)?.autoInstall;
          const op = (await rl.question("C 查看配置，" + (canInstall ? "I 安装，" : "") + "R 撤销，回车返回 › ")).trim().toLowerCase();
          if (op === "c") await config(g.id);
          if (op === "i" && canInstall) { await api("/api/agents/" + g.id + "/install", {}); console.log(installed(g)); await config(g.id); }
          if (op === "r" && (await rl.question("确认撤销 " + g.name + "？[y/N] ")).trim().toLowerCase() === "y") await api("/api/agents/" + g.id + "/revoke", {});
        }
      } catch (error) { console.error(error.message); }
    }
  } finally { rl.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
