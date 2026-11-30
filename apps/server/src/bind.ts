import { createServer, type Server } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { assertBindHost } from "@graphiti-ui/domain";
import type { Hono } from "hono";

export { assertBindHost };

export async function listenLoopback(app: Hono, host: string, port: number): Promise<Server> {
  assertBindHost(host);
  const server = createServer(getRequestListener(app.fetch));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
