import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings } from "@graphiti-ui/domain";
import { api } from "../api";
import { AddAgentDialog, type NewAgent } from "./AddAgentDialog";
import { AgentMember, Avatar, State } from "./AgentMember";
import { clients, library, message, post, sameGroup, type Member } from "./agentMembers";
import "./agent-access.css";

export function AgentAccessPage({ settings, changeLibrary }: { settings: Settings; changeLibrary: () => void }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [selected, setSelected] = useState("");
  const [inDetail, setInDetail] = useState(false);
  const [archive, setArchive] = useState(false);
  const [scope, setScope] = useState("*");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [setup, setSetup] = useState({ id: "", message: "", manual: false });
  const seq = useRef(0);
  const submitting = useRef(false);
  const refresh = useCallback(async () => {
    const version = ++seq.current;
    try {
      const data = await api<{ grants: Member[] }>("/api/agents");
      if (version === seq.current) { setMembers(data.grants); setListError(""); }
    } catch (e) { if (version === seq.current) setListError(message(e)); }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => { clearInterval(timer); seq.current++; };
  }, [refresh]);

  const all = members ?? [];
  const current = all.filter(g => Boolean(g.revoked) === archive);
  const groups = [...new Set(current.map(g => g.group))].sort();
  const needle = query.trim().toLocaleLowerCase();
  const filtered = current.filter(g => (scope === "*" || g.group === scope) &&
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
  function add(group: string) { setError(""); setAdding(group); }
  function filterArchived(value: boolean) { setArchive(value); setScope("*"); setInDetail(false); }
  async function create(input: NewAgent, install: boolean) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const grant = await api<Member>("/api/agents", post({ ...input, endpoint: settings.mcpUrl }));
      let feedback = "";
      if (install) {
        try { await api("/api/agents/" + grant.id + "/install", post()); }
        catch (e) { feedback = "成员已保留。安装失败，可重试安装或手动配置。" + message(e); }
      }
      ++seq.current;
      setMembers(old => [grant, ...(old ?? []).filter(g => g.id !== grant.id)]);
      setSetup({ id: grant.id, message: feedback, manual: !install });
      setAdding(null); select(grant, true); await refresh();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); submitting.current = false; }
  }

  return <section className="am-page">
    <header className="am-head"><div><h2>Agent 成员</h2><p>当前记忆库 <strong title={settings.mcpUrl}>{library(settings.mcpUrl)}</strong></p></div>
      {live ? <button className="btn" disabled={!members} onClick={() => add(scope === "*" ? settings.groupId : scope)}>＋ 添加 Agent</button> :
        <button className="btn btn-ghost" onClick={changeLibrary}>连接实时记忆库</button>}
    </header>
    {listError && <p role="alert" className="am-error">{listError} <button className="text-button" onClick={refresh}>重试</button></p>}
    {!members ? !listError && <p role="status">正在读取成员…</p> :
      <div className="am-workbench" data-detail={inDetail && !!member}>
        <section className="am-list" aria-label="成员名单">
          <div className="am-filters"><div className="am-tabs" aria-label="授权状态">
            <button aria-pressed={!archive} onClick={() => filterArchived(false)}>成员 <small>{all.length - archived}</small></button>
            <button aria-pressed={archive} onClick={() => filterArchived(true)}>已撤销 <small>{archived}</small></button>
          </div><input aria-label="搜索成员" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索名称、客户端或分组"/>
          {(groups.length > 0 || scope !== "*") && <select aria-label="筛选记忆分组" value={scope} onChange={e => setScope(e.target.value)}><option value="*">全部分组</option>
            {groups.map(g => <option key={g}>{g}</option>)}</select>}</div>
          <div className="am-rows">{filtered.map(g =>
            <button id={"member-" + g.id} className="am-row" key={g.id} aria-current={member?.id === g.id ? "true" : undefined} onClick={() => select(g)}>
              <Avatar member={g}/><span className="am-identity"><strong>{g.name}</strong><small>{clients[g.client]} · {g.group}</small></span>
              <State member={g} settings={settings}/></button>)}</div>
          {!filtered.length && <div className="am-empty"><strong>{current.length ? "没有匹配的成员" : archive ? "没有已撤销的成员" : "还没有 Agent 成员"}</strong>
            {current.length ? <button className="text-button" onClick={() => { setQuery(""); setScope("*"); }}>清除筛选</button> :
              !archive && <p>{live ? "点击「添加 Agent」，让第一个客户端接入记忆库。" : "连接实时记忆库后即可添加成员。"}</p>}</div>}
        </section>
        {member ? <AgentMember key={member.id} member={member} peers={peers} settings={settings} refresh={refresh} select={g => select(g, true)}
          onRevoked={() => select({ ...member, revoked: new Date().toISOString() }, true)}
          back={() => { setInDetail(false); focus("member-" + member.id); }} add={() => add(member.group)} changeLibrary={changeLibrary}
          manual={setup.id === member.id && setup.manual} setupMessage={setup.id === member.id ? setup.message : ""}/> :
          <div className="am-idle"><span aria-hidden="true">◎</span><h3>成员详情</h3><p>在名单中选择一位成员，查看权限与调用记录。</p></div>}
      </div>}
    {adding !== null && <AddAgentDialog members={all} settings={settings} initialGroup={adding} busy={busy} error={error} onClose={() => setAdding(null)} onCreate={create}/>}
  </section>;
}
