import { useEffect, useState } from "react";
import { agentMethod, usesAcp, canInstallAgent, type Settings } from "@graphiti-ui/domain";
import { api } from "../api";
import { clients, clientName, displayTime, library, memberState, message, post, type Member } from "./agentMembers";

const tools: Record<string,string> = { get_episodes: "读取最近记忆", search_memory_facts: "检索事实", add_memory: "添加记忆" };
export function Avatar({ member }: { member: Member }) {
  return <span aria-hidden="true" className="am-avatar" data-client={member.client}>{Array.from(member.name)[0]?.toLocaleUpperCase()}</span>;
}
export function State({ member, settings }: { member: Member; settings: Settings }) {
  const state = memberState(member, settings);
  return <span className="am-state" data-tone={state.tone}><i/>{state.text}</span>;
}

type Props = { roles: boolean; member: Member; peers: Member[]; settings: Settings; refresh: () => Promise<void>;
  select: (g: Member) => void; onRevoked: () => void; add: () => void; back: () => void; setupMessage: string; manual: boolean; changeLibrary: () => void };
export function AgentMember({ roles, member: g, peers, settings, refresh, select, onRevoked, add, back, setupMessage, manual, changeLibrary }: Props) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [config, setConfig] = useState("");
  const [showConfig, setShowConfig] = useState(manual);
  const [showPrompt, setShowPrompt] = useState(false);
  const paused = g.endpoint !== settings.mcpUrl || settings.mode !== "live";
  const url = "/api/agents/" + g.id;
  const acp = usesAcp(g.client, g.via);
  const configLabel = acp ? "启动命令" : "配置";
  const reopen = g.client === "claude-desktop" ? "完全退出并重新打开 Claude 桌面版" : "打开新的客户端会话";
  const lastReadOrWrite = g.events.find(event => event.result === "ok")?.at;
  const verify = "请使用 MCP 服务 " + g.serverName + " 的 get_episodes 工具读取最近一条记忆。";
  useEffect(() => {
    if (!showConfig || g.revoked) return;
    let current = true;
    api<{ text: string }>(url + "/config").then(data => { if (current) setConfig(data.text); })
      .catch(e => { if (current) { setError(message(e)); setShowConfig(false); } });
    return () => { current = false; };
  }, [url, showConfig, g.revoked, g.installedAt]);
  async function act(action: "install" | "revoke") {
    if (busy) return;
    setBusy(true); setNotice(""); setError("");
    try {
      await api(url + "/" + action, post());
      if (action === "install" && acp) setShowConfig(true);
      setNotice(action === "install" ? (acp ? "已创建专用启动器，在目标 Bot 中启用即可。" : "已写入客户端配置。" + reopen + "后即可验证。") : "已撤销此连接的授权。");
      setConfirm(false); await refresh();
      if (action === "revoke") onRevoked();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  async function copy(text: string, subject: string) {
    try { await navigator.clipboard.writeText(text); setNotice(subject + "已复制"); }
    catch { setNotice("请选中下方文字并复制。"); if (text === verify) setShowPrompt(true); }
  }
  return <article className="am-detail">
    <button className="text-button am-back" onClick={back}>‹ {roles ? "返回成员名单" : "返回连接列表"}</button>
    <header className="am-profile"><Avatar member={g}/><div><h3 tabIndex={-1} id="agent-profile-name">{roles ? g.name : clientName(g)}</h3>{(roles || acp || g.name !== clientName(g)) && <p>{roles || acp ? clients[g.client] : g.name}</p>}</div><State member={g} settings={settings}/></header>
    <dl className="am-facts"><div><dt>记忆库</dt><dd title={g.endpoint}>{library(g.endpoint)}</dd></div><div><dt>记忆分组</dt><dd>{g.group}</dd></div><div><dt>权限</dt><dd>{g.access === "read" ? "只读" : "读写"}</dd></div></dl>
    <section className="am-section"><header><h4>MCP 状态</h4><button className="text-button" onClick={refresh}>刷新状态</button></header>
      <p>{memberState(g, settings).text} · {agentMethod(g.client, g.via)}</p>
      {g.lastHandshake && <p>最近握手 <time dateTime={g.lastHandshake}>{displayTime(g.lastHandshake)}</time></p>}
      {g.installedAt && <p>{acp ? "启动器已创建于" : "配置已写入于"} {displayTime(g.installedAt)}</p>}
    </section>
    {g.revoked ? <p className="am-note">此授权于 {displayTime(g.revoked)} 撤销。</p> : paused ? <div className="am-setup"><h4>连接已暂停</h4><p>切回此连接的记忆库并使用实时模式，即可继续调用。</p><button className="text-button" onClick={changeLibrary}>连接设置</button></div> :
      <section className="am-setup"><h4>{g.verified ? "客户端连接" : acp ? "在 Bot 中启用" : g.installedAt ? "验证首次调用" : "连接客户端"}</h4>
        {g.serverName && <p className="am-server-name">客户端服务名 <code>{g.serverName}</code></p>}
        <p>{g.verified ? (lastReadOrWrite ? "最近成功调用于 " + displayTime(lastReadOrWrite) : "首次成功调用于 " + displayTime(g.verified)) + "。" : acp ? "在目标 Bot 的设置中选择 Agent → Custom command，填入下方命令，再打开会话。" : g.installedAt ? "已安装到 " + clients[g.client] + "。" + reopen + "，发送验证指令即可。"  : !canInstallAgent(g.client) ? "在 " + clientName(g) + " 的 MCP 设置中添加下方配置，再发送验证指令。" : "安装到本机的 " + clients[g.client] + "，或手动添加 MCP 配置。" + reopen + "后发送验证指令。"}</p>
        {g.client === "cursor" && !acp && !g.verified && <p>首次使用时，在 Cursor 的 MCP 设置中启用此服务。</p>}
        {setupMessage && !notice && <p role="status">{setupMessage}</p>}
        <div className="am-actions">
          {(canInstallAgent(g.client) || acp) && !g.verified && !g.installedAt && <button className="btn btn-ghost" disabled={busy} onClick={() => act("install")}>{acp ? "创建专用启动器" : "安装到 " + clients[g.client]}</button>}
          {g.serverName && <button className={g.installedAt && !g.verified ? "btn btn-ghost" : "text-button"} onClick={() => copy(verify, "验证指令")}>复制验证指令</button>}
          <button className="text-button" aria-expanded={showConfig} onClick={() => { setError(""); setShowConfig(!showConfig); }}>{(showConfig ? "收起" : "查看") + configLabel}</button>
        </div>
        {showPrompt && <textarea aria-label="验证指令" readOnly value={verify} onFocus={e => e.target.select()}/>}
        {showConfig && <div className="am-config"><p>{acp ? "在支持 ACP 的客户端设置此 Agent 的启动命令。在 Codync 中打开目标 Bot 的设置，选择 Agent → Custom command，粘贴下方命令。请先在运行 Bot 的电脑上安装该 Agent 或准备好它的 ACP 适配器。" : g.client === "custom" ? "在 Agent 中添加本机 stdio 服务，使用配置中的服务名、command、args 和 env。" : "将此项合并到 " + clients[g.client] + " 的 MCP 配置，保留已有服务。"}</p>
          <textarea readOnly aria-label={acp ? "Agent 启动命令" : "客户端配置"} rows={5} value={config} onFocus={e => e.target.select()}/>
          <button className="text-button" disabled={!config} onClick={() => copy(config, configLabel)}>复制{configLabel}</button></div>}
      </section>}
    {(error || notice) && <p className={error ? "am-error" : "am-note"} role={error ? "alert" : "status"}>{error || notice}</p>}
    {roles && !g.revoked && <section className="am-section"><header><h4>同组成员 <small>{peers.length}</small></h4>{!paused && <button className="text-button" onClick={add}>＋ 添加同组成员</button>}</header>
      {peers.length ? <div className="am-peers">{peers.map(p => <button key={p.id} onClick={() => select(p)}><Avatar member={p}/>{p.name}</button>)}</div> : <p>当前分组只有这一位成员。</p>}
    </section>}
    <section className="am-section"><header><h4>最近调用</h4></header>
      {g.events.length ? <ul className="am-events">{g.events.map((e,i) => <li key={e.at + i}><div><strong>{tools[e.tool] ?? e.tool}</strong><span data-result={e.result}>{e.detail}</span></div><time dateTime={e.at}>{displayTime(e.at)}</time></li>)}</ul> : <p>客户端首次调用记忆工具后，记录会显示在这里。</p>}
    </section>
    {!g.revoked && settings.mode === "live" && <details className="am-manage"><summary>管理授权</summary><p>记忆库地址 <code>{g.endpoint}</code></p><p>{acp ? "使用此启动命令的 Bot 会获得该授权。" : "本机该客户端的其他会话也可使用已安装的授权。"}</p>
      {(canInstallAgent(g.client) || acp) && (g.verified || g.installedAt) && !paused && <button className="text-button" disabled={busy} onClick={() => act("install")}>{acp ? "重新生成启动器" : "重新安装配置"}</button>}
      {confirm ? <div><p>撤销「{g.name}」后，此配置将立即失效。其他连接仍可使用。</p><div className="am-actions"><button className="btn btn-quiet" disabled={busy} onClick={() => act("revoke")}>确认撤销</button><button className="text-button" onClick={() => setConfirm(false)}>取消</button></div></div> :
        <button className="text-button" onClick={() => setConfirm(true)}>{roles ? "撤销此成员授权" : "撤销此连接授权"}</button>}</details>}
  </article>;
}
