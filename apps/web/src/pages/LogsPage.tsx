import { useEffect, useState } from "react";
import { api } from "../api";
import { formatBeijing } from "../format";

interface LogEntry {
  id: number;
  at: string;
  action: string;
  ok: boolean;
  summary: string;
}

interface LogResponse {
  entries: LogEntry[];
  file: { path: string; text: string; error: string | null };
}

export function LogsPage() {
  const [data, setData] = useState<LogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);

  async function load() {
    try {
      setData(await api<LogResponse>("/api/logs"));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "读日志失败");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!auto) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [auto]);

  const lines = [
    ...(data?.entries ?? []).map(
      (entry) =>
        `${formatBeijing(entry.at)}  ${entry.ok ? "OK" : "FAIL"}  ${entry.action}  ${entry.summary}`,
    ),
    data?.file.error ? `日志文件：${data.file.error}` : "",
    data?.file.text ?? "",
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <section className="page">
      <div className="page-head split">
        <div>
          <h2>日志</h2>
          <p>操作记录和外部日志都会先脱敏。密钥、令牌和 .env 赋值会显示成「已隐藏」。界面上的占位符就是脱敏结果，不是原文。</p>
        </div>
        <div className="button-row">
          <label className="check">
            <input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />
            自动刷新
          </label>
          <button className="btn btn-ghost" type="button" onClick={() => void load()}>
            刷新
          </button>
        </div>
      </div>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      <p className="hint">{data?.file.path ? `外部文件 ${data.file.path}` : "没有配置外部日志文件。下面是本控制台自己的操作记录。"}</p>
      <pre className="log-well">{lines || "还没有日志。"}</pre>
    </section>
  );
}
