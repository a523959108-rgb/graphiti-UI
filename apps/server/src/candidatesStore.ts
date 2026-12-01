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
    now?: () => Date,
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

  async confirm(source: CandidateSource): Promise<CandidateConfirmResult> {
    const saved = this.book.confirm(source);
    if (!saved.duplicate) await this.persist();
    return saved;
  }

  async setStatus(id: string, status: unknown): Promise<CandidateRecord> {
    const current = this.book.get(id);
    const saved = this.book.setStatus(id, status);
    if (!current || current.status !== saved.status || current.updatedAt !== saved.updatedAt) await this.persist();
    return saved;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, candidates: this.book.list() }, null, 2)}\n`;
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

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
}
