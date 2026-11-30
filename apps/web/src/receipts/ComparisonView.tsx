import { useEffect, useState } from "react";
import type { ComparisonFact, ComparisonView as ComparisonData, PublicReceipt } from "@graphiti-ui/domain";
import { formatBeijing } from "../format";
import { checkReceipt, loadComparison } from "./receiptClient";

export function ComparisonView({
  submissionId,
  onChecked,
}: {
  submissionId: string;
  onChecked?: (receipt: PublicReceipt) => void;
}) {
  const [view, setView] = useState<ComparisonData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setView(null);
    loadComparison(submissionId)
      .then((next) => {
        if (!cancelled) {
          setView(next);
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "对照加载失败");
      });
    return () => {
      cancelled = true;
    };
  }, [submissionId]);

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const result = await checkReceipt(submissionId);
      onChecked?.(result.receipt);
      setView(await loadComparison(submissionId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "核对失败");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="banner banner-danger">{error}</div>;
  if (!view) return <p className="hint">正在读取对照。</p>;

  return (
    <div className="stack">
      <p className="meta">
        提交于 {formatBeijing(view.submittedAt)} · 分组 {view.groupId} · {view.statusLabel}
      </p>
      <div className="grid-2">
        <article className="card">
          <h3>原事实</h3>
          {view.original ? <FactBlock fact={view.original} /> : <p className="hint">这条回执不是更正，没有带入原事实。</p>}
        </article>
        <article className="card">
          <h3>更正后的关联结果</h3>
          {view.matched ? (
            <>
              <p className="meta">{view.matched.episodeName || "未命名片段"} · {view.matched.inReadWindow ? "在最近片段里" : "不在最近可读窗口"}</p>
              <p>{view.matched.contentExcerpt || "这段正文当前读不到，只保留了片段标识。"}</p>
              <p className="mono">{view.matched.episodeUuid}</p>
              {view.matched.facts.length > 0 ? (
                <ul className="quiet-list">
                  {view.matched.facts.map((fact) => (
                    <li key={fact.uuid}>
                      {fact.fact}
                      <span className="meta"> · {fact.temporalLabel} · 失效于 {formatBeijing(fact.invalidAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint">还没有由该片段抽出的事实。</p>
              )}
            </>
          ) : (
            <p className="hint">还没有可靠匹配到片段。名称相同不算数。</p>
          )}
        </article>
      </div>
      <p className="hint">{view.note}</p>
      {view.status !== "matched" ? (
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void check()}>
          {busy ? "正在核对" : "查一下是否已提交"}
        </button>
      ) : null}
    </div>
  );
}

function FactBlock({ fact }: { fact: ComparisonFact }) {
  return (
    <>
      <p>{fact.fact}</p>
      <p className="meta">
        分组 {fact.groupId}
        {fact.source ? ` · 来源 ${fact.source}` : ""}
        {fact.sourceDescription ? ` · ${fact.sourceDescription}` : ""}
      </p>
      <p className="meta">
        {fact.temporalLabel} · 有效自 {formatBeijing(fact.validAt)} · 失效于 {formatBeijing(fact.invalidAt)}
        {fact.fresh ? "" : " · 这是提交时记下的副本"}
      </p>
      <p className="mono">{fact.uuid}</p>
    </>
  );
}
