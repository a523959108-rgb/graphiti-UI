import { useEffect, useState } from "react";
import {
  AS_OF_LABEL,
  SAVED_QUERY_STORAGE_KEY,
  forgetSavedQuery,
  loadSavedQueries,
  rememberSavedQuery,
  saveSavedQueries,
  type SavedQuery,
  type SavedQueryDraft,
  type SavedQueryStore,
  type SavedQueryTarget,
} from "@graphiti-ui/domain";
import "./p2.css";

function browserStore(): { store: SavedQueryStore; persistent: boolean } {
  let memory: string | null = null;
  let persistent = true;
  try {
    window.localStorage.getItem(SAVED_QUERY_STORAGE_KEY);
  } catch {
    persistent = false;
  }
  return {
    persistent,
    store: {
      read: () => {
        if (!persistent) return memory;
        try {
          return window.localStorage.getItem(SAVED_QUERY_STORAGE_KEY);
        } catch {
          persistent = false;
          return memory;
        }
      },
      write: (serialized) => {
        memory = serialized;
        if (!persistent) return;
        try {
          window.localStorage.setItem(SAVED_QUERY_STORAGE_KEY, serialized);
        } catch {
          persistent = false;
        }
      },
    },
  };
}

export function SavedQueryList({
  draft,
  onRerun,
  targets,
}: {
  draft: SavedQueryDraft;
  onRerun: (saved: SavedQuery) => void;
  targets?: readonly SavedQueryTarget[];
}) {
  const [holder] = useState(browserStore);
  const [items, setItems] = useState<SavedQuery[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      setItems(loadSavedQueries(holder.store));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "收藏记录无法读取");
    }
  }, [holder.store]);

  function refresh() {
    setItems(loadSavedQueries(holder.store));
  }

  const visible = targets ? items.filter((item) => targets.includes(item.target)) : items;

  return (
    <section className="p2-panel" aria-label="收藏的查询">
      <h3>收藏的查询</h3>
      <p className="p2-note">
        保存查询词、分组和筛选条件。重跑会用原来的查询再搜一次，截至日期仍只筛选已经返回的结果。收藏写在本机浏览器里，不进仓库。
        {holder.persistent ? "" : " 当前无法使用本地存储，收藏只留在这次打开的页面里。"}
      </p>
      <div className="p2-row">
        <label>
          收藏名称
          <input aria-label="收藏名称" value={name} placeholder="可留空，用查询词命名" onChange={(event) => setName(event.target.value)} />
        </label>
        <button
          className="btn"
          type="button"
          onClick={() => {
            setError(null);
            try {
              rememberSavedQuery(holder.store, { ...draft, name: name.trim() || draft.name });
              refresh();
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : "无法保存收藏");
            }
          }}
        >
          收藏当前查询
        </button>
        <button
          className="btn btn-ghost"
          type="button"
          onClick={() => {
            saveSavedQueries(holder.store, []);
            setItems([]);
            setError(null);
          }}
        >
          清除本机收藏
        </button>
      </div>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {visible.length === 0 ? <p className="hint">还没有收藏。</p> : null}
      <ul className="p2-list">
        {visible.map((item) => (
          <li key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <p className="meta">
                {item.target === "facts" ? "事实" : item.target === "nodes" ? "节点" : item.target === "episodes" ? "近期片段" : "图谱"}
                {item.query ? ` · ${item.query}` : ""} · 分组 {item.groupId} · {item.limit} 条
                {item.filters.asOfDate
                  ? ` · 截至 ${item.filters.asOfDate}（${item.filters.phases.map((phase) => AS_OF_LABEL[phase]).join("、")}）`
                  : " · 不按日期筛选"}
                {item.filters.showInactive ? " · 显示已失效边" : ""}
                {item.filters.disabledLabels.length > 0 ? ` · 关掉 ${item.filters.disabledLabels.join("、")}` : ""}
              </p>
            </div>
            <div className="button-row">
              <button className="btn" type="button" onClick={() => onRerun(item)}>
                重跑
              </button>
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => {
                  forgetSavedQuery(holder.store, item.id);
                  refresh();
                }}
              >
                删除
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
