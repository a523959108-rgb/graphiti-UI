import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Settings } from "@graphiti-ui/domain";
import { clients, library, sameGroup, type Client, type Member } from "./agentMembers";

export type NewAgent = Pick<Member, "name" | "client" | "group" | "access">;
type Props = { members: Member[]; settings: Settings; initialGroup: string; busy: boolean; error: string;
  onClose: () => void; onCreate: (input: NewAgent, install: boolean) => void };

export function AddAgentDialog({ members, settings, initialGroup, busy, error, onClose, onCreate }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [client, setClient] = useState<Client>("codex");
  const [name, setName] = useState("");
  const [group, setGroup] = useState(initialGroup);
  const [access, setAccess] = useState<NewAgent["access"]>("read");
  const peers = sameGroup(members, settings.mcpUrl, group.trim());
  const groups = [...new Set([settings.groupId, ...members.filter(m => !m.revoked && m.endpoint === settings.mcpUrl).map(m => m.group)])];
  const names = new Set(peers.map(m => m.name));
  let suggested = clients[client];
  for (let i = 2; names.has(suggested); i++) suggested = clients[client] + " " + i;
  useEffect(() => { const el = dialog.current!; el.showModal(); nameField.current?.focus(); return () => el.close(); }, []);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    onCreate({ client, group: group.trim(), name: name.trim() || suggested, access }, submitter?.value !== "manual");
  }
  return <dialog ref={dialog} className="am-dialog" aria-labelledby="add-agent-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <header><div><h2 id="add-agent-title">添加 Agent</h2><p>接入 {library(settings.mcpUrl)}</p></div>
        <button className="am-close" type="button" aria-label="关闭" disabled={busy} onClick={onClose}>×</button></header>
      <fieldset disabled={busy}>
        <label>成员名称<input ref={nameField} maxLength={60} value={name} placeholder={suggested} onChange={e => setName(e.target.value)}/></label>
        <label>客户端<select value={client} onChange={e => setClient(e.target.value as Client)}>{Object.entries(clients).map(([key,title]) => <option key={key} value={key}>{title}</option>)}</select></label>
        <label>记忆分组<input required list="agent-groups" value={group} onChange={e => setGroup(e.target.value)} spellCheck={false}/>
          <datalist id="agent-groups">{groups.map(g => <option key={g} value={g}/>)}</datalist></label>
        <p className="am-note">{peers.length ? "将与 " + peers.slice(0, 3).map(m => m.name).join("、") + (peers.length > 3 ? " 等 " + peers.length + " 位成员" : "") + " 共享此分组的记忆。" : "这是此分组的第一位成员。"}</p>
        <label>权限<select value={access} onChange={e => setAccess(e.target.value as NewAgent["access"])}><option value="read">只读 · 检索和查看原文</option><option value="write">读写 · 也可添加记忆</option></select></label>
      </fieldset>
      <p className="am-note">自动安装会修改本机当前用户的客户端配置。同一客户端的其他会话也可使用此授权。</p>
      {error && <p role="alert" className="am-error">{error}</p>}
      <footer><button className="btn" disabled={busy} value="install">{busy ? "正在添加…" : "添加并安装"}</button>
        <button className="btn btn-ghost" disabled={busy} value="manual">手动配置</button></footer>
    </form>
  </dialog>;
}
