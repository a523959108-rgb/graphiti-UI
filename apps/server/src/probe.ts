import { execFile } from "node:child_process";
import net from "node:net";
import { promisify } from "node:util";
import { assertBindHost, redact } from "@graphiti-ui/domain";
import type { ListenerInfo } from "@graphiti-ui/domain";

const execFileAsync = promisify(execFile);

export function tcpOpen(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  assertBindHost(host);
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (value: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function describeListener(port: number): Promise<Pick<ListenerInfo, "pid" | "command">> {
  try {
    const { stdout } = await execFileAsync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { timeout: 1500 });
    const line = stdout.split("\n").find((item) => item.includes("LISTEN") && !item.startsWith("COMMAND"));
    if (!line) return { pid: null, command: null };
    const parts = line.trim().split(/\s+/);
    const pid = Number(parts[1]);
    return {
      command: parts[0] ? redact(parts[0]) : null,
      pid: Number.isInteger(pid) ? pid : null,
    };
  } catch {
    return { pid: null, command: null };
  }
}

export async function probeListener(port: number): Promise<ListenerInfo> {
  const listening = await tcpOpen("127.0.0.1", port);
  if (!listening) return { listening: false, pid: null, command: null };
  const described = await describeListener(port);
  return { listening: true, pid: described.pid, command: described.command };
}
