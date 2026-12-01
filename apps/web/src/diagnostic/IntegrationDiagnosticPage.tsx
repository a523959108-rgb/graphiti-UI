import { useEffect, useState } from "react";
import {
  INTEGRATION_SAMPLE_SCENARIOS,
  INTEGRATION_SAMPLE_TARGET,
  isIntegrationSampleId,
  type DiagnosticCheck,
  type IntegrationDiagnosis,
  type IntegrationSampleId,
} from "@graphiti-ui/domain";
import { api } from "../api";
import "./diagnostic.css";

type Source = "sample" | "live";

/**
 * Graphiti 与 Codync 的本机集成诊断。
 * 公共导航留给最终集成者，本组件由 diagnostic.html 单独打开。
 */
function scenarioFromLocation(): IntegrationSampleId {
  const requested = new URLSearchParams(window.location.search).get("scenario") ?? "";
  return isIntegrationSampleId(requested) ? requested : "ready";
}

export function IntegrationDiagnosticPage() {
  const [source, setSource] = useState<Source>("sample");
  const [scenario, setScenario] = useState<IntegrationSampleId>(scenarioFromLocation);
  const [report, setReport] = useState<IntegrationDiagnosis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    setCopied(false);
    setCopyNote(null);
    const body =
      source === "live"
        ? { source, targetBotId: INTEGRATION_SAMPLE_TARGET, groupId: "main" }
        : { source, scenario, targetBotId: INTEGRATION_SAMPLE_TARGET, groupId: "main" };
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
  }, [source, scenario, reloadKey]);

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

  return (
    <section className="page diagnostic-page">
      <div className="page-head split">
        <div>
          <h2>集成诊断</h2>
          <p>
            分别查看 Graphiti 的 MCP 握手和只读查询，以及 Codync 的本机 stdio 命令、MCP 握手、授权 Bot、工作目录、读取和派单能力。诊断只调用只读工具。
          </p>
        </div>
        <button className="btn" type="button" disabled={busy} onClick={() => setReloadKey((value) => value + 1)}>
          {busy ? "诊断中" : "重新诊断"}
        </button>
      </div>

      <div className="banner banner-amber">
        这一页还没有放进左侧导航。样例结果来自内存中的模拟探测，不会连接 127.0.0.1:8765，也不会启动 codync-host。页面和可复制摘要只显示脱敏后的内容。
      </div>

      <div className="diagnostic-switch" role="radiogroup" aria-label="诊断场景">
        {INTEGRATION_SAMPLE_SCENARIOS.map((item) => {
          const selected = source === "sample" && scenario === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={selected ? "btn btn-sm" : "btn btn-sm btn-ghost"}
              disabled={busy}
              onClick={() => {
                setSource("sample");
                setScenario(item.id);
              }}
            >
              {item.label}
            </button>
          );
        })}
        <button
          type="button"
          className={source === "live" ? "btn btn-sm" : "btn btn-sm btn-ghost"}
          disabled={busy}
          aria-pressed={source === "live"}
          onClick={() => setSource("live")}
        >
          本机探测
        </button>
      </div>

      {error ? <div className="banner banner-danger">{error}</div> : null}

      {report ? (
        <>
          <div
            className={report.tone === "ok" ? "banner banner-green" : report.tone === "warn" ? "banner banner-amber" : "banner banner-danger"}
            data-outcome={report.outcome}
            data-testid="diagnostic-outcome"
          >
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
              </article>
            </div>
          ) : (
            <div className="banner banner-danger">这次探测调用了不允许的工具，下面不展示通过条目。</div>
          )}

          <article className="card stack">
            <h3>授权 Bot</h3>
            {report.codync.bots.length === 0 ? (
              <p className="hint">这次没有可展示的授权 Bot。</p>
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
                          {bot.target ? <span className="diagnostic-target">目标</span> : null}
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
              本次工具：{report.toolsCalled.length ? report.toolsCalled.join("、") : "无"}。诊断不会调用 thread_launch 或 add_memory。
            </p>
          </article>

          <article className="card stack">
            <div className="split">
              <h3>可复制摘要</h3>
              <button className="btn btn-sm btn-ghost" type="button" onClick={() => void copySummary()}>
                {copied ? "已复制" : "复制摘要"}
              </button>
            </div>
            {copyNote ? <p className="hint">{copyNote}</p> : null}
            <pre className="diagnostic-summary" data-testid="diagnostic-summary">
              {report.summary}
            </pre>
          </article>
        </>
      ) : null}
    </section>
  );
}

function CheckRow({ item, banner }: { item: DiagnosticCheck; banner: string }) {
  const extra = item.nextStep && item.nextStep !== banner ? item.nextStep : "";
  return (
    <div className="diagnostic-check">
      <div className="diagnostic-check-title">{item.title}</div>
      <div>
        <span className={`diagnostic-kind diagnostic-kind-${item.kind}`}>{item.label}</span>
        <p className="diagnostic-detail">{item.detail}</p>
        {extra ? <p className="diagnostic-next">下一步：{extra}</p> : null}
      </div>
    </div>
  );
}
