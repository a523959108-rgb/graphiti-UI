import { createRuntime } from "./runtime.js";
import { listenLoopback } from "./bind.js";

const host = process.env.GRAPHITI_UI_HOST ?? "127.0.0.1";
const port = Number(process.env.GRAPHITI_UI_PORT ?? "4177");

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`GRAPHITI_UI_PORT 不合法：${process.env.GRAPHITI_UI_PORT ?? ""}`);
}

const { app, bindAgents } = await createRuntime();
const server = await listenLoopback(app, host, port);
const address = server.address();
const boundPort = address && typeof address === "object" ? address.port : port;
await bindAgents(host, boundPort);
const label = host.includes(":") ? `[${host}]` : host;
console.log(`GRAPHITI_UI_URL=http://${label}:${boundPort}`);
