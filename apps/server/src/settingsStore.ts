import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_SETTINGS, parseSettings, SettingsError } from "@graphiti-ui/domain";
import type { Settings } from "@graphiti-ui/domain";

export class SettingsStore {
  current: Settings = { ...DEFAULT_SETTINGS, startCommand: [] };
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string | null) {}

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.current = parseSettings(JSON.parse(text) as unknown);
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("设置文件不是合法的 JSON");
      throw error;
    }
  }

  async save(input: unknown): Promise<Settings> {
    const next = parseSettings(input);
    const run = this.writeChain.then(async () => {
      if (this.filePath) {
        await mkdir(path.dirname(this.filePath), { recursive: true });
        const temporary = `${this.filePath}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        await rename(temporary, this.filePath);
      }
      this.current = next;
    });
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
    return next;
  }
}
