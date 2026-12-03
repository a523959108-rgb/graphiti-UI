import { useCallback, useEffect, useRef, useState } from "react";
import { agentMethod, usesAcp, type Settings } from "@graphiti-ui/domain";
import { api } from "../api";
import { AddAgentDialog, type NewAgent } from "./AddAgentDialog";
import { AgentMember, Avatar, State } from "./AgentMember";
import { clients, clientName, library, message, post, sameGroup, type Client, type Member } from "./agentMembers";
import "./agent-access.css";

export function AgentAccessPage({ settings, changeLibrary }: { settings: Settings; changeLibrary: () => void }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [selected, setSelected] = useState("");
  const [inDetail, setInDetail] = useState(false);
  const [archive, setArchive] = useState(false);
  const [scope, setScope] = useState("*");
  const [query, setQuery] = useState("");
  const [roles, setRoles] = useState(false);
  const [pendingMode, setPendingMode] = useState<boolean | null>(null);
  const savingMode = pendingMode !== null;
  const [modeError, setModeError] = useState("");
  const [adding, setAdding] = useState<{ group: string; client: Client; roles: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [setup, setSetup] = useState({ id: "", message: "", manual: false });
  const [catalog, setCatalog] = useState<{ clients: { id: Client; installed: boolean | null }[]; terminal: string } | null>(null);
  const [clientQuery, setClientQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const seq = useRef(0);
  const submitting = useRef(false);
  const refresh = useCallback(async () => {
    const version = ++seq.current;
    try {
      const data = await api<{ grants: Member[]; rolesEnabled: boolean }>("/api/agents");
      if (version === seq.current) { setMembers(data.grants); setRoles(data.rolesEnabled); setListError(""); }
    } catch (e) { if (version === seq.current) setListError(message(e)); }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => { clearInterval(timer); seq.current++; };
  }, [refresh]);

  useEffect(() => {
    let current = true;
    api<NonNullable<typeof catalog>>("/api/agents/clients").then(result => { if (current) setCatalog(result); })
      .catch(e => { if (current) setCatalogError(message(e)); });
    return () => { current = false; };
  }, []);
  const detected = new Set(catalog?.clients.filter(c => c.installed).map(c => c.id));
  const choices = (Object.keys(clients) as Client[]).sort((a,b) => Number(detected.has(b)) - Number(detected.has(a)));
  const search = clientQuery.trim().toLowerCase();
  const matches = choices.filter(id => (id + " " + clients[id]).toLowerCase().includes(search));
  const visible = search || showAll ? matches : choices.filter((id, i) => i < 5 || detected.has(id) || id === "custom");
  const all = members ?? [];
  const current = all.filter(g => Boolean(g.revoked) === archive);
  const groups = [...new Set(current.map(g => g.group))].sort();
  const needle = roles ? query.trim().toLocaleLowerCase() : "";
  const filtered = current.filter(g => (!roles || scope === "*" || g.group === scope) &&
    [g.name, clients[g.client], g.group, g.serverName ?? ""].some(s => s.toLocaleLowerCase().includes(needle)));
  const member = filtered.find(g => g.id === selected) ?? filtered[0];
  const peers = member ? sameGroup(all, member.endpoint, member.group).filter(g => g.id !== member.id) : [];
  const live = settings.mode === "live";
  const archived = all.filter(g => g.revoked).length;
  function focus(id: string) { requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true })); }
  function select(g: Member, clear = false) {
    if (clear) { setQuery(""); setScope("*"); setArchive(Boolean(g.revoked)); }
    setSelected(g.id); setInDetail(true); focus("agent-profile-name");
  }
  const personalStart = !roles && !archive && all.length === archived;
  function add(group: string, client: Client = "codex") { setError(""); setAdding({ group, client, roles }); }
  async function saveMode(enabled: boolean) {
    setPendingMode(enabled); setModeError("");
    try {
      await api("/api/agents/preferences", post({ rolesEnabled: enabled }));
      ++seq.current;
      setRoles(enabled); setScope("*"); setQuery("");
      await refresh();
    } catch (e) { setModeError(message(e)); }
    finally { setPendingMode(null); }
  }
  function filterArchived(value: boolean) { setArchive(value); setScope("*"); setInDetail(false); }
  async function create(input: NewAgent, install: boolean) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const grant = await api<Member>("/api/agents", post({ ...input, endpoint: settings.mcpUrl }));
      let feedback = "";
      if (install) {
        try { await api("/api/agents/" + grant.id + "/install", post()); }
        catch (e) { feedback = "连接已保存。安装失败，可重试安装或手动配置。" + message(e); }
      }
      ++seq.current;
      setMembers(old => [grant, ...(old ?? []).filter(g => g.id !== grant.id)]);
      setSetup({ id: grant.id, message: feedback, manual: !install || usesAcp(input.client, input.via) });
      setAdding(null); select(grant, true); await refresh();
    } catch (e) { setError(message(e)); await refresh(); }
    finally { setBusy(false); submitting.current = false; }
  }

  return <section className="am-page">
    <header className="am-head"><div><h2>{roles ? "Agent 成员" : "客户端接入"}</h2><p>当前记忆库 <strong title={settings.mcpUrl}>{library(settings.mcpUrl)}</strong></p></div>
      {live ? <button className="btn" hidden={personalStart} disabled={!members || savingMode} onClick={() => add(roles && scope !== "*" ? scope : settings.groupId)}>＋ {roles ? "添加 Agent" : "连接客户端"}</button> :
        <button className="btn btn-ghost" onClick={changeLibrary}>连接实时记忆库</button>}
    </header>
    {listError && <p role="alert" className="am-error">{listError} <button className="text-button" onClick={refresh}>重试</button></p>}
    {!members ? !listError && <p role="status">正在读取连接…</p> :
      personalStart ? <section className="am-first">
        <h3>选择要连接的客户端</h3><p>{live ? "接入后，就能直接在对话里查找你的记忆。" : "先连接实时记忆库，再选择客户端。"}</p>
        <input className="am-agent-search" type="search" aria-label="搜索可接入的 Agent" placeholder="搜索 Agent 名称" value={clientQuery} onChange={e => setClientQuery(e.target.value)}/>
        <div className="am-client-choices">{visible.map(client =>
          <button key={client} aria-label={clients[client]} disabled={!live || savingMode} onClick={() => add(settings.groupId, client)}>
            <span className="am-avatar" data-client={client} aria-hidden="true">{client === "custom" ? "+" : clients[client][0]}</span>
            <span className="am-choice-name">{clients[client]}<small>{detected.has(client) ? "本机已找到 · " : ""}{agentMethod(client)}</small></span><span aria-hidden="true">›</span></button>)}</div>
        {!visible.length && <p role="status">没有匹配的 Agent。支持 stdio 的客户端可选择「其他 MCP Agent」。</p>}
        {search && !visible.length && <button className="text-button" disabled={!live} onClick={() => add(settings.groupId, "custom")}>连接其他 MCP Agent</button>}
        {!search && <button className="text-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? "收起目录" : "查看全部 " + choices.length + " 个选项"}</button>}
        {archived > 0 && <button className="text-button" onClick={() => filterArchived(true)}>查看已撤销的连接（{archived}）</button>}
      </section> : <div className="am-workbench" data-detail={inDetail && !!member}>
        <section className="am-list" aria-label={roles ? "成员名单" : "连接列表"}>
          <div className="am-filters"><div className="am-tabs" aria-label="授权状态">
            <button aria-pressed={!archive} onClick={() => filterArchived(false)}>{roles ? "成员" : "我的连接"} <small>{all.length - archived}</small></button>
            <button aria-pressed={archive} onClick={() => filterArchived(true)}>已撤销 <small>{archived}</small></button>
          </div>{roles && <input aria-label="搜索成员" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索名称、客户端或分组"/>}
          {roles && (groups.length > 0 || scope !== "*") && <select aria-label="筛选记忆分组" value={scope} onChange={e => setScope(e.target.value)}><option value="*">全部分组</option>
            {groups.map(g => <option key={g}>{g}</option>)}</select>}</div>
          <div className="am-rows">{filtered.map(g =>
            <button id={"member-" + g.id} className="am-row" key={g.id} aria-current={member?.id === g.id ? "true" : undefined} onClick={() => select(g)}>
              <Avatar member={g}/><span className="am-identity"><strong>{roles ? g.name : clientName(g)}</strong><small>{roles ? clients[g.client] + " · " : g.via === "acp" ? clients[g.client] + " · " : g.name !== clientName(g) ? g.name + " · " : ""}{g.group}</small></span>
              <State member={g} settings={settings}/></button>)}</div>
          {!filtered.length && <div className="am-empty"><strong>{current.length ? "没有匹配的成员" : archive ? "没有已撤销的连接" : "还没有 Agent 成员"}</strong>
            {current.length ? <button className="text-button" onClick={() => { setQuery(""); setScope("*"); }}>清除筛选</button> :
              !archive && <p>{live ? "点击「添加 Agent」，让第一个客户端接入记忆库。" : "连接实时记忆库后即可添加成员。"}</p>}</div>}
        </section>
        {member ? <AgentMember key={member.id} roles={roles} member={member} peers={peers} settings={settings} refresh={refresh} select={g => select(g, true)}
          onRevoked={() => select({ ...member, revoked: new Date().toISOString() }, true)}
          back={() => { setInDetail(false); focus("member-" + member.id); }} add={() => add(member.group)} changeLibrary={changeLibrary}
          manual={setup.id === member.id && setup.manual} setupMessage={setup.id === member.id ? setup.message : ""}/> :
          <div className="am-idle"><span aria-hidden="true">◎</span><h3>{roles ? "成员详情" : "连接详情"}</h3><p>选择一项连接，查看权限与调用记录。</p></div>}
      </div>}
    {members && <details className="am-options"><summary>从终端接入</summary>
      {catalog ? <><p>在运行此记忆库的电脑上执行，按菜单选择 Agent，也可通过 SSH 使用。</p>
        <code className="am-terminal-command" tabIndex={0}>{catalog.terminal}</code></> : <p>{catalogError || "正在获取终端入口…"}</p>}
    </details>}
    {members && <details className="am-options"><summary>高级选项</summary>
      <label><input type="checkbox" role="switch" checked={pendingMode ?? roles} disabled={savingMode} onChange={e => void saveMode(e.target.checked)}/>启用多角色管理</label>
      <p>需要给同一客户端配置不同身份、分组或权限时开启。</p>
      {modeError && <p role="alert" className="am-error">{modeError}</p>}
    </details>}
    {adding !== null && <AddAgentDialog members={all} settings={settings} initialGroup={adding.group} initialClient={adding.client} roles={adding.roles} onExisting={g => { setAdding(null); select(g, true); }} busy={busy} error={error} onClose={() => setAdding(null)} onCreate={create}/>}
  </section>;
}
