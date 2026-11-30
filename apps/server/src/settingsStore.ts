import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_SETTINGS, parseSettings } from "@graphiti-ui/domain";
import type { Settings } from "@graphiti-ui/domain";

export class SettingsStore {
  current: Settings = { ...DEFAULT_SETTINGS, startCommand: [] };

  constructor(private readonly filePath: string | null) {}

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.current = parseSettings(JSON.parse(text) as unknown);
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (!missing) throw error;
    }
  }

  async save(input: unknown): Promise<Settings> {
    this.current = parseSettings(input);
    if (this.filePath) {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFile(this.filePath, `${JSON.stringify(this.current, null, 2)}\n`, "utf8");
    }
    return this.current;
  }
}
