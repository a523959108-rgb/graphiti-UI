import { open, realpath, stat } from "node:fs/promises";
import { assertLogPath, redact } from "@graphiti-ui/domain";

const TAIL_BYTES = 200 * 1024;

export async function readLogTail(filePath: string): Promise<string> {
  assertLogPath(filePath);
  if (!filePath) return "";
  const resolved = await realpath(filePath);
  assertLogPath(resolved);
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error("日志路径不是文件");
  const length = Math.min(info.size, TAIL_BYTES);
  const start = info.size - length;
  const handle = await open(resolved, "r");
  try {
    const buffer = Buffer.alloc(length);
    if (length > 0) await handle.read(buffer, 0, length, start);
    let text = buffer.toString("utf8");
    if (start > 0) {
      const newline = text.indexOf("\n");
      if (newline >= 0) text = text.slice(newline + 1);
    }
    return redact(text);
  } finally {
    await handle.close();
  }
}
