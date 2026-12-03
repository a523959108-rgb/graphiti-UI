import { useState } from "react";
import { DEFAULT_SETTINGS, type Settings } from "@graphiti-ui/domain";
import { AgentAccessPage } from "./AgentAccessPage";
import { SourceAliasPage } from "./SourceAliasPage";
import "./connection-settings.css";

interface SettingsProps {
  settings: Settings | null;
  error: string | null;
  onRefresh: () => Promise<void>;
  onSave: (settings: Settings) => Promise<void>;
}

export function SettingsPage({ settings, error, onRefresh, onSave }: SettingsProps) {
  const [section, setSection] = useState<"connection" | "agents" | "aliases">("connection");

  const [visitedAgents, setVisitedAgents] = useState(false);
  const [visitedAliases, setVisitedAliases] = useState(false);

  return <section className="settings-page">
    <header className="page-head"><h2>设置</h2></header>
    <nav className="settings-sections" aria-label="设置分类">
      <button aria-current={section === "connection" ? "page" : undefined} onClick={() => setSection("connection")}>连接设置</button>
      <button aria-current={section === "agents" ? "page" : undefined} onClick={() => { setVisitedAgents(true); setSection("agents"); }}>接入 Agent</button>
      <button aria-current={section === "aliases" ? "page" : undefined} onClick={() => { setVisitedAliases(true); setSection("aliases"); }}>来源别名</button>
    </nav>
    <div hidden={section !== "connection"}>
      {error && <p role="alert" className="banner banner-amber">{error} <button className="text-button" onClick={onRefresh}>重新检查</button></p>}
      {settings
        ? <ConnectionForm settings={settings} onSave={onSave}/>
        : !error && <p role="status" className="hint">正在读取连接设置…</p>}
    </div>
    {visitedAgents && <div hidden={section !== "agents"}>{settings ? <AgentAccessPage key={JSON.stringify([settings.mcpUrl, settings.groupId])} settings={settings} active={section === "agents"} changeLibrary={() => setSection("connection")}/> : <p role="status">{error || "正在读取记忆库配置…"}</p>}</div>}
    {visitedAliases && <div hidden={section !== "aliases"}><SourceAliasPage/></div>}
  </section>;
}

function ConnectionForm({ settings, onSave }: { settings: Settings; onSave: SettingsProps["onSave"] }) {
  const [edits, setEdits] = useState<Partial<Settings>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [modelError, setModelError] = useState("");
  const draft = { ...settings, ...edits };
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const desktop = window.graphitiWorkbench;

  function edit(fields: Partial<Settings>) {
    setEdits(previous => ({ ...previous, ...fields }));
    setError("");
    setSaved(false);
  }

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      await onSave({ ...draft, startCommand: draft.startCommand.map(line => line.trim()).filter(Boolean) });
      setEdits({});
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  return <form className="connection-form" aria-label="连接设置" onSubmit={event => { event.preventDefault(); void save(); }}>
    <h3 className="connection-title">记忆库连接</h3>
    <fieldset className="connection-body" aria-label="记忆库连接" disabled={saving}>
      <fieldset className="connection-modes">
        <legend>工作模式</legend>
        <div className="mode-picker">
          <label><input type="radio" name="mode" value="live" checked={draft.mode === "live"} onChange={() => edit({ mode: "live" })}/><span>实时连接</span></label>
          <label><input type="radio" name="mode" value="sample" checked={draft.mode === "sample"} onChange={() => edit({ mode: "sample" })}/><span>样例模式</span></label>
        </div>
        <p className="field-note">{draft.mode === "live" ? "读写本机 Graphiti 记忆库。" : "使用演示数据，重启服务后清空。"}</p>
      </fieldset>
      <div className="connection-fields">
        <label>MCP 地址<input type="text" inputMode="url" spellCheck={false} value={draft.mcpUrl}
          placeholder={DEFAULT_SETTINGS.mcpUrl} onChange={event => edit({ mcpUrl: event.target.value })}/></label>
        <label>默认分组<input type="text" spellCheck={false} value={draft.groupId}
          placeholder={DEFAULT_SETTINGS.groupId} onChange={event => edit({ groupId: event.target.value })}/></label>
      </div>

      <div className="connection-models">
        <div><h4>模型服务</h4>
          <p className="field-note">{desktop ? "配置本机托管、自建或第三方模型，填写 API Key。" : "在 Mac 上打开「Graphiti 共享记忆」→「模型设置」，选择模型或填写 API Key。"}</p>
          <p className="field-note">接入已有 Graphiti 时，模型由原服务管理。</p>
        </div>
        {desktop && <button type="button" className="btn btn-ghost" onClick={async () => {
          setModelError("");
          try { await desktop.openModelSettings(); } catch { setModelError("无法打开模型设置，请重新打开 Mac 服务中心。"); }
        }}>打开模型设置 <span aria-hidden="true">↗</span></button>}
      </div>
      {modelError && <p role="alert" className="connection-error">{modelError}</p>}

      <details className="connection-advanced">
        <summary><span>高级设置</span><small>日志、启动命令与模型备注</small></summary>
        <div className="advanced-fields">
          <label>外部日志路径<input placeholder="/absolute/path/mcp.log" spellCheck={false} value={draft.logFilePath}
            onChange={event => edit({ logFilePath: event.target.value })}/></label>
          <label>启动命令<textarea rows={3} aria-describedby="command-note" spellCheck={false} value={draft.startCommand.join("\n")}
            onChange={event => edit({ startCommand: event.target.value.split("\n") })}/></label>
          <p className="field-note" id="command-note">首行填写可执行文件，后续每行一个参数。配置后可在状态页启动服务。</p>
          <div className="model-annotations">
            <h4>模型备注</h4><p className="field-note">供状态页显示，修改备注不会切换服务使用的模型。</p>
            <div className="annotation-fields">
              <label>抽取模型<input value={draft.modelLabel} onChange={event => edit({ modelLabel: event.target.value })}/></label>
              <label>向量模型<input value={draft.embedderLabel} onChange={event => edit({ embedderLabel: event.target.value })}/></label>
              <label>向量维度<input inputMode="numeric" value={draft.embeddingDimensions} onChange={event => edit({ embeddingDimensions: event.target.value })}/></label>
            </div>
          </div>
        </div>
      </details>
    </fieldset>
    <footer className="connection-footer">
      {error && <span className="connection-error" role="alert">{error}</span>}
      <span className="field-note" role="status">{saving ? "正在保存…" : error ? "" : dirty ? "有未保存的更改" : saved ? "设置已保存" : ""}</span>
      <button disabled={!dirty || saving} className="btn" type="submit">保存设置</button>
    </footer>
  </form>;
}
