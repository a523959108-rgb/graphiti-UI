import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { agentMethod, usesAcp, supportsAcp, canInstallAgent, type Settings } from "@graphiti-ui/domain";
import { clients, library, sameGroup, type Client, type Member } from "./agentMembers";

export type NewAgent = Pick<Member, "name" | "client" | "group" | "access" | "via"> & { personal: boolean };
type Props = { members: Member[]; settings: Settings; initialGroup: string; initialClient: Client; roles: boolean;
  busy: boolean; error: string; onClose: () => void; onExisting: (member: Member) => void;
  onCreate: (input: NewAgent, install: boolean) => void };

export function AddAgentDialog({ members, settings, initialGroup, initialClient, roles, busy, error, onClose, onExisting, onCreate }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const clientField = useRef<HTMLSelectElement>(null);
  const [client, setClient] = useState<Client>(initialClient);
  const [filter, setFilter] = useState("");
  const optionsFor = (query: string) => (Object.keys(clients) as Client[]).filter(id =>
    (id + " " + clients[id]).toLowerCase().includes(query.trim().toLowerCase()));
  const options = optionsFor(filter);
  const [bot, setBot] = useState(false);
  const acp = usesAcp(client, bot ? "acp" : undefined);
  const via = acp ? "acp" : "native";
  const [name, setName] = useState("");
  const [group, setGroup] = useState(initialGroup);
  const [access, setAccess] = useState<NewAgent["access"]>("read");
  const peers = sameGroup(members, settings.mcpUrl, group.trim());
  const existing = roles ? [] : peers.filter(g => g.client === client && (g.via ?? "native") === via && ((client !== "custom" && !acp) || g.name === (name.trim() || clients[client])));
  const groups = [...new Set([settings.groupId, ...members.filter(m => !m.revoked && m.endpoint === settings.mcpUrl).map(m => m.group)])];
  const names = new Set(peers.map(m => m.name));
  let suggested: string = clients[client];
  for (let i = 2; names.has(suggested); i++) suggested = clients[client] + " " + i;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    (roles ? nameField.current : clientField.current)?.focus();
    return () => el.close();
  }, [roles]);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (existing.length || busy || !options.length) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    onCreate({ client, via, group: group.trim(), name: client === "custom" && !roles ? name.trim() : roles ? name.trim() || suggested : acp ? name.trim() || clients[client] : clients[client], access, personal: !roles },
      (canInstallAgent(client) || acp) && submitter?.value !== "manual");
  }
  return <dialog ref={dialog} className="am-dialog" aria-labelledby="add-agent-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <header><div><h2 id="add-agent-title">{roles ? "添加 Agent" : "连接客户端"}</h2><p>接入 {library(settings.mcpUrl)}</p></div>
        <button className="am-close" type="button" aria-label="关闭" disabled={busy} onClick={onClose}>×</button></header>
      <fieldset disabled={busy}>
        {roles && <label>成员名称<input ref={nameField} maxLength={60} value={name} placeholder={suggested} onChange={e => setName(e.target.value)}/></label>}
        <label>查找 Agent<input type="search" placeholder="输入名称筛选" value={filter} onChange={e => {
          const next = e.target.value;
          setFilter(next);
          const matches = optionsFor(next);
          if (matches.length && !matches.includes(client)) setClient(matches[0]);
        }}/></label>
        <label>客户端<select disabled={!options.length} ref={clientField} value={client} onChange={e => setClient(e.target.value as Client)}>{options.map(key => <option key={key} value={key}>{clients[key]}</option>)}</select></label>
        {client === "custom" && !roles && <label>Agent 名称<input required maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="例如 我的研究助手"/></label>}
        {!options.length && <p role="status">没有匹配的 Agent。清除搜索即可重新选择。</p>}
        {!!options.length && supportsAcp(client) && !usesAcp(client) && <label>接入位置<select value={via} onChange={e => setBot(e.target.value === "acp")}>
          <option value="native">本机客户端</option><option value="acp">单个 Bot（Codync / ACP）</option></select></label>}
        {!!options.length && acp && !roles && <label>Bot 名称<input value={name} onChange={e => setName(e.target.value)} placeholder={clients[client]} maxLength={60}/></label>}
        {!!options.length && <p className="am-note">{agentMethod(client, via)}{client === "pi" ? " · 需要 Pi 0.99 或更高版本" : ""}</p>}
        {client === "custom" && <p className="am-note">适用于支持本机 MCP 标准输入输出（stdio）的 Agent。</p>}
        {roles && <><label>记忆分组<input required list="agent-groups" value={group} onChange={e => setGroup(e.target.value)} spellCheck={false}/>
          <datalist id="agent-groups">{groups.map(g => <option key={g}>{g}</option>)}</datalist></label>
          <p className="am-note">{peers.length ? "将与 " + peers.slice(0, 3).map(m => m.name).join("、") + (peers.length > 3 ? " 等 " + peers.length + " 位成员" : "") + " 共享此分组的记忆。" : "这是此分组的第一位成员。"}</p></>}
        {!existing.length && <label>权限<select value={access} onChange={e => setAccess(e.target.value as NewAgent["access"])}><option value="read">只读 · 检索和查看原文</option><option value="write">读写 · 也可添加记忆</option></select></label>}
      </fieldset>
      {!!options.length && (existing.length ? <div><p className="am-note">此客户端已配置，可打开已有连接继续。</p>
        {existing.map(g => <button key={g.id} className="text-button" type="button" onClick={() => onExisting(g)}>查看 {g.name} 的连接</button>)}</div> :
        <><p className="am-note">{acp ? "生成专用启动命令后，在目标 Bot 的 Agent 设置中应用，新会话就会收到这份 MCP 授权。" : "在本机此客户端启用后，新会话即可使用这份授权。"}</p>
          <footer>{(canInstallAgent(client) || acp) && <button className="btn" disabled={busy} value="install">{busy ? "正在处理…" : acp ? "创建专用启动器" : roles ? "添加并安装" : "安装到客户端"}</button>}
            <button className={canInstallAgent(client) || acp ? "btn btn-ghost" : "btn"} disabled={busy} value="manual">{acp ? "手动启动命令" : canInstallAgent(client) ? "手动配置" : "生成接入配置"}</button></footer></>)}
      {error && <p role="alert" className="am-error">{error}</p>}
    </form>
  </dialog>;
}
