import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { ReceiptBook, SettingsError, isSubmissionId, normalizeGroupId, normalizeSource } from "@graphiti-ui/domain";
import type { EpisodeCandidate, OriginalFactSnapshot, RecordReceiptInput, WriteReceipt } from "@graphiti-ui/domain";

export class ReceiptStore {
  readonly book: ReceiptBook;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string | null,
    now?: () => Date,
  ) {
    this.book = new ReceiptBook(now);
  }

  async load(): Promise<void> {
    if (!this.filePath) return;
    try {
      const text = await readFile(this.filePath, "utf8");
      this.book.replaceAll(parseReceiptFile(JSON.parse(text) as unknown));
    } catch (error) {
      const missing = error instanceof Error && "code" in error && (error as { code?: string }).code === "ENOENT";
      if (missing) return;
      if (error instanceof SyntaxError) throw new SettingsError("回执文件不是合法的 JSON");
      throw error;
    }
  }

  async record(input: RecordReceiptInput): Promise<WriteReceipt> {
    const receipt = this.book.record(input);
    await this.persist();
    return receipt;
  }

  async reconcile(submissionId: string, episodes: EpisodeCandidate[]) {
    const result = this.book.reconcile(submissionId, episodes);
    if (result.receipt.status === "matched") await this.persist();
    return result;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const filePath = this.filePath;
    const payload = `${JSON.stringify({ receipts: this.book.list() }, null, 2)}\n`;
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

function parseReceiptFile(value: unknown): WriteReceipt[] {
  const record = asRecord(value);
  const list = Array.isArray(value) ? value : record.receipts;
  if (!Array.isArray(list)) throw new SettingsError("回执文件格式不对");
  return list.map(parseReceipt);
}

function parseReceipt(value: unknown): WriteReceipt {
  const record = asRecord(value);
  const submissionId = text(record.submissionId);
  if (!isSubmissionId(submissionId)) throw new SettingsError("回执文件里的提交标识不合法");
  const status = record.status;
  if (status !== "queued" && status !== "matched" && status !== "unconfirmed") {
    throw new SettingsError("回执文件里的状态不合法");
  }
  if (record.kind !== "correction" && record.kind !== "write") throw new SettingsError("回执文件里的种类不合法");
  if (record.mode !== "sample" && record.mode !== "live") throw new SettingsError("回执文件里的模式不合法");
  const source = normalizeSource(text(record.source));
  return {
    submissionId: submissionId.toLowerCase(),
    name: text(record.name),
    groupId: normalizeGroupId(text(record.groupId)),
    submittedAt: text(record.submittedAt),
    status,
    source,
    sourceDescription: text(record.sourceDescription),
    bodyExcerpt: text(record.bodyExcerpt),
    episodeUuid: text(record.episodeUuid) || null,
    episodeName: text(record.episodeName) || null,
    kind: record.kind,
    original: parseOriginal(record.original),
    mode: record.mode,
  };
}

function parseOriginal(value: unknown): OriginalFactSnapshot | null {
  if (value == null) return null;
  const record = asRecord(value);
  const uuid = text(record.uuid);
  if (!uuid) throw new SettingsError("回执文件里的原事实不完整");
  return {
    uuid,
    name: text(record.name),
    fact: text(record.fact),
    groupId: normalizeGroupId(text(record.groupId)),
    source: normalizeSource(text(record.source) || "text"),
    sourceDescription: text(record.sourceDescription),
    validAt: text(record.validAt) || null,
    invalidAt: text(record.invalidAt) || null,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
