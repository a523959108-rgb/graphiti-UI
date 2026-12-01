import type { CitationBucket, CitationCheckItem, CitationEvidence, CitationSourceRow } from "@graphiti-ui/domain";
import { formatBeijing } from "../format";

export function period(validAt: string | null, invalidAt: string | null): string {
  const start = validAt ? formatBeijing(validAt) : "没有生效时间";
  const end = invalidAt ? formatBeijing(invalidAt) : "没有失效时间";
  return `${start} 至 ${end}`;
}

export function SourceList({ rows }: { rows: CitationSourceRow[] }) {
  if (rows.length === 0) return <p className="citation-meta">没有来源 UUID。</p>;
  return (
    <div className="citation-sources">
      {rows.map((row) => (
        <div key={row.uuid} className="citation-source">
          <p className="mono citation-uuid">{row.uuid}</p>
          {row.name ? <p className="citation-meta">{row.name}</p> : null}
          {row.sourceDescription ? <p className="citation-meta">{row.sourceDescription}</p> : null}
          {row.content ? <p>{row.content}</p> : null}
          {row.missingNote ? <p className="citation-meta">{row.missingNote}</p> : null}
          {row.createdAt ? <p className="citation-meta">入库 {formatBeijing(row.createdAt)}</p> : null}
        </div>
      ))}
    </div>
  );
}

export function EvidenceColumn({
  title,
  evidence,
  sources,
  changed,
}: {
  title: string;
  evidence: CitationEvidence;
  sources: CitationSourceRow[];
  changed: boolean;
}) {
  return (
    <div className={changed ? "citation-col is-changed" : "citation-col"}>
      <h4>{title}</h4>
      {evidence.name ? <p className="citation-meta">{evidence.name}</p> : null}
      <p className="citation-fact">{evidence.fact || "原文是空的"}</p>
      <p className="citation-meta">
        有效期 {period(evidence.validAt, evidence.invalidAt)} · {evidence.temporalLabel}
      </p>
      <h4>来源</h4>
      <SourceList rows={sources} />
    </div>
  );
}

export function groupItems(items: CitationCheckItem[]): Record<CitationBucket, CitationCheckItem[]> {
  const grouped: Record<CitationBucket, CitationCheckItem[]> = {
    current: [],
    expired: [],
    historical: [],
    unverifiable: [],
  };
  for (const item of items) grouped[item.bucket].push(item);
  return grouped;
}
