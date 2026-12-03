import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LibraryAddress } from "@graphiti-ui/domain";
import { LibraryImports, type LibraryClient } from "./libraryImport.js";

const source = { url: "http://127.0.0.1:8765/mcp", group: "alpha" };
const target = { url: "http://127.0.0.1:8775/mcp", group: "beta" };
function episode(uuid: string, content: string, group_id = "alpha", name = uuid) {
  return { uuid, name, content, group_id, source: "text", created_at: "2020-01-01", source_description: "fixture" };
}
describe("Graphiti library import", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "library-test-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  function fixture() {
    const from = [episode("1", "first"), episode("2", "existing"), episode("3", "conflict", "alpha", "shared")];
    const to = [episode("d", "existing", "beta"), episode("e", "conflicted", "beta", "shared")];
    let writes = 0,
      rejectAfterWrite = false,
      readonly = false;
    const open = (address: LibraryAddress): LibraryClient => {
      const src = address.url === source.url;
      return {
        info: () => ({ name: "graphiti", version: "test" }),
        listTools: async () => (src || readonly ? ["get_episodes"] : ["get_episodes", "add_memory"]),
        callTool: async (tool, args) => {
          if (tool === "get_episodes") return { episodes: src ? from : to };
          if (src || readonly || tool !== "add_memory") throw Error("forbidden");
          writes++;
          to.push({
            ...episode("target-" + writes, String(args.episode_body), "beta", String(args.name)),
            source_description: String(args.source_description),
          });
          if (rejectAfterWrite) throw Error("connection closed after dispatch");
          return { message: "queued" };
        },
      };
    };
    return {
      open,
      from,
      to,
      count: () => writes,
      readOnly: () => {
        readonly = true;
      },
      failAfterSend: () => {
        rejectAfterWrite = true;
      },
    };
  }
  it("recovers uncertain writes across processes and never rewrites an acknowledged source version", async () => {
    const f = fixture(),
      lib = new LibraryImports(dir, f.open);
    const b = await lib.preview({ source, target, sourceToken: "fixture-access-credential" });
    expect(b.rows.map((r) => r.match)).toEqual(["new", "duplicate", "review"]);
    expect(await readFile(path.join(dir, "library-imports.json"), "utf8")).not.toContain("fixture-access-credential");
    await lib.confirm(b.id, ["1"]);
    f.failAfterSend();
    await expect(lib.step(b.id, "")).rejects.toThrow("connection closed");
    const restored = new LibraryImports(dir, f.open);
    expect((await restored.get(b.id)).rows[0]?.state).toBe("checking");
    const res = await restored.step(b.id, "");
    expect(res.rows[0]?.targetUuid).toBe("target-1");
    expect(res.rows[0]?.state).toBe("verified");
    expect(f.count()).toBe(1);
    f.from[0]!.content = "changed since the first import";
    const changed = await restored.preview({ source, target });
    expect(changed.rows[0]?.match).toBe("review");
    expect(changed.rows[0]?.comparison?.content).toBe("first");
  });
  it("serializes two approved batches writing the same item", async () => {
    const f = fixture(),
      first = new LibraryImports(dir, f.open),
      second = new LibraryImports(dir, f.open);
    const [a, b] = await Promise.all([first.preview({ source, target }), second.preview({ source, target })]);
    await Promise.all([first.confirm(a.id, ["1"]), second.confirm(b.id, ["1"])]);
    await Promise.all([first.step(a.id, ""), second.step(b.id, "")]);
    expect(f.count()).toBe(1);
  });
  it("shows read-only capabilities, checks group isolation, excludes redacted content and reports capped windows", async () => {
    const f = fixture(),
      lib = new LibraryImports(dir, f.open);
    f.readOnly();
    expect((await lib.inspect(target, "")).write).toBe(false);
    f.from.push(episode("hidden", "[已隐藏]"));
    for (let i = 4; i < 100; i++) f.from.push(episode("row-" + i, "value " + i));
    const b = await lib.preview({ source, target });
    expect(b.window).toContain("部分导入");
    expect(b.window).toContain("只读");
    expect(b.rows[3]?.match).toBe("unreadable");
    await lib.confirm(b.id, ["1"]);
    await expect(lib.step(b.id, "")).rejects.toThrow("只读");
    expect(f.count()).toBe(0);
    f.from.push(episode("foreign", "private", "other"));
    await expect(lib.preview({ source, target })).rejects.toThrow("分组");
  });
});
