import { useEffect, useState } from "react";
import type { PublicReceipt } from "@graphiti-ui/domain";
import { formatBeijing } from "../format";
import { ComparisonView } from "./ComparisonView";
import { checkReceipt, loadReceipts } from "./receiptClient";

export function ReceiptPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [receipts, setReceipts] = useState<PublicReceipt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadReceipts()
      .then((items) => {
        if (!cancelled) {
          setReceipts(items);
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "回执加载失败");
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  async function check(submissionId: string) {
    setBusyId(submissionId);
    setError(null);
    try {
      const result = await checkReceipt(submissionId);
      setReceipts((current) => current.map((item) => (item.submissionId === submissionId ? result.receipt : item)));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "核对失败");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="stack">
      <div className="split">
        <h3>写入回执</h3>
        <p className="hint">本地记录。超时后用「查一下是否已提交」核对，不会自动重新提交。</p>
      </div>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {receipts.length === 0 ? <p className="hint">还没有本地回执。</p> : null}
      <div className="results">
        {receipts.map((receipt) => (
          <article key={receipt.submissionId} className="result">
            <div className="split">
              <h3>{receipt.name}</h3>
              <span className={pillClass(receipt.status)}>{receipt.statusLabel}</span>
            </div>
            <p className="meta">
              {receipt.kind === "correction" ? "更正" : "写入"}
              {receipt.mode === "sample" ? " · 样例" : ""}
              {" · 分组 "}
              {receipt.groupId}
              {" · "}
              {formatBeijing(receipt.submittedAt)}
            </p>
            <p className="mono">{receipt.submissionId}</p>
            {receipt.bodyExcerpt ? <p>{receipt.bodyExcerpt}</p> : null}
            <div className="button-row">
              {receipt.status !== "matched" ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busyId === receipt.submissionId}
                  onClick={() => void check(receipt.submissionId)}
                >
                  {busyId === receipt.submissionId ? "正在核对" : "查一下是否已提交"}
                </button>
              ) : null}
              <button type="button" className="btn btn-ghost" onClick={() => setOpenId(receipt.submissionId)}>
                并排对照
              </button>
            </div>
            {openId === receipt.submissionId ? (
              <ComparisonView submissionId={receipt.submissionId} onChecked={(next) => {
                setReceipts((current) => current.map((item) => (item.submissionId === next.submissionId ? next : item)));
              }} />
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}

function pillClass(status: PublicReceipt["status"]): string {
  if (status === "matched") return "pill pill-ok";
  if (status === "unconfirmed") return "pill pill-amber";
  return "pill";
}
