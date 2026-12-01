import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  RetrievalBook,
  SettingsError,
  acceptanceSampleCases,
  parseRetrievalCases,
  presentRetrievalCase,
  type ExpectFactInput,
  type RetrievalCase,
  type RetrievalReturnedFact,
  type SaveRetrievalCaseInput,
} from "@graphiti-ui/domain";

export class RetrievalStore {
  readonly book: RetrievalBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    now?: () => Date,
  ) {
    this.book = new RetrievalBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseRetrievalCases(JSON.parse(text) as unknown));
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("检索测试文件不是合法的 JSON");
      throw error;
    }
  }

  async expectFact(input: ExpectFactInput): Promise<RetrievalCase> {
    const saved = this.book.expect(input);
    await this.persist();
    return presentRetrievalCase(saved);
  }

  async createCase(input: SaveRetrievalCaseInput): Promise<RetrievalCase> {
    const saved = this.book.createCase(input);
    await this.persist();
    return presentRetrievalCase(saved);
  }

  async setTopK(caseId: string, topK: number): Promise<RetrievalCase> {
    const saved = this.book.setTopK(caseId, topK);
    await this.persist();
    return presentRetrievalCase(saved);
  }

  async setCheckedAt(caseId: string, checkedAt: string | null): Promise<RetrievalCase> {
    const saved = this.book.setCheckedAt(caseId, checkedAt);
    await this.persist();
    return presentRetrievalCase(saved);
  }

  /** 放入三套样例。同一编号会覆盖并清掉运行结果，其它用例保留。 */
  async installSamples(): Promise<RetrievalCase[]> {
    for (const draft of acceptanceSampleCases()) this.book.replaceCase(draft);
    await this.persist();
    return this.book.list().map((item) => presentRetrievalCase(item));
  }

  async cancel(caseId: string, uuid: string): Promise<RetrievalCase | null> {
    const saved = this.book.cancel(caseId, uuid);
    await this.persist();
    return saved ? presentRetrievalCase(saved) : null;
  }

  async remove(caseId: string): Promise<boolean> {
    const removed = this.book.remove(caseId);
    if (removed) await this.persist();
    return removed;
  }

  async succeed(caseId: string, returned: RetrievalReturnedFact[]): Promise<RetrievalCase> {
    const saved = this.book.applySuccess(caseId, returned);
    await this.persist();
    return presentRetrievalCase(saved);
  }

  async fail(caseId: string, error: string): Promise<RetrievalCase> {
    const saved = this.book.applyFailure(caseId, error);
    await this.persist();
    return presentRetrievalCase(saved);
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, cases: this.book.list() }, null, 2)}\n`;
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
