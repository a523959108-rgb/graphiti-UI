import { open, stat } from "node:fs/promises";
import { assertLogPath, redact } from "@graphiti-ui/domain";

const TAIL_BYTES = 200 * 1024;

export async function readLogTail(filePath: string): Promise<string> {
  assertLogPath(filePath);
  if (!filePath) return "";
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error("日志路径不是文件");
  const length = Math.min(info.size, TAIL_BYTES);
  const start = info.size - length;
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    if (length > 0) await handle.read(buffer, 0, length, start);
    return redact(buffer.toString("utf8"));
  } finally {
    await handle.close();
  }
}
