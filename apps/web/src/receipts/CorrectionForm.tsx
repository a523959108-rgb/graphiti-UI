import { useMemo, useState } from "react";
import { buildCorrectionDraft } from "@graphiti-ui/domain";
import type { PublicReceipt } from "@graphiti-ui/domain";
import { submitMemory } from "./receiptClient";

export interface CorrectionTarget {
  uuid: string;
  name: string;
  fact: string;
  groupId: string;
  source?: string;
  sourceDescription?: string;
  validAt?: string | null;
  invalidAt?: string | null;
}

export function CorrectionLaunchButton({ onLaunch }: { onLaunch: () => void }) {
  return (
    <button type="button" className="btn btn-ghost" onClick={onLaunch}>
      发起更正
    </button>
  );
}

export function CorrectionForm({
  target,
  onSubmitted,
  onCancel,
}: {
  target: CorrectionTarget;
  onSubmitted?: (receipt: PublicReceipt | null, outcome: "queued" | "unconfirmed") => void;
  onCancel?: () => void;
}) {
  const prepared = useMemo(() => {
    try {
      return {
        draft: buildCorrectionDraft({
          uuid: target.uuid,
          name: target.name,
          fact: target.fact,
          groupId: target.groupId,
          source: target.source,
          sourceDescription: target.sourceDescription,
          validAt: target.validAt,
          invalidAt: target.invalidAt,
        }),
        error: null as string | null,
      };
    } catch (caught) {
      return { draft: null, error: caught instanceof Error ? caught.message : "无法发起更正" };
    }
  }, [target.uuid, target.name, target.fact, target.groupId, target.source, target.sourceDescription, target.validAt, target.invalidAt]);

  if (!prepared.draft) return <div className="banner banner-danger">{prepared.error}</div>;
  return (
    <CorrectionEditor
      key={prepared.draft.original.uuid}
      draft={prepared.draft}
      onSubmitted={onSubmitted}
      onCancel={onCancel}
    />
  );
}

function CorrectionEditor({
  draft,
  onSubmitted,
  onCancel,
}: {
  draft: ReturnType<typeof buildCorrectionDraft>;
  onSubmitted?: (receipt: PublicReceipt | null, outcome: "queued" | "unconfirmed") => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(draft.name);
  const [body, setBody] = useState(draft.body);
  const [source, setSource] = useState(draft.source);
  const [sourceDescription, setSourceDescription] = useState(draft.sourceDescription);
  const [groupId, setGroupId] = useState(draft.groupId);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    setMessage(null);
    setUnconfirmed(false);
    try {
      const result = await submitMemory({
        name,
        body,
        groupId,
        source,
        sourceDescription,
        correction: draft.original,
      });
      setMessage(result.message);
      setUnconfirmed(result.outcome === "unconfirmed");
      onSubmitted?.(result.receipt, result.outcome);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "更正提交失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="card stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3>更正这条事实</h3>
      <p className="hint">编辑后通过 add_memory 再提交一条记忆。不会删除或覆盖原来的事实。</p>
      <div className="card">
        <h3>原事实</h3>
        <p>{draft.original.fact}</p>
        <p className="meta">
          分组 {draft.original.groupId} · 来源 {draft.original.source}
          {draft.original.sourceDescription ? ` · ${draft.original.sourceDescription}` : " · 无来源说明"}
        </p>
      </div>
      <label>
        名称
        <input value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>
        更正后的内容
        <textarea rows={6} value={body} onChange={(event) => setBody(event.target.value)} />
      </label>
      <div className="form-grid">
        <label>
          来源类型
          <select value={source} onChange={(event) => setSource(event.target.value as typeof source)}>
            <option value="text">text 普通文本</option>
            <option value="message">message 对话</option>
            <option value="json">json 结构化文本</option>
          </select>
        </label>
        <label>
          来源说明
          <input value={sourceDescription} onChange={(event) => setSourceDescription(event.target.value)} />
        </label>
        <label>
          group_id
          <input value={groupId} onChange={(event) => setGroupId(event.target.value)} />
        </label>
      </div>
      <div className="button-row end">
        {onCancel ? (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            取消
          </button>
        ) : null}
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "提交中" : "提交更正"}
        </button>
      </div>
      {message ? <div className={unconfirmed ? "banner banner-amber" : "banner banner-green"}>{message}</div> : null}
      {unconfirmed ? <p className="hint">请使用「查一下是否已提交」。这一次超时不会自动重新提交。</p> : null}
      {error ? <div className="banner banner-danger">{error}</div> : null}
    </form>
  );
}
