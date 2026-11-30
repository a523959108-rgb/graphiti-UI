import { useEffect, useState } from "react";
import type { Settings, StatusReport } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";

export function StatusPage({
  settings,
  status,
  error,
  onRefresh,
  onSettings,
}: {
  settings: Settings | null;
  status: StatusReport | null;
  error: string | null;
  onRefresh: () => Promise<void>;
  onSettings: (next: Settings) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Settings | null>(settings);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => setDraft(settings), [settings]);

  const listening = status?.listener.listening ?? false;
  const owns = status?.consoleOwnsProcess ?? false;
  const sample = status?.mode === "sample";
  const savedCommand = settings?.startCommand.length ?? 0;
  const draftCommand = draft?.startCommand.length ?? 0;
  const startReason = sample
    ? "样例模式只改内存，不会启动 Graphiti。"
    : savedCommand === 0
      ? draftCommand > 0
        ? "启动命令还没保存。保存后，端口空闲时才会启动。"
        : "没有配置启动命令。默认不启动，避免第二个写入进程。"
      : listening
        ? "端口上已有服务。本控制台不会再启动一个写入者。"
        : "端口空闲，可以按已保存的参数启动。";
  const canStart = !sample && !listening && savedCommand > 0 && !busy;
  const canStop = owns && !busy;

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="page">
      <div className="page-head split">
        <div>
          <h2>状态</h2>
          <p>探测已经在跑的 Graphiti。写入只走它的 MCP，本控制台不打开 Relate 文件。</p>
        </div>
        <div className="button-row">
          <button className="btn" type="button" disabled={Boolean(busy)} onClick={() => run("检查", onRefresh)}>
            {busy === "检查" ? "检查中" : "重新检查"}
          </button>
          <button
            className="btn btn-ghost"
            type="button"
            disabled={!canStart}
            onClick={() =>
              run("启动", async () => {
                await api("/api/service/start", { method: "POST" });
                await onRefresh();
              })
            }
          >
            启动
          </button>
          <button
            className="btn btn-quiet"
            type="button"
            disabled={!canStop}
            onClick={() =>
              run("停止", async () => {
                await api("/api/service/stop", { method: "POST" });
                await onRefresh();
              })
            }
          >
            停止
          </button>
        </div>
      </div>

      {sample ? <div className="banner banner-amber">样例模式：数据只在本进程内存里，不会写入 Graphiti。</div> : null}
      {!sample && status?.listener.listening ? (
        <div className="banner banner-green">已连接本机 Graphiti。写入会进入共享图谱的队列，抽取完成前搜不到。</div>
      ) : null}
      {!sample && status && !status.listener.listening ? (
        <div className="banner banner-amber">默认端点上没有监听。四个 Agent 的共享记忆目前连不上。本控制台不会替你新开一个写入进程。</div>
      ) : null}
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {notice ? <div className="banner banner-danger">{notice}</div> : null}
      <p className="hint">启动：{startReason}</p>
      <p className="hint">停止：{owns ? "这个进程是本控制台启动的，可以停止。" : "服务不是由本控制台启动的，停止保持禁用。"}</p>

      <div className="grid-2">
        <article className="card">
          <h3>服务</h3>
          <dl className="facts">
            <div>
              <dt>状态</dt>
              <dd>{sample ? "样例" : listening ? "运行中" : status ? "未连接" : "检查中"}</dd>
            </div>
            <div>
              <dt>PID</dt>
              <dd>{status?.listener.pid ?? "未知"}</dd>
            </div>
            <div>
              <dt>端点</dt>
              <dd className="mono">{status?.mcpUrl ?? "…"}</dd>
            </div>
            <div>
              <dt>分组</dt>
              <dd>{status?.groupId ?? "…"}</dd>
            </div>
            <div>
              <dt>进程</dt>
              <dd>{status?.listener.command ? status.listener.command : "命令名未取到"}</dd>
            </div>
            <div>
              <dt>检查时间</dt>
              <dd>{formatBeijing(status?.checkedAt)}</dd>
            </div>
          </dl>
        </article>
        <article className="card">
          <h3>模型与图谱</h3>
          <dl className="facts">
            <div>
              <dt>抽取模型</dt>
              <dd>{status?.modelLabel || "MCP 未提供"}</dd>
            </div>
            <div>
              <dt>向量模型</dt>
              <dd>{status?.embedderLabel || "MCP 未提供"}</dd>
            </div>
            <div>
              <dt>向量维度</dt>
              <dd>{status?.embeddingDimensions || "MCP 未提供"}</dd>
            </div>
            <div>
              <dt>服务</dt>
              <dd>{status?.serverName ? `${status.serverName} ${status.serverVersion ?? ""}` : "尚未握手"}</dd>
            </div>
            <div>
              <dt>数据库</dt>
              <dd>{status?.databaseMessage || "get_status 没有给出描述"}</dd>
            </div>
          </dl>
        </article>
      </div>

      <article className="card stack">
        <h3>健康检查</h3>
        <ul className="health">
          {(status?.health ?? []).map((item) => (
            <li key={item.id}>
              <span className={`dot dot-${item.state}`} aria-hidden="true" />
              <strong>{item.label}</strong>
              <span>{item.detail}</span>
            </li>
          ))}
        </ul>
        {status?.clearGraphRegistered ? (
          <p className="hint">服务端注册了 clear_graph。本控制台不会调用它，也没有清空全图的按钮。</p>
        ) : null}
      </article>

      {draft ? (
        <SettingsCard
          draft={draft}
          busy={busy === "保存"}
          onChange={setDraft}
          onSave={() => run("保存", () => onSettings(draft))}
        />
      ) : null}
    </section>
  );
}

function SettingsCard({
  draft,
  busy,
  onChange,
  onSave,
}: {
  draft: Settings;
  busy: boolean;
  onChange: (next: Settings) => void;
  onSave: () => void;
}) {
  function patch(partial: Partial<Settings>) {
    onChange({ ...draft, ...partial });
  }

  return (
    <article className="card stack">
      <h3>连接设置</h3>
      <div className="form-grid">
        <label>
          MCP 地址
          <input value={draft.mcpUrl} onChange={(event) => patch({ mcpUrl: event.target.value })} />
          <span className="hint">默认 http://127.0.0.1:8765/mcp。已保存的 /mcp/ 会在请求前收成无尾斜杠，不会跟随重定向。</span>
        </label>
        <label>
          默认分组
          <input value={draft.groupId} onChange={(event) => patch({ groupId: event.target.value })} />
        </label>
        <label>
          模式
          <select value={draft.mode} onChange={(event) => patch({ mode: event.target.value as Settings["mode"] })}>
            <option value="live">实时：读写 127.0.0.1 上的 Graphiti</option>
            <option value="sample">样例：只改本进程内存</option>
          </select>
        </label>
        <label>
          抽取模型（只用于展示）
          <input value={draft.modelLabel} onChange={(event) => patch({ modelLabel: event.target.value })} />
        </label>
        <label>
          向量模型（只用于展示）
          <input value={draft.embedderLabel} onChange={(event) => patch({ embedderLabel: event.target.value })} />
        </label>
        <label>
          向量维度（只用于展示）
          <input
            value={draft.embeddingDimensions}
            onChange={(event) => patch({ embeddingDimensions: event.target.value })}
          />
        </label>
        <label className="span-2">
          外部日志绝对路径
          <input
            value={draft.logFilePath}
            placeholder="/absolute/path/mcp.log"
            onChange={(event) => patch({ logFilePath: event.target.value })}
          />
        </label>
        <label className="span-2">
          启动命令，每行一个参数。留空则不能启动。
          <textarea
            rows={4}
            value={draft.startCommand.join("\n")}
            onChange={(event) =>
              patch({
                startCommand: event.target.value
                  .split("\n")
                  .map((item) => item.trim())
                  .filter(Boolean),
              })
            }
          />
        </label>
      </div>
      <div className="button-row">
        <button className="btn" type="button" disabled={busy} onClick={onSave}>
          {busy ? "保存中" : "保存设置"}
        </button>
      </div>
    </article>
  );
}
