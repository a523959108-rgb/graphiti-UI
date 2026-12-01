import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { SettingsError } from "@graphiti-ui/domain";
import {
  CandidateBook,
  parseCandidates,
  type CandidateConfirmResult,
  type CandidateRecord,
  type CandidateSource,
} from "@graphiti-ui/domain";

export class CandidatesStore {
  readonly book: CandidateBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    private readonly now?: () => Date,
  ) {
    this.book = new CandidateBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseCandidates(JSON.parse(text) as unknown));
    } catch (error) {
      if (isMissing(error)) return;
      if (error instanceof SyntaxError) throw new SettingsError("待采纳队列文件不是合法的 JSON");
      throw error;
    }
  }

  confirm(source: CandidateSource): Promise<CandidateConfirmResult> {
    return this.update((book) => {
      const result = book.confirm(source);
      return { result, changed: !result.duplicate };
    });
  }

  setStatus(id: string, status: unknown): Promise<CandidateRecord> {
    return this.update((book) => {
      const current = book.get(id);
      const result = book.setStatus(id, status);
      return { result, changed: current?.status !== result.status };
    });
  }

  private update<T>(change: (book: CandidateBook) => { result: T; changed: boolean }): Promise<T> {
    const run = this.writeChain.then(async () => {
      const next = new CandidateBook(this.now);
      next.replaceAll(this.book.list());
      const { result, changed } = change(next);
      if (changed) {
        const records = next.list();
        await this.persist(records);
        this.book.replaceAll(records);
      }
      return result;
    });
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persist(candidates: CandidateRecord[]): Promise<void> {
    if (!this.filePath) return;
    const payload = `${JSON.stringify({ version: 1, candidates }, null, 2)}\n`;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, this.filePath);
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
}
