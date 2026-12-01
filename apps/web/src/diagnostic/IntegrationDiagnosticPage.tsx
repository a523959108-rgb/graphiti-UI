import { useCallback, useEffect, useRef, useState } from "react";
import {
  INTEGRATION_SAMPLE_SCENARIOS,
  INTEGRATION_SAMPLE_TARGET,
  isIntegrationSampleId,
  isSubmissionId,
  type DiagnosticCheck,
  type DiagnosticKind,
  type IntegrationDiagnosis,
  type IntegrationSampleId,
  type PublicReceipt,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { checkReceipt } from "../receipts";
import { Button, Feedback, StatusLabel, type StatusTone } from "../ui";
import { AcceptancePanel } from "./AcceptancePanel";
import "./diagnostic.css";

type Source = "sample" | "live";
type ConsoleMode = "sample" | "live" | null;

function scenarioFromLocation(): IntegrationSampleId {
  const requested = new URLSearchParams(window.location.search).get("scenario") ?? "";
  return isIntegrationSampleId(requested) ? requested : "ready";
}

function submissionFromLocation(): string {
  const query = new URLSearchParams(window.location.search).get("submission") ?? "";
  if (isSubmissionId(query)) return query.toLowerCase();
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash.startsWith("diagnostic/")) return "";
  const raw = decodeURIComponent(hash.slice("diagnostic/".length));
  return isSubmissionId(raw) ? raw.toLowerCase() : "";
}

export function IntegrationDiagnosticPage({
  consoleMode = null,
  groupId = "main",
  initialSubmissionId = null,
  submissionNonce = 0,
}: {
  consoleMode?: ConsoleMode;
  groupId?: string;
  initialSubmissionId?: string | null;
  submissionNonce?: number;
}) {
  const [source, setSource] = useState<Source>("sample");
  const [scenario, setScenario] = useState<IntegrationSampleId>(scenarioFromLocation);
  const [targetDraft, setTargetDraft] = useState(INTEGRATION_SAMPLE_TARGET);
  const targetRef = useRef(INTEGRATION_SAMPLE_TARGET);
  const [report, setReport] = useState<IntegrationDiagnosis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [submissionInput, setSubmissionInput] = useState(() =>
    initialSubmissionId && isSubmissionId(initialSubmissionId) ? initialSubmissionId.toLowerCase() : submissionFromLocation(),
  );
  const [receipt, setReceipt] = useState<PublicReceipt | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [resubmitted, setResubmitted] = useState(false);
  const lookupSeq = useRef(0);

  const lookup = useCallback(async (id: string) => {
    const seq = lookupSeq.current + 1;
    lookupSeq.current = seq;
    const normalized = id.trim().toLowerCase();
    if (!isSubmissionId(normalized)) {
      setReceipt(null);
      setResubmitted(false);
      setReceiptError("提交标识不合法。诊断不会创建新回执。");
      setReceiptBusy(false);
      return;
    }
    setReceiptBusy(true);
    setReceiptError(null);
    try {
      const result = await checkReceipt(normalized);
      if (lookupSeq.current !== seq) return;
      setReceipt(result.receipt);
      setResubmitted(result.resubmitted);
    } catch (caught) {
      if (lookupSeq.current !== seq) return;
      setReceipt(null);
      setResubmitted(false);
      setReceiptError(caught instanceof Error ? caught.message : "核对失败");
    } finally {
      if (lookupSeq.current === seq) setReceiptBusy(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    setCopied(false);
    setCopyNote(null);
    const body =
      source === "live"
        ? { source, targetBotId: targetRef.current, groupId }
        : { source, scenario, targetBotId: targetRef.current, groupId };
    void api<IntegrationDiagnosis>("/api/integration/diagnose", {
      method: "POST",
      body: JSON.stringify(body),
    })
      .then((next) => {
        if (!cancelled) setReport(next);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setReport(null);
          setError(caught instanceof Error ? caught.message : "诊断失败");
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, scenario, groupId, reloadKey]);

  useEffect(() => {
    if (!initialSubmissionId || !isSubmissionId(initialSubmissionId)) return;
    const id = initialSubmissionId.toLowerCase();
    setSubmissionInput(id);
    void lookup(id);
  }, [initialSubmissionId, submissionNonce, lookup]);

  useEffect(() => {
    const located = submissionFromLocation();
    if (!located || initialSubmissionId) return;
    void lookup(located);
  }, [initialSubmissionId, lookup]);

  function applyTarget(nextReload: boolean) {
    const next = targetDraft.trim() || INTEGRATION_SAMPLE_TARGET;
    setTargetDraft(next);
    if (next === targetRef.current && !nextReload) return;
    targetRef.current = next;
    setReloadKey((value) => value + 1);
  }

  async function copySummary() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.summary);
      setCopied(true);
      setCopyNote(null);
    } catch {
      setCopied(false);
      setCopyNote("浏览器没有写入剪贴板。下面的摘要可以手动复制。");
    }
  }

  const configuration = report ? configurationOf(report) : null;

  return (
    <section className="page diagnostic-page">
      <div className="page-head split">
        <div>
          <h2>集成诊断</h2>
          <p>
            分别查看 Graphiti 的 MCP 握手和只读查询，以及 Codync 的命令、握手、授权 Bot、工作目录、读取和派单能力。打开时使用样例。诊断只调用只读工具。
          </p>
        </div>
        <Button loading={busy} onClick={() => applyTarget(true)}>
          {busy ? "诊断中" : "重新诊断"}
        </Button>
      </div>

      <div className="diagnostic-status-row" aria-label="诊断来源">
        <StatusLabel tone={source === "sample" ? "warning" : "success"}>{source === "sample" ? "样例" : "本机"}</StatusLabel>
        <StatusLabel tone={consoleMode === "sample" ? "warning" : consoleMode === "live" ? "success" : "neutral"}>
          {consoleMode === "sample" ? "控制台样例" : consoleMode === "live" ? "控制台实时" : "控制台模式未知"}
        </StatusLabel>
        {configuration ? <StatusLabel tone={configuration.tone}>{configuration.text}</StatusLabel> : null}
      </div>
      <p className="hint">
        样例不连接 127.0.0.1:8765，也不启动 codync-host。本机探测才按当前配置做只读检查。找不到命令是未配置，命令在但握手失败是离线。控制台模式和诊断场景是两件事。
      </p>

      <div className="diagnostic-switch" role="radiogroup" aria-label="诊断场景">
        {INTEGRATION_SAMPLE_SCENARIOS.map((item) => {
          const selected = source === "sample" && scenario === item.id;
          return (
            <Button
              key={item.id}
              variant={selected ? "primary" : "secondary"}
              className="btn-sm"
              role="radio"
              aria-checked={selected}
              disabled={busy}
              onClick={() => {
                targetRef.current = targetDraft.trim() || INTEGRATION_SAMPLE_TARGET;
                setSource("sample");
                setScenario(item.id);
              }}
            >
              {item.label}
            </Button>
          );
        })}
        <Button
          variant={source === "live" ? "primary" : "secondary"}
          className="btn-sm"
          disabled={busy}
          aria-pressed={source === "live"}
          onClick={() => {
            targetRef.current = targetDraft.trim() || INTEGRATION_SAMPLE_TARGET;
            setSource("live");
          }}
        >
          本机探测
        </Button>
      </div>

      <label className="diagnostic-bot-field">
        目标 Bot
        <input
          value={targetDraft}
          aria-label="目标 Bot"
          onChange={(event) => setTargetDraft(event.target.value)}
          onBlur={() => applyTarget(false)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              applyTarget(true);
            }
          }}
        />
      </label>

      {busy && !report ? <Feedback tone="loading" title="正在做只读诊断" /> : null}
      {error ? (
        <Feedback tone="error" title="诊断失败" action={<Button variant="secondary" onClick={() => applyTarget(true)}>重新诊断</Button>}>
          {error}
        </Feedback>
      ) : null}

      {report ? (
        <>
          <div className={bannerClass(report.tone)} data-outcome={report.outcome} data-source={report.source} data-testid="diagnostic-outcome">
            <p>
              <strong>{report.outcomeLabel}</strong>
              <span className="diagnostic-meta">
                {report.checkedAtLabel} · 目标 Bot {report.targetBotId} · {report.sourceNote}
              </span>
            </p>
            <p>{report.nextStep}</p>
          </div>

          {report.accepted ? (
            <div className="diagnostic-layout">
              <article className="card">
                <h3>Graphiti</h3>
                <CheckRow item={report.graphiti.handshake} banner={report.nextStep} />
                <CheckRow item={report.graphiti.query} banner={report.nextStep} />
              </article>
              <article className="card">
                <h3>Codync</h3>
                <CheckRow item={report.codync.command} banner={report.nextStep} />
                <CheckRow item={report.codync.handshake} banner={report.nextStep} />
                <CheckRow item={report.codync.workingDirectory} banner={report.nextStep} />
                <CheckRow item={report.codync.read} banner={report.nextStep} />
                <CheckRow item={report.codync.dispatch} banner={report.nextStep} />
                <CheckRow item={report.codync.tasks} banner={report.nextStep} />
                {report.source === "live" ? (
                  <p className="hint">本机任务条数来自现有的已完成任务列表，只计目标 Bot，不读取线程正文。</p>
                ) : null}
              </article>
            </div>
          ) : (
            <Feedback tone="error" title="这次探测调用了不允许的工具">
              下面不展示通过条目。诊断没有继续。
            </Feedback>
          )}

          <article className="card stack">
            <h3>授权 Bot</h3>
            {report.codync.bots.length === 0 ? (
              <Feedback tone="empty" title="这次没有可展示的授权 Bot" />
            ) : (
              <div className="diagnostic-table-wrap">
                <table className="diagnostic-table">
                  <thead>
                    <tr>
                      <th>Bot</th>
                      <th>标识</th>
                      <th>工作目录</th>
                      <th>级别</th>
                      <th>读取</th>
                      <th>派单</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.codync.bots.map((bot) => (
                      <tr key={bot.botId} className={bot.target ? "is-target" : undefined}>
                        <td>
                          {bot.name}
                          {bot.target ? <span className="diagnostic-target-mark">目标</span> : null}
                        </td>
                        <td className="mono">{bot.botId}</td>
                        <td className="mono">{bot.folder || "无"}</td>
                        <td>{bot.level}</td>
                        <td>{bot.canRead ? "可以" : "不可以"}</td>
                        <td>{bot.canDispatch ? "可以" : "不可以"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="hint">
              本次工具：{report.toolsCalled.length ? report.toolsCalled.join("、") : "无"}。诊断不会派单，也不会写入。
            </p>
          </article>

          <article className="card stack">
            <div className="split">
              <h3>可复制摘要</h3>
              <Button variant="text" onClick={() => void copySummary()}>
                {copied ? "已复制" : "复制摘要"}
              </Button>
            </div>
            {copyNote ? <p className="hint">{copyNote}</p> : null}
            <pre className="diagnostic-summary" data-testid="diagnostic-summary">
              {report.summary}
            </pre>
          </article>
        </>
      ) : null}

      <AcceptancePanel
        diagnosticSource={report?.source === "live" ? "live" : "sample"}
        bots={(report?.codync.bots ?? []).map((bot) => ({ botId: bot.botId, name: bot.name, canRead: bot.canRead }))}
      />

      <article className="card stack diagnostic-receipt">
        <h3>核对已有提交</h3>
        <p className="hint">{consoleNote(consoleMode)}</p>
        <form
          className="diagnostic-receipt-form"
          onSubmit={(event) => {
            event.preventDefault();
            void lookup(submissionInput);
          }}
        >
          <label>
            提交标识
            <input
              className="mono"
              aria-label="提交标识"
              value={submissionInput}
              placeholder="已有的 submission UUID"
              onChange={(event) => setSubmissionInput(event.target.value)}
            />
          </label>
          <Button type="submit" variant="secondary" loading={receiptBusy}>
            {receiptBusy ? "正在核对" : "查一下是否已提交"}
          </Button>
        </form>
        {receiptError ? (
          <Feedback
            tone="error"
            title="核对失败"
            action={
              <Button variant="secondary" loading={receiptBusy} onClick={() => void lookup(submissionInput)}>
                {receiptBusy ? "正在核对" : "再查一次"}
              </Button>
            }
          >
            {receiptError} 这次没有重新提交，也没有创建任务。
          </Feedback>
        ) : null}
        {receipt ? (
          <div data-testid="receipt-status">
            <div className="diagnostic-status-row">
              <StatusLabel tone={receiptTone(receipt.status)}>{receipt.statusLabel}</StatusLabel>
              <StatusLabel tone={receipt.mode === "sample" ? "warning" : "success"}>
                {receipt.mode === "sample" ? "样例回执" : "实时回执"}
              </StatusLabel>
            </div>
            <p className="mono">提交标识 {receipt.submissionId}</p>
            <p>分组 {receipt.groupId}</p>
            <p>提交时间 {formatBeijing(receipt.submittedAt)}</p>
            <p>{receipt.episodeUuid ? "已对上片段。" : "还没有对上片段。"}</p>
            <p>{resubmitted ? "服务端标记了重新提交。这一页不会再发写入。" : "这次核对没有重新提交。"}</p>
          </div>
        ) : null}
      </article>
    </section>
  );
}

function CheckRow({ item, banner }: { item: DiagnosticCheck; banner: string }) {
  const extra = item.nextStep && item.nextStep !== banner ? item.nextStep : "";
  return (
    <div className="diagnostic-check">
      <div className="diagnostic-check-title">{item.title}</div>
      <div>
        <StatusLabel tone={toneForKind(item.kind)}>{item.label}</StatusLabel>
        <p className="diagnostic-detail">{item.detail}</p>
        {extra ? <p className="diagnostic-next">下一步：{extra}</p> : null}
      </div>
    </div>
  );
}

function configurationOf(report: IntegrationDiagnosis): { tone: StatusTone; text: string } | null {
  if (report.outcome === "unwired") return { tone: "warning", text: "尚未接线" };
  if (report.source === "sample") return null;
  if (report.codync.command.kind === "offline") return { tone: "danger", text: "未配置" };
  if (report.codync.handshake.kind === "offline" || report.graphiti.handshake.kind === "offline" || report.graphiti.query.kind === "offline") {
    return { tone: "danger", text: "离线" };
  }
  return null;
}

function toneForKind(kind: DiagnosticKind): StatusTone {
  if (kind === "ready") return "success";
  if (kind === "empty" || kind === "permission" || kind === "skipped") return "warning";
  if (kind === "credential" || kind === "offline" || kind === "failed" || kind === "violation") return "danger";
  return "neutral";
}

function receiptTone(status: PublicReceipt["status"]): StatusTone {
  if (status === "matched" || status === "queued") return "success";
  return "warning";
}

function bannerClass(tone: IntegrationDiagnosis["tone"]): string {
  if (tone === "ok") return "banner banner-green";
  if (tone === "warn") return "banner banner-amber";
  return "banner banner-danger";
}

function consoleNote(mode: ConsoleMode): string {
  if (mode === "sample") return "当前控制台是样例。核对只查本进程内存里的回执，不会连接 Graphiti。失败可以再查。不会写入，也不会创建任务。";
  if (mode === "live") return "当前控制台是实时。核对调用现有的只读回执接口，失败可以再查。不会写入，也不会创建任务。";
  return "还没有读到控制台模式。核对仍走服务端当前模式。失败可以再查。不会写入，也不会创建任务。";
}
