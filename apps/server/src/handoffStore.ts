import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  HandoffBook,
  SettingsError,
  parseHandoffs,
  type HandoffRunView,
  type HandoffSheet,
  type RunHandoffSource,
} from "@graphiti-ui/domain";

export class HandoffStore {
  readonly book: HandoffBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    now?: () => Date,
  ) {
    this.book = new HandoffBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseHandoffs(JSON.parse(text) as unknown));
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("交接单文件不是合法的 JSON");
      throw error;
    }
  }

  async materialize(scenario: string): Promise<HandoffSheet> {
    const saved = this.book.materialize(scenario);
    await this.persist();
    return saved;
  }

  async updateImplementation(id: string, input: unknown): Promise<HandoffSheet> {
    const saved = this.book.updateImplementation(id, input);
    await this.persist();
    return saved;
  }

  async recordReview(id: string, input: unknown): Promise<HandoffSheet> {
    const saved = this.book.recordReview(id, input);
    await this.persist();
    return saved;
  }

  async setDisposition(id: string, questionId: string, input: unknown): Promise<HandoffSheet> {
    const saved = this.book.setDisposition(id, questionId, input);
    await this.persist();
    return saved;
  }

  async remember(id: string, questionId: string, submissionId: string): Promise<HandoffSheet> {
    const saved = this.book.rememberWrite(id, questionId, submissionId);
    await this.persist();
    return saved;
  }

  previewFromDispatch(source: RunHandoffSource): HandoffRunView {
    return this.book.previewFromDispatch(source);
  }

  async openFromDispatch(source: RunHandoffSource): Promise<HandoffRunView> {
    const opened = this.book.openFromDispatch(source);
    if (opened.created) await this.persist();
    return opened;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, handoffs: this.book.list() }, null, 2)}\n`;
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
