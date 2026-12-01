import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { SettingsError, codyncImportKey, parseCodyncImports } from "@graphiti-ui/domain";
import type { CodyncImportRecord } from "@graphiti-ui/domain";

/** 导入记录文件名是 `codync-imports.json`，和回执放在同一数据目录。构造时传入完整路径。 */
export class CodyncStore {
  private items: CodyncImportRecord[] = [];
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string | null) {}

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.items = parseCodyncImports(JSON.parse(text) as unknown).map(cloneImport);
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("Codync 导入文件不是合法的 JSON");
      throw error;
    }
  }

  list(): CodyncImportRecord[] {
    return this.items.map(cloneImport);
  }

  async save(input: unknown): Promise<CodyncImportRecord> {
    const [parsed] = parseCodyncImports({ imports: [input] });
    if (!parsed) throw new SettingsError("Codync 导入记录格式不对");
    const key = codyncImportKey(parsed.botId, parsed.taskId, parsed.groupId);
    const next = this.items.filter((item) => codyncImportKey(item.botId, item.taskId, item.groupId) !== key);
    next.push(parsed);
    this.items = next;
    await this.persist();
    return cloneImport(parsed);
  }

  record(input: unknown): Promise<CodyncImportRecord> {
    return this.save(input);
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ imports: this.items.map(cloneImport) }, null, 2)}\n`;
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

function cloneImport(record: CodyncImportRecord): CodyncImportRecord {
  return { ...record };
}
