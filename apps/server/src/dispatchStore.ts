import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DispatchBook,
  SampleCodyncBoard,
  SettingsError,
  parseDispatchState,
  parseTaskDraftFile,
  redact,
  type TaskDraftSnapshot,
} from "@graphiti-ui/domain";

export class DispatchStore {
  readonly book: DispatchBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    now?: () => Date,
  ) {
    this.book = new DispatchBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseDispatchState(JSON.parse(text) as unknown));
    } catch (error) {
      if (isMissing(error)) return;
      if (error instanceof SyntaxError) throw new SettingsError("派单文件不是合法的 JSON");
      throw error;
    }
  }

  async save(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, runs: this.book.listRuns(), handoffs: this.book.listHandoffs() }, null, 2)}\n`;
    await this.writeAtomic(filePath, payload);
  }

  private async writeAtomic(filePath: string, payload: string): Promise<void> {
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

export async function readTaskDraftFile(filePath: string | null): Promise<{ drafts: TaskDraftSnapshot[] | null; gap: string | null }> {
  if (!filePath) return { drafts: null, gap: null };
  try {
    const text = await readFile(filePath, "utf8");
    return { drafts: parseTaskDraftFile(JSON.parse(text) as unknown), gap: null };
  } catch (error) {
    if (isMissing(error)) return { drafts: null, gap: null };
    const message = redact(error instanceof Error ? error.message : "任务草稿文件读不了").slice(0, 200);
    return { drafts: null, gap: `读到了 task-projects.json，但还不能当草稿用：${message}` };
  }
}

export async function loadSampleThreads(filePath: string | null): Promise<SampleCodyncBoard> {
  if (!filePath) return new SampleCodyncBoard();
  try {
    const text = await readFile(filePath, "utf8");
    return SampleCodyncBoard.fromJSON(JSON.parse(text) as unknown);
  } catch (error) {
    if (isMissing(error)) return new SampleCodyncBoard();
    if (error instanceof SyntaxError) throw new SettingsError("样例线程文件不是合法的 JSON");
    throw error;
  }
}

export async function saveSampleThreads(filePath: string | null, board: SampleCodyncBoard): Promise<void> {
  if (!filePath) return;
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(board.toJSON(), null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, filePath);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
}
