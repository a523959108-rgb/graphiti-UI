import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  SettingsError,
  SourceAliasBook,
  applySourceAliasImport,
  parseSourceAliasInput,
  parseSourceAliases,
  presentSourceAlias,
  sourceAliasExportText,
  sourceAliasRevision,
  type SourceAlias,
  type SourceAliasImportResult,
} from "@graphiti-ui/domain";

export class SourceAliasStore {
  readonly book = new SourceAliasBook();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string | null) {}

  revision(): string {
    return sourceAliasRevision(this.book.list());
  }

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
    const next = presentSourceAlias(parseSourceAliasInput(input));
    return this.enqueue(async () => {
      const saved = this.book.upsert(next);
      await this.persistBody();
      return saved;
    });
  }

  /**
   * 在写锁里对照版本再合并。文件路径不参与；调用方只传入已经在浏览器里读好的文档。
   * 版本不一致、格式不对或合并后超出上限时，别名本保持原样。
   */
  async importDocument(input: {
    baseRevision: string;
    document: unknown;
    overwrite: readonly unknown[];
  }): Promise<SourceAliasImportResult> {
    return this.enqueue(async () => {
      const saved = this.book.list();
      const result = applySourceAliasImport({
        saved,
        document: input.document,
        overwrite: input.overwrite,
        baseRevision: input.baseRevision,
      });
      if (!sameAliases(saved, result.aliases)) {
        this.book.replaceAll(result.aliases);
        await this.persistBody();
      }
      return result;
    });
  }

  private async enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(work, work);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persistBody(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = sourceAliasExportText(this.book.list());
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${process.pid}.tmp`;
    await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, filePath);
  }
}

function sameAliases(left: readonly SourceAlias[], right: readonly SourceAlias[]): boolean {
  return JSON.stringify(left.map((item) => presentSourceAlias(item))) === JSON.stringify(right.map((item) => presentSourceAlias(item)));
}
