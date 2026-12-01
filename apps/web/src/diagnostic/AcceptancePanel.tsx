import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "../api";
import { Button, Feedback, StatusLabel, type StatusTone } from "../ui";
import {
  ACCEPTANCE_API,
  ACCEPTANCE_FIXTURES,
  acceptanceFixtureRequest,
  acceptanceLiveRequest,
  acceptanceWriteBlocker,
  type AcceptanceFixtureId,
  type AcceptancePayload,
  type AcceptanceReportView,
  type AcceptanceStepView,
} from "./acceptanceClient";

type Source = "fixture" | "live";
type Pending = "fixture" | "read" | "write";

export function AcceptancePanel({
  diagnosticSource,
  bots,
}: {
  diagnosticSource: "sample" | "live";
  bots: { botId: string; name: string; canRead: boolean }[];
}) {
  const [source, setSource] = useState<Source>("fixture");
  const [fixture, setFixture] = useState<AcceptanceFixtureId>("read-only");
  const [reloadKey, setReloadKey] = useState(0);
  const [result, setResult] = useState<AcceptancePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [botId, setBotId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const seq = useRef(0);
  const choices = diagnosticSource === "live" ? bots.filter((bot) => bot.canRead && bot.botId) : [];
  const blocker = acceptanceWriteBlocker({ botId, groupId, confirmed });

  const execute = useCallback(async (body: Record<string, string>, kind: Pending) => {
    const current = seq.current + 1;
    seq.current = current;
    setPending(kind);
    setError(null);
    setCopied(false);
    setCopyNote(null);
    try {
      const payload = await api<AcceptancePayload>(ACCEPTANCE_API, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (seq.current !== current) return;
      setResult(payload);
    } catch (caught) {
      if (seq.current !== current) return;
      setResult(null);
      setError(caught instanceof Error ? caught.message : "验收失败");
    } finally {
      if (seq.current === current) setPending(null);
    }
  }, []);

  useEffect(() => {
    if (source !== "fixture") return;
    void execute(acceptanceFixtureRequest(fixture), "fixture");
  }, [source, fixture, reloadKey, execute]);

  useEffect(() => {
    if (!choices.some((bot) => bot.botId === botId)) setBotId("");
  }, [choices, botId]);

  function chooseSource(next: Source) {
    if (next === source) return;
    seq.current += 1;
    setPending(null);
    setError(null);
    setCopied(false);
    setCopyNote(null);
    setResult(null);
    setSource(next);
  }

  async function copyReport() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.text);
      setCopied(true);
      setCopyNote(null);
    } catch {
      setCopied(false);
      setCopyNote("浏览器没有写入剪贴板。下面的报告可以手动复制。");
    }
  }

  function downloadReport() {
    if (!result) return;
    const blob = new Blob([result.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "codync-acceptance.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  function submitWrite(event: FormEvent) {
    event.preventDefault();
    const problem = acceptanceWriteBlocker({ botId, groupId, confirmed });
    if (problem) {
      setError(problem);
      return;
    }
    void execute(acceptanceLiveRequest({ mode: "write", targetBotId: botId.trim(), groupId: groupId.trim() }), "write");
  }

  const busy = pending !== null;

  return (
    <article className="card stack acceptance-panel" aria-labelledby="acceptance-title" aria-busy={busy || undefined} data-testid="acceptance-panel">
      <div className="acceptance-head">
        <div>
          <h3 id="acceptance-title">Codync 验收</h3>
          <p className="hint">
            默认只读，和本机验收命令是同一次检查。样例使用内置夹具，不连接服务。合成写入要另外确认，只能选择已经授权且可以读取的测试 Bot，分组不能是 main。上面的诊断仍然只做只读检查。
          </p>
        </div>
        {source === "fixture" ? (
          <Button loading={pending === "fixture"} onClick={() => setReloadKey((value) => value + 1)}>
            {pending === "fixture" ? "验收中" : "再跑一次"}
          </Button>
        ) : (
          <Button loading={pending === "read"} onClick={() => void execute(acceptanceLiveRequest({ mode: "read" }), "read")}>
            {pending === "read" ? "验收中" : "只读验收"}
          </Button>
        )}
      </div>

      <div className="diagnostic-status-row" aria-label="验收来源">
        <StatusLabel tone={source === "fixture" ? "warning" : "success"}>{source === "fixture" ? "样例" : "本机"}</StatusLabel>
        <StatusLabel tone={source === "fixture" && (fixture === "timeout" || fixture === "duplicate") ? "warning" : "neutral"}>
          {source === "fixture" && (fixture === "timeout" || fixture === "duplicate") ? "样例写入" : "只读"}
        </StatusLabel>
      </div>

      <div
        className="acceptance-switch"
        role="radiogroup"
        aria-label="验收来源"
        onKeyDown={(event) => moveChoice(event, ["fixture", "live"], source, (next) => chooseSource(next as Source))}
      >
        <Button
          variant={source === "fixture" ? "primary" : "secondary"}
          className="btn-sm"
          role="radio"
          aria-checked={source === "fixture"}
          tabIndex={source === "fixture" ? 0 : -1}
          data-choice="fixture"
          disabled={busy}
          onClick={() => chooseSource("fixture")}
        >
          样例
        </Button>
        <Button
          variant={source === "live" ? "primary" : "secondary"}
          className="btn-sm"
          role="radio"
          aria-checked={source === "live"}
          tabIndex={source === "live" ? 0 : -1}
          data-choice="live"
          disabled={busy}
          onClick={() => chooseSource("live")}
        >
          本机
        </Button>
      </div>

      {source === "fixture" ? (
        <div
          className="acceptance-switch"
          role="radiogroup"
          aria-label="验收夹具"
          onKeyDown={(event) =>
            moveChoice(event, ACCEPTANCE_FIXTURES.map((item) => item.id), fixture, (next) => setFixture(next as AcceptanceFixtureId))
          }
        >
          {ACCEPTANCE_FIXTURES.map((item) => {
            const selected = fixture === item.id;
            return (
              <Button
                key={item.id}
                variant={selected ? "primary" : "secondary"}
                className="btn-sm"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                data-choice={item.id}
                disabled={busy}
                onClick={() => setFixture(item.id)}
              >
                {item.label}
              </Button>
            );
          })}
        </div>
      ) : (
        <form className="acceptance-form" aria-label="合成写入" onSubmit={submitWrite}>
          <p className="hint acceptance-form-note">
            只读验收不会写入。下面这条单独的动作才会把一条合成结论送进现有回写，并再提交一次，确认回执还在且没有重新写入。不会派单。
          </p>
          <label>
            测试 Bot
            <select aria-label="测试 Bot" value={botId} disabled={busy} onChange={(event) => setBotId(event.target.value)}>
              <option value="">{choices.length === 0 ? "没有可选择的测试 Bot" : "选择可以读取的测试 Bot"}</option>
              {choices.map((bot) => (
                <option key={bot.botId} value={bot.botId}>
                  {bot.name}（{bot.botId}）
                </option>
              ))}
            </select>
          </label>
          <label>
            独立测试分组
            <input
              aria-label="独立测试分组"
              aria-invalid={groupId.trim() === "main" ? true : undefined}
              aria-describedby="acceptance-group-hint"
              value={groupId}
              placeholder="例如 accept-codync"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setGroupId(event.target.value)}
            />
          </label>
          <p id="acceptance-group-hint" className="hint acceptance-form-note">
            {choices.length === 0
              ? "先在上方做本机探测。只有本机诊断里可以读取的 Bot 能选。样例里的 Bot 不能用来写入。分组不能是 main。"
              : "分组不能是 main。服务端会再核对这个 Bot 是否已授权。"}
          </p>
          <label className="acceptance-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>我确认向这个独立测试分组写入一条合成结论。不会派单。</span>
          </label>
          <div className="acceptance-submit">
            <Button type="submit" variant="secondary" disabled={Boolean(blocker)} loading={pending === "write"}>
              {pending === "write" ? "写入中" : "写入合成结论"}
            </Button>
          </div>
        </form>
      )}

      {pending && !result ? <Feedback tone="loading" title="正在跑验收" /> : null}
      {error ? (
        <Feedback
          tone="error"
          title="验收没有完成"
          action={
            source === "fixture" ? (
              <Button variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>
                再跑一次
              </Button>
            ) : null
          }
        >
          {error}
        </Feedback>
      ) : null}
      {source === "live" && !result && !error && !pending ? (
        <Feedback tone="empty" title="还没有本机验收">
          点「只读验收」才会连接当前配置。样例结果不会被说成本机。
        </Feedback>
      ) : null}

      {result ? <AcceptanceResult payload={result} copied={copied} copyNote={copyNote} onCopy={() => void copyReport()} onDownload={downloadReport} /> : null}
    </article>
  );
}

function AcceptanceResult({
  payload,
  copied,
  copyNote,
  onCopy,
  onDownload,
}: {
  payload: AcceptancePayload;
  copied: boolean;
  copyNote: string | null;
  onCopy: () => void;
  onDownload: () => void;
}) {
  const report = payload.report;
  return (
    <div data-testid="acceptance-outcome" data-outcome={report.outcome} data-source={report.source} data-mode={report.mode}>
      <div className="diagnostic-status-row">
        <StatusLabel tone={report.source === "fixture" ? "warning" : "success"}>{report.source === "fixture" ? "样例" : "本机"}</StatusLabel>
        <StatusLabel tone={report.mode === "write" ? "warning" : "neutral"}>{report.mode === "write" ? "写入" : "只读"}</StatusLabel>
        <StatusLabel tone={outcomeTone(report)}>{report.outcomeLabel}</StatusLabel>
      </div>
      <p>{report.summary}</p>
      {report.source === "fixture" ? <p className="hint">这条是样例，没有连接本机服务。</p> : null}
      <ol className="acceptance-steps" aria-label="验收步骤" data-testid="acceptance-steps">
        {report.steps.map((step, index) => (
          <li key={step.id} className="acceptance-step" data-status={step.status}>
            <div className="acceptance-step-title">
              {index + 1}. {step.title}
            </div>
            <div>
              <StatusLabel tone={stepTone(step)}>{step.label}</StatusLabel>
              <p className="acceptance-detail">{step.detail}</p>
            </div>
          </li>
        ))}
      </ol>
      {report.write ? (
        <p className="hint" data-testid="acceptance-write">
          回执{report.write.receiptFound ? "已找到" : "没有找到"}
          {report.write.receiptStatus ? `，状态 ${receiptLabel(report.write.receiptStatus)}` : ""}
          。新写入 {report.write.writerCalls} 次。
          {report.write.duplicate && !report.write.resubmitted ? "重复提交返回已有回执，没有重新写入。" : ""}
        </p>
      ) : null}
      <div className="acceptance-head">
        <h4>脱敏报告</h4>
        <div className="acceptance-actions">
          <Button variant="text" onClick={onCopy}>
            {copied ? "已复制" : "复制报告"}
          </Button>
          <Button variant="secondary" onClick={onDownload}>
            下载报告
          </Button>
        </div>
      </div>
      {copyNote ? <p className="hint">{copyNote}</p> : null}
      <pre className="diagnostic-summary" data-testid="acceptance-report">
        {payload.text}
      </pre>
    </div>
  );
}

function moveChoice(event: KeyboardEvent<HTMLDivElement>, values: readonly string[], current: string, choose: (value: string) => void) {
  const offset = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!offset) return;
  event.preventDefault();
  const index = values.indexOf(current);
  const next = values[(index + offset + values.length) % values.length];
  if (!next) return;
  choose(next);
  const target = event.currentTarget.querySelector<HTMLButtonElement>(`[data-choice="${CSS.escape(next)}"]`);
  target?.focus();
}

function stepTone(step: AcceptanceStepView): StatusTone {
  if (step.status === "pass") return "success";
  if (step.status === "fail") return "danger";
  return "warning";
}

function outcomeTone(report: AcceptanceReportView): StatusTone {
  if (!report.ok) return "danger";
  if (report.outcome === "ready" || report.outcome === "read-only" || report.outcome === "duplicate") return "success";
  return "warning";
}

function receiptLabel(status: string): string {
  if (status === "matched") return "已找到对应片段";
  if (status === "queued") return "已排队";
  if (status === "unconfirmed") return "暂未确认";
  return status;
}
