import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { MemoryReviewBook, SettingsError, parseMemoryReviews, type MemoryReview } from "@graphiti-ui/domain";

export class MemoryReviewStore {
  readonly book: MemoryReviewBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    now?: () => Date,
  ) {
    this.book = new MemoryReviewBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseMemoryReviews(JSON.parse(text) as unknown));
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("已核对文件不是合法的 JSON");
      throw error;
    }
  }

  async mark(input: unknown): Promise<MemoryReview> {
    const saved = this.book.mark(input);
    await this.persist();
    return saved;
  }

  async unmark(input: unknown): Promise<boolean> {
    const removed = this.book.unmark(input);
    if (removed) await this.persist();
    return removed;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, reviews: this.book.list() }, null, 2)}\n`;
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
