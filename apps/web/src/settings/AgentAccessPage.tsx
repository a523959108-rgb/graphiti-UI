import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings } from "@graphiti-ui/domain";
import { api } from "../api";
import "./agent-access.css";

const clients = { codex: "Codex", "claude-code": "Claude Code", "claude-desktop": "Claude 桌面版" };
type Client = keyof typeof clients;
type Grant = { id: string; name: string; client: Client; group: string; endpoint: string; access: "read" | "write";
  revoked: string | null; verified: string | null; events: { at: string; tool: string; result: string; detail: string }[] };
const post = (body: unknown = {}) => ({ method: "POST", body: JSON.stringify(body) });
const message = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试";

function library(endpoint: string) {
  const url = new URL(endpoint);
  if (url.pathname === "/mcp") {
    if (url.port === "8775") return "本机托管库";
    if (url.port === "8785") return "自建或第三方模型库";
  }
  return "已连接的 Graphiti";
}

export function AgentAccessPage({ settings, active, changeLibrary }: { settings: Settings; active: boolean; changeLibrary: () => void }) {
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [client, setClient] = useState<Client>("codex");
  const [name, setName] = useState("");
  const [group, setGroup] = useState(settings.groupId);
  const [access, setAccess] = useState("read");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [recent, setRecent] = useState("");
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++version.current;
    try {
      const result = await api<{ grants: Grant[] }>("/api/agents");
      if (seq === version.current) { setGrants(result.grants); setListError(""); }
    } catch (e) { if (seq === version.current) setListError(message(e)); }
  }, []);
  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => { clearInterval(timer); version.current++; };
  }, [active, refresh]);

  async function create() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const grant = await api<Grant>("/api/agents", post({ name: name.trim() || clients[client], client, group, access, endpoint: settings.mcpUrl }));
      setGrants(prev => [grant, ...(prev ?? []).filter(g => g.id !== grant.id)]);
      setRecent(grant.id); await refresh();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <div className="agent-access">
    <form className="agent-create" aria-label="创建 Agent 授权" onSubmit={e => { e.preventDefault(); void create(); }}>
      <header><h3>接入记忆库</h3><p>为这台电脑上的客户端分配记忆分组和权限。</p></header>
      <div className="agent-library"><strong>{library(settings.mcpUrl)}</strong><code>{settings.mcpUrl}</code><button className="text-button" type="button" onClick={changeLibrary}>更换记忆库</button></div>
      <fieldset disabled={busy || settings.mode !== "live"} className="agent-fields">
        <label>客户端<select value={client} onChange={e => setClient(e.target.value as Client)}>{Object.entries(clients).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Agent 名称<input maxLength={60} value={name} placeholder={clients[client]} onChange={e => setName(e.target.value)}/></label>
        <label>记忆分组<input required value={group} onChange={e => setGroup(e.target.value)} spellCheck={false}/></label>
        <label>权限<select value={access} onChange={e => setAccess(e.target.value)}><option value="read">只读 · 检索和查看原文</option><option value="write">读写 · 可添加记忆</option></select></label>
      </fieldset>
      {error && <p role="alert" className="connection-error">{error}</p>}
      <footer>{settings.mode !== "live" && <span>在「连接设置」切到实时模式后可创建授权。</span>}
        <button className="btn" disabled={busy || settings.mode !== "live"}>{busy ? "正在创建…" : "创建授权"}</button></footer>
    </form>
    <h3 className="agent-list-title">已创建的授权</h3>
    {listError && <p role="alert">{listError} <button className="text-button" onClick={refresh}>重试</button></p>}
    {grants === null && !listError && <p role="status">正在读取授权…</p>}
    {grants?.length === 0 && <p className="hint">还没有 Agent 授权。</p>}
    {grants?.map(g => <GrantRow key={g.id} grant={g} created={recent === g.id} refresh={refresh}/>)}
  </div>;
}

function GrantRow({ grant: g, created, refresh }: { grant: Grant; created: boolean; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [config, setConfig] = useState("");
  async function act(action: "install" | "config" | "revoke") {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const url = "/api/agents/" + g.id + "/" + action;
      if (action === "config") {
        const { text } = await api<{ text: string }>(url);
        try { await navigator.clipboard.writeText(text); setNotice("已复制。将此项合并到客户端的 MCP 配置后，重新打开会话。"); }
        catch { setConfig(text); }
      } else {
        await api(url, post());
        setNotice(action === "install" ? "配置已安装。重新打开客户端会话，请它读取这个分组的最近记忆。" : "授权已撤销。");
        setRevoke(false); await refresh();
      }
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  return <article className="agent-grant">
    <header><strong>{g.name}</strong><span className="agent-state" data-ok={!!g.verified && !g.revoked}>{g.revoked ? "已撤销" : g.verified ? "已验证调用" : "等待首次调用"}</span></header>
    <p>{clients[g.client]} · {library(g.endpoint)} · <code>{g.group}</code> · {g.access === "read" ? "只读" : "读写"}</p>
    {!g.revoked && <div className="agent-actions">
      <button disabled={busy} className="btn btn-ghost" onClick={() => act("install")}>安装到 {clients[g.client]}</button>
      <button disabled={busy} className="text-button" onClick={() => act("config")}>复制配置</button>
      <button disabled={busy} className="text-button" onClick={() => setRevoke(!revoke)}>撤销授权</button>
    </div>}
    {revoke && !g.revoked && <p>撤销后，该配置将无法继续调用。 <button className="btn btn-quiet" disabled={busy} onClick={() => act("revoke")}>确认撤销</button> <button className="text-button" onClick={() => setRevoke(false)}>取消</button></p>}
    {error && <p role="alert" className="connection-error">{error}</p>}
    <p className="field-note" role="status">{notice || (created && !g.verified && !g.revoked ? "授权已创建，安装或复制配置后即可在客户端调用。" : "")}</p>
    {config && !g.revoked && <label>客户端配置<textarea readOnly rows={6} value={config} onFocus={e => e.target.select()}/></label>}
    <details><summary>调用记录{g.events.length ? " · " + g.events.length : ""}</summary>
      <p><code>{g.endpoint}</code></p>
      {g.events.length === 0 ? <p>第一次记忆工具调用后会在这里留下记录。</p> : <ul>{g.events.map((e,i) => <li key={e.at + i}><time>{new Date(e.at).toLocaleTimeString()}</time> <code>{e.tool}</code> · {e.detail}</li>)}</ul>}
    </details>
  </article>;
}
