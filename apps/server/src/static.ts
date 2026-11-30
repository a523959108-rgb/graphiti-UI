import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { Hono } from "hono";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export type StaticResolution =
  | { kind: "api" }
  | { kind: "forbidden" }
  | { kind: "missing" }
  | { kind: "file"; file: string; type: string };

/** 只从给定根目录解析界面文件。绝对路径可以，目录穿越不行。 */
export function resolveStaticFile(root: string, urlPath: string): StaticResolution {
  if (urlPath.startsWith("/api/")) return { kind: "api" };
  const resolvedRoot = path.resolve(root);
  let decoded = urlPath;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return { kind: "forbidden" };
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const requested = path.resolve(resolvedRoot, relative);
  if (!isInside(resolvedRoot, requested)) return { kind: "forbidden" };
  if (existsSync(requested) && statSync(requested).isFile()) {
    const file = openedFile(resolvedRoot, requested);
    if (!file) return { kind: "forbidden" };
    return { kind: "file", file, type: mime(file) };
  }
  if (path.extname(relative)) return { kind: "missing" };
  const index = path.join(resolvedRoot, "index.html");
  if (!isInside(resolvedRoot, index) || !existsSync(index)) return { kind: "missing" };
  const file = openedFile(resolvedRoot, index);
  if (!file) return { kind: "forbidden" };
  return { kind: "file", file, type: mime(file) };
}

export function mountStatic(app: Hono, root: string): void {
  app.get("*", (c) => {
    const resolved = resolveStaticFile(root, c.req.path);
    if (resolved.kind === "api") return c.notFound();
    if (resolved.kind === "forbidden") return c.text("拒绝", 403);
    if (resolved.kind === "missing") return c.notFound();
    const body = readFileSync(resolved.file);
    return c.body(body, 200, { "content-type": resolved.type });
  });
}

function mime(file: string): string {
  return MIME[path.extname(file)] ?? "application/octet-stream";
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function openedFile(root: string, candidate: string): string | null {
  try {
    const realRoot = realpathSync(root);
    const realFile = realpathSync(candidate);
    if (!isInside(realRoot, realFile)) return null;
    return realFile;
  } catch {
    return null;
  }
}
