import { redact } from "@graphiti-ui/domain";

export interface LogEntry {
  id: number;
  at: string;
  action: string;
  ok: boolean;
  summary: string;
}

export class LogBuffer {
  private entries: LogEntry[] = [];
  private next = 1;

  constructor(private readonly now: () => Date = () => new Date()) {}

  push(action: string, ok: boolean, summary: string): void {
    this.entries.push({
      id: this.next,
      at: this.now().toISOString(),
      action,
      ok,
      summary: redact(summary),
    });
    this.next += 1;
    if (this.entries.length > 400) this.entries.splice(0, this.entries.length - 400);
  }

  list(): LogEntry[] {
    return [...this.entries].reverse();
  }
}
