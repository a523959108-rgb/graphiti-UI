import { useEffect, useState } from "react";
import type { Settings } from "@graphiti-ui/domain";
import { beijingInputToIso, formatBeijing, nowBeijingInput } from "../format";
import type { GraphIntent } from "../intent";
import { ReceiptHistory, submitMemory } from "../receipts";
import { Button } from "../ui";

export function WritePage({
  settings,
  liveConnected,
  onOpenGraph,
  onOpenDiagnostic,
  onOpenTask,
}: {
  settings: Settings | null;
  liveConnected: boolean;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
  onOpenDiagnostic?: (submissionId: string) => void;
  onOpenTask?: (botId: string, taskId: string, groupId: string) => void;
}) {
  const sample = settings?.mode === "sample";
  const disconnected = !sample && !liveConnected;
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [source, setSource] = useState("text");
  const [sourceDescription, setSourceDescription] = useState("graphiti-console");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
  const [referenceTimeInput, setReferenceTimeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receiptKey, setReceiptKey] = useState(0);

  useEffect(() => {
    const next = settings?.groupId;
    if (!next) return;
    setGroupId((current) => (current === "main" ? next : current));
  }, [settings?.groupId]);

  const parsedReferenceTime = referenceTimeInput.trim() ? beijingInputToIso(referenceTimeInput) : "";

  async function submit() {
    setError(null);
    setMessage(null);
    setUnconfirmed(false);
    setPendingId(null);
    if (!name.trim()) {
      setError("名称不能是空的");
      return;
    }
    if (!body.trim()) {
      setError("内容不能是空的");
      return;
    }
    if (source === "json") {
      try {
        JSON.parse(body);
      } catch {
        setError("来源类型为 json 时，内容必须先能被 JSON.parse 解析");
        return;
      }
    }
    if (referenceTimeInput.trim() && !parsedReferenceTime) {
      setError("事件发生时间格式不合法，请重新选择或输入 ISO-8601 时间");
      return;
    }

    setBusy(true);
    try {
      const result = await submitMemory({
        name: name.trim(),
        body,
        source,
        sourceDescription,
        groupId: groupId.trim() || settings?.groupId || "main",
        ...(parsedReferenceTime ? { referenceTime: parsedReferenceTime } : {}),
      });
      setMessage(result.message);
      setUnconfirmed(result.outcome === "unconfirmed");
      setPendingId(result.outcome === "unconfirmed" ? result.receipt?.submissionId ?? null : null);
      setReceiptKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "写入失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <div className="page-head">
        <h2>写入</h2>
        <p>
          {sample
            ? "当前是样例模式。这条记忆只留在本进程内存里，不会写入 Graphiti。"
            : disconnected
              ? "实时模式还没有连上 Graphiti。写入已禁用，不会把这条记忆改存到样例里。"
              : "调用已有 MCP 的 add_memory。服务端先入队，再在后台抽取实体和关系，所以不会立刻出现在搜索里。"}
        </p>
      </div>
      <form
        className="card stack write-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label>
          名称
          <input value={name} placeholder="例如：今日备忘" onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          内容
          <textarea
            rows={7}
            value={body}
            placeholder={
              source === "json" ? '例如：{"topic": "回环校验", "status": "已启用"}' : "用完整的句子写下要记住的事实。"
            }
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <div className="form-grid">
          <label>
            来源类型
            <select value={source} onChange={(event) => setSource(event.target.value)}>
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
        <div className="reference-time-row">
          <label className="reference-time-input">
            <span>事件发生时间（可选 · 北京时间 Asia/Shanghai）</span>
            <input
              type="datetime-local"
              aria-label="事件发生时间"
              value={referenceTimeInput}
              onChange={(event) => setReferenceTimeInput(event.target.value)}
            />
          </label>
          <div className="button-row reference-time-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setReferenceTimeInput(nowBeijingInput())}
            >
              填入当前北京时间
            </button>
            {referenceTimeInput ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReferenceTimeInput("")}>
                清除时间
              </button>
            ) : null}
          </div>
          <p className="hint reference-time-hint">
            {parsedReferenceTime
              ? `提交时将附带 referenceTime：${parsedReferenceTime}（${formatBeijing(parsedReferenceTime)}）`
              : "留空则提交时不传 referenceTime / reference_time 字段，由服务端按默认时间处理。"}
          </p>
        </div>
        <div className="button-row end">
          <button className="btn" type="submit" disabled={busy || disconnected}>
            {busy ? "提交中…" : sample ? "写入样例" : "写入"}
          </button>
        </div>
      </form>
      {message ? (
        <div className={unconfirmed ? "banner banner-amber banner-action" : "banner banner-green banner-action"}>
          <p>{message}</p>
          {unconfirmed ? (
            <>
              <span className="hint">请在下方「回执历史」点击「查一下是否已提交」，不要重复提交。</span>
              {onOpenDiagnostic ? (
                <Button variant="secondary" onClick={() => onOpenDiagnostic(pendingId ?? "")}>
                  到集成诊断核对
                </Button>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                onOpenGraph({
                  kind: "search",
                  query: name.trim(),
                  highlight: null,
                  groupId: groupId.trim() || settings?.groupId || "main",
                })
              }
            >
              用该名称刷新图谱
            </button>
          )}
        </div>
      ) : null}
      {error ? <div className="banner banner-danger">{error}</div> : null}
      <ReceiptHistory settings={settings} refreshKey={receiptKey} onOpenGraph={onOpenGraph} onOpenTask={onOpenTask} />
    </section>
  );
}
