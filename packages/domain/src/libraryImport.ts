export interface LibraryAddress {
  url: string;
  group: string;
}
export interface LibraryEpisode {
  uuid: string;
  name: string;
  content: string;
  source: string;
  description: string;
  createdAt: string;
  validAt: string;
}
export type ImportMatch = "new" | "duplicate" | "review" | "unreadable";
export type ImportState = "ready" | "skipped" | "checking" | "queued" | "verified";
export interface LibraryRow {
  episode: LibraryEpisode;
  revision: string;
  match: ImportMatch;
  reason: string;
  comparison: LibraryEpisode | null;
  state: ImportState;
  submission: string;
  targetUuid: string | null;
}
export interface LibraryBatch {
  id: string;
  createdAt: string;
  source: LibraryAddress;
  target: LibraryAddress;
  sourceInfo: string;
  targetInfo: string;
  window: string;
  rows: LibraryRow[];
  confirmed: boolean;
}
