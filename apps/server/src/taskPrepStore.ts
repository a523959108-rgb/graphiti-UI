import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  SettingsError,
  TaskPrepBook,
  parseTaskPrepFile,
  type TaskDraft,
  type TaskProject,
} from "@graphiti-ui/domain";

export class TaskPrepStore {
  readonly book: TaskPrepBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    now?: () => Date,
  ) {
    this.book = new TaskPrepBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      const parsed = parseTaskPrepFile(JSON.parse(text) as unknown);
      this.book.replaceAll(parsed.projects, parsed.drafts);
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("任务准备文件不是合法的 JSON");
      throw error;
    }
  }

  async createProject(input: unknown): Promise<TaskProject> {
    const saved = this.book.createProject(input);
    await this.persist();
    return saved;
  }

  async updateProject(id: string, input: unknown): Promise<TaskProject> {
    const saved = this.book.updateProject(id, input);
    await this.persist();
    return saved;
  }

  async createDraft(input: unknown): Promise<TaskDraft> {
    const saved = this.book.createDraft(input);
    await this.persist();
    return saved;
  }

  async updateDraft(id: string, input: unknown): Promise<TaskDraft> {
    const saved = this.book.updateDraft(id, input);
    await this.persist();
    return saved;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ version: 1, projects: this.book.listProjects(), drafts: this.book.listDrafts() }, null, 2)}\n`;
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
