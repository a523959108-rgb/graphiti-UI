import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { SettingsError, SourceAliasBook, parseSourceAliases, type SourceAlias } from "@graphiti-ui/domain";

export class SourceAliasStore {
  readonly book = new SourceAliasBook();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string | null) {}

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseSourceAliases(JSON.parse(text) as unknown));
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("来源别名文件不是合法的 JSON");
      throw error;
    }
  }

  async save(input: unknown): Promise<SourceAlias> {
    const saved = this.book.upsert(input);
    await this.persist();
    return saved;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, aliases: this.book.list() }, null, 2)}\n`;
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
