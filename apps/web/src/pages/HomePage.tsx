import { useEffect, useState } from "react";
import type { MemoryEpisode, Settings } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";

interface HomeProps {
  settings: Settings | null;
  connected: boolean;
  connectionFailed: boolean;
  onSearch: (query: string, groupId: string) => void;
  onWrite: () => void;
  onStatus: () => void;
  onEpisode: (episode: MemoryEpisode) => void;
}

export function HomePage({ settings, connected, connectionFailed, onSearch, onWrite, onStatus, onEpisode }: HomeProps) {
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<MemoryEpisode[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const group = settings?.groupId;
  const available = connected || settings?.mode === "sample";

  useEffect(() => {
    let active = true;
    setRecent(null);
    setError("");
    if (available && group) {
      api<{episodes: MemoryEpisode[]}>("/api/query/episodes", {
        method: "POST", body: JSON.stringify({ groupId: group, limit: 5 }),
      }).then(({ episodes }) => { if (active) setRecent(episodes); })
        .catch(() => { if (active) setError("暂时读不到最近记忆。"); });
    }
    return () => { active = false; };
  }, [available, group, retry]);

  return <section className="memory-home">
    <div className="home-heading">
      <div><h1>我的记忆库</h1><p>搜索一条记忆，或记下新的想法。</p></div>
      <button className="btn home-write" type="button" onClick={onWrite}><span aria-hidden="true">＋</span> 写入记忆</button>
    </div>
    <form className="memory-search" role="search" onSubmit={event => {
      event.preventDefault();
      if (query.trim() && group && available) onSearch(query.trim(), group);
    }}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>
      <input id="home-search" type="search" aria-keyshortcuts="Meta+K Control+K" aria-label="搜索记忆" placeholder="输入关键词，或问一个问题…" value={query} onChange={e => setQuery(e.target.value)}/>
      {!query && <kbd className="search-shortcut" aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>}
      <button type="submit" disabled={!query.trim() || !group || !available}>搜索 <span aria-hidden="true">↵</span></button>
    </form>
    <section className="recent-section" aria-labelledby="recent-heading">
      <header><h2 id="recent-heading">最近记忆</h2><span>当前分组 · {group ?? "…"}</span></header>
      {!settings && !connectionFailed ? <p role="status">正在连接记忆库…</p> : !available ? <p>记忆库尚未连接。 <button className="text-button" onClick={onStatus}>查看服务状态</button></p> :
        error ? <p role="status">{error} <button className="text-button" onClick={() => setRetry(n => n + 1)}>重新读取</button></p> :
        !recent ? <p role="status">正在读取最近记忆…</p> :
        !recent.length ? <p>这个分组还没有记忆。 <button className="text-button" onClick={onWrite}>写下第一条</button></p> :
        <ul>{recent.map(ep => <li key={ep.uuid}>
          <button className="recent-row" onClick={() => onEpisode(ep)}>
            <span className="recent-glyph" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M4.5 3.5h8l3 3v10h-11zM12 3.5V7h3M7 10h6M7 13h4"/></svg></span>
            <span className="recent-copy"><strong>{ep.name || "无标题记忆"}</strong><small>{ep.content || ep.source_description}</small></span>
            <time>{formatBeijing(ep.created_at)}</time><span className="recent-arrow" aria-hidden="true">›</span>
          </button>
        </li>)}</ul>}
    </section>
  </section>;
}
