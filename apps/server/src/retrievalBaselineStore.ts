import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  parseRetrievalBaselines,
  replaceBaseline,
  type RegressionMemory,
  type RetrievalBaseline,
} from "@graphiti-ui/domain";
import { SettingsError } from "@graphiti-ui/domain";

export class RetrievalBaselineStore {
  private baselines: RetrievalBaseline[] = [];
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string | null) {}

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.baselines = parseRetrievalBaselines(JSON.parse(text) as unknown);
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("检索基线文件不是合法的 JSON");
      throw error;
    }
  }

  list(): RetrievalBaseline[] {
    return this.baselines.map((item) => structuredClone(item));
  }

  async save(baseline: RetrievalBaseline): Promise<RetrievalBaseline> {
    this.baselines = replaceBaseline(this.baselines, baseline);
    await this.persist();
    const saved = this.baselines.find((item) => item.id === baseline.id);
    if (!saved) throw new SettingsError("检索基线没有写上");
    return structuredClone(saved);
  }

  async remember(updates: Array<{ id: string; status: RegressionMemory }>): Promise<void> {
    if (updates.length === 0) return;
    let changed = false;
    this.baselines = this.baselines.map((item) => {
      const next = updates.find((update) => update.id === item.id);
      if (!next || item.priorStatus === next.status) return item;
      changed = true;
      return { ...item, priorStatus: next.status };
    });
    if (changed) await this.persist();
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, baselines: this.baselines }, null, 2)}\n`;
    const run = this.writeChain.then(async () => {
      await mkdir(path.dirname(filePath), { recursive: true });
      const temporary = `${filePath}.${process.pid}.tmp`;
      await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, filePath);
    });
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }
}
