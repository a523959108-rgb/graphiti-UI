import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { formatBeijing } from "../format";
import { Button, Feedback, StatusLabel } from "../ui";
import {
  EMPTY_LOG_FILTERS,
  applyLogLoad,
  describeExternalLog,
  externalExportText,
  filterOperationLogs,
  logDownloadName,
  logFiltersActive,
  operationActions,
  operationExportText,
  presentLogText,
  type LogFilters,
  type LogResponse,
} from "./logsView";
import "./logs.css";

function saveTextFile(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function LogsPage() {
  const [data, setData] = useState<LogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [auto, setAuto] = useState(false);
  const [filters, setFilters] = useState<LogFilters>(EMPTY_LOG_FILTERS);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const operationPreview = useRef<HTMLDetailsElement>(null);
  const externalPreview = useRef<HTMLDetailsElement>(null);
  const requestId = useRef(0);

  const load = useCallback(async (source: "manual" | "auto" | "first") => {
    const id = ++requestId.current;
    if (source !== "auto") setRefreshing(true);
    try {
      const next = await api<LogResponse>("/api/logs");
      if (id !== requestId.current) return;
      setData((current) => applyLogLoad(current, { ok: true, data: next }));
      setLoadedAt(new Date().toISOString());
      setError(null);
    } catch (caught) {
      if (id !== requestId.current) return;
      setError(caught instanceof Error ? caught.message : "读日志失败");
      setData((current) => applyLogLoad(current, { ok: false }));
    } finally {
      if (id === requestId.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load("first");
  }, [load]);

  useEffect(() => {
    if (!auto) return;
    const timer = window.setInterval(() => void load("auto"), 5000);
    return () => window.clearInterval(timer);
  }, [auto, load]);

  const entries = data?.entries ?? [];
  const filtered = useMemo(() => filterOperationLogs(entries, filters, formatBeijing), [entries, filters]);
  const actions = useMemo(() => {
    const known = operationActions(entries);
    if (filters.action && !known.includes(filters.action)) return [filters.action, ...known];
    return known;
  }, [entries, filters.action]);
  const operationText = useMemo(() => operationExportText(filtered, formatBeijing), [filtered]);
  const external = data ? describeExternalLog(data.file) : null;
  const externalText = data ? externalExportText(data.file) : "";
  const filtering = logFiltersActive(filters);

  async function copyText(text: string, label: string, kind: "operations" | "external") {
    const clipboard = navigator.clipboard;
    const reveal = () => {
      const node = kind === "operations" ? operationPreview.current : externalPreview.current;
      if (node) node.open = true;
      setNotice(`剪贴板不可用。${label}已展开在下面，可以全选复制。`);
    };
    if (!clipboard) {
      reveal();
      return;
    }
    try {
      await clipboard.writeText(text);
      setNotice(`已复制${label}。`);
    } catch {
      reveal();
    }
  }

  function patch(partial: Partial<LogFilters>) {
    setFilters((current) => ({ ...current, ...partial }));
    setNotice(null);
  }

  return (
    <section className="page logs-page">
      <div className="page-head split">
        <div>
          <h2>日志</h2>
          <p>
            操作记录和外部日志分开看。两边都先脱敏：密钥、令牌和 .env 赋值会显示成「已隐藏」。界面上的占位符就是脱敏结果，不是原文。复制和下载只带走当前这一块，不带本机完整路径。
          </p>
        </div>
        <div className="button-row">
          <label className="check">
            <input
              type="checkbox"
              checked={auto}
              onChange={(event) => setAuto(event.target.checked)}
            />
            自动刷新
          </label>
          {auto ? <StatusLabel tone="neutral">每 5 秒，筛选保留</StatusLabel> : null}
          <Button variant="secondary" loading={refreshing} onClick={() => void load("manual")}>
            刷新
          </Button>
        </div>
      </div>
      {loadedAt ? <p className="hint logs-scope">上次读取 {formatBeijing(loadedAt)}</p> : null}

      {loading && !data ? <Feedback tone="loading" title="正在读取日志" /> : null}
      {!loading && error && !data ? (
        <Feedback
          tone="error"
          title="日志没有读出来"
          action={
            <Button variant="secondary" onClick={() => void load("manual")}>
              再试一次
            </Button>
          }
        >
          {error}。还没有可保留的记录。
        </Feedback>
      ) : null}
      {error && data ? (
        <Feedback tone="error" title="这次没有刷新成功">
          {error}。已保留上次读到的操作记录和外部日志，筛选也还在。
        </Feedback>
      ) : null}

      {data && external ? (
        <>
          <section className="logs-block" aria-label="操作记录">
            <h3 className="ui-section-title">操作记录</h3>
            <div className="logs-filters">
              <label>
                关键字
                <input
                  value={filters.keyword}
                  autoComplete="off"
                  placeholder="时间、动作或摘要"
                  onChange={(event) => patch({ keyword: event.target.value })}
                />
              </label>
              <label>
                动作
                <select value={filters.action} onChange={(event) => patch({ action: event.target.value })}>
                  <option value="">全部动作</option>
                  {actions.map((action) => (
                    <option key={action} value={action}>
                      {action}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                结果
                <select
                  value={filters.outcome}
                  onChange={(event) => patch({ outcome: event.target.value as LogFilters["outcome"] })}
                >
                  <option value="all">全部</option>
                  <option value="ok">成功</option>
                  <option value="fail">失败</option>
                </select>
              </label>
              <div className="logs-filter-actions">
                {filtering ? <StatusLabel tone="warning">筛选中</StatusLabel> : null}
                <Button
                  variant="text"
                  disabled={!filtering}
                  onClick={() => {
                    setFilters(EMPTY_LOG_FILTERS);
                    setNotice(null);
                  }}
                >
                  清除筛选
                </Button>
              </div>
            </div>
            <p className="logs-count" role="status">
              命中 {filtered.length} 条，共 {entries.length} 条
            </p>
            <p className="hint logs-scope">复制和下载的范围是当前筛选的操作记录，已脱敏，不含外部日志和本机路径。</p>
            <div className="button-row logs-actions">
              <Button onClick={() => void copyText(operationText, "当前筛选", "operations")}>复制当前筛选</Button>
              <Button
                variant="secondary"
                onClick={() => {
                  saveTextFile(logDownloadName("operations"), operationText);
                  setNotice("已下载当前筛选。");
                }}
              >
                下载当前筛选
              </Button>
            </div>
            {entries.length === 0 ? (
              <Feedback tone="empty" title="还没有操作记录">
                本控制台随后的操作会出现在这里。
              </Feedback>
            ) : null}
            {entries.length > 0 && filtered.length === 0 ? (
              <Feedback
                tone="empty"
                title="没有命中的操作记录"
                action={
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setFilters(EMPTY_LOG_FILTERS);
                      setNotice(null);
                    }}
                  >
                    清除筛选
                  </Button>
                }
              >
                换一个关键字、动作或结果。已加载的记录还在，只是被筛掉了。
              </Feedback>
            ) : null}
            {filtered.length > 0 ? (
              <div className="logs-table-wrap">
                <table className="logs-table">
                  <caption className="logs-caption">操作记录</caption>
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>动作</th>
                      <th>结果</th>
                      <th>摘要</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((entry) => (
                      <tr key={entry.id}>
                        <td className="logs-time">{formatBeijing(entry.at)}</td>
                        <td>{presentLogText(entry.action)}</td>
                        <td>
                          <StatusLabel tone={entry.ok ? "success" : "danger"}>{entry.ok ? "成功" : "失败"}</StatusLabel>
                        </td>
                        <td className="logs-summary">{presentLogText(entry.summary)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <details ref={operationPreview}>
              <summary>查看将复制的操作记录</summary>
              <textarea className="logs-export" readOnly spellCheck={false} aria-label="当前筛选的脱敏文本" value={operationText} />
            </details>
          </section>

          <section className="logs-external" aria-label="外部日志">
            <h3 className="ui-section-title">外部日志</h3>
            <div className="logs-status-row">
              <StatusLabel tone={external.tone}>{external.statusLabel}</StatusLabel>
              <p className="hint logs-scope">{external.scopeNote}</p>
            </div>
            {external.status === "missing" ? (
              <Feedback tone="empty" title="没有配置外部日志">
                设置里的路径为空时，这里不读文件。浏览器也不会自己去打开本机日志。
              </Feedback>
            ) : null}
            {external.status === "failed" ? (
              <Feedback tone="unreadable" title="外部日志没有读出来">
                {external.error}
              </Feedback>
            ) : null}
            {external.status === "ready" ? (
              <pre className="logs-tail">{external.body || "尾段是空的。"}</pre>
            ) : null}
            <p className="hint logs-scope">这一段导出只含外部日志尾段，不含上面的操作记录，也不含本机完整路径。</p>
            <div className="button-row logs-actions">
              <Button variant="secondary" onClick={() => void copyText(externalText, "外部日志尾段", "external")}>
                复制外部日志尾段
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  saveTextFile(logDownloadName("external"), externalText);
                  setNotice("已下载外部日志尾段。");
                }}
              >
                下载外部日志尾段
              </Button>
            </div>
            <details ref={externalPreview}>
              <summary>查看将复制的外部日志</summary>
              <textarea className="logs-export" readOnly spellCheck={false} aria-label="外部日志尾段的脱敏文本" value={externalText} />
            </details>
          </section>

          {notice ? <p className="hint">{notice}</p> : null}
        </>
      ) : null}
    </section>
  );
}
