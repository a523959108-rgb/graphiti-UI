import { useState } from "react";
import type { Settings } from "@graphiti-ui/domain";
import { api } from "../api";

export function WritePage({
  settings,
  liveConnected,
  onOpenGraph,
}: {
  settings: Settings | null;
  liveConnected: boolean;
  onOpenGraph: (query: string, highlight: string | null, groupId?: string) => void;
}) {
  const sample = settings?.mode === "sample";
  const disconnected = !sample && !liveConnected;
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [source, setSource] = useState("text");
  const [sourceDescription, setSourceDescription] = useState("graphiti-console");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await api<{ message: string }>("/api/memory", {
        method: "POST",
        body: JSON.stringify({ name, body, source, sourceDescription, groupId }),
      });
      setMessage(result.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "写入失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <div className="page-head">
        <h2>写入</h2>
        <p>
          {sample
            ? "当前是样例模式。这条记忆只留在本进程内存里。"
            : disconnected
              ? "实时模式还没有连上 Graphiti。写入已禁用，不会把这条记忆改存到样例里。"
              : "调用已有 MCP 的 add_memory。服务端先入队，再在后台抽取实体和关系，所以不会立刻出现在搜索里。"}
        </p>
      </div>
      <form
        className="card stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label>
          名称
          <input value={name} placeholder="例如：今日备忘" onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          内容
          <textarea
            rows={8}
            value={body}
            placeholder="用完整的句子写下要记住的事实。"
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <div className="form-grid">
          <label>
            来源类型
            <select value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="text">text 普通文本</option>
              <option value="message">message 对话</option>
              <option value="json">json 结构化文本</option>
            </select>
          </label>
          <label>
            来源说明
            <input value={sourceDescription} onChange={(event) => setSourceDescription(event.target.value)} />
          </label>
          <label>
            group_id
            <input value={groupId} onChange={(event) => setGroupId(event.target.value)} />
          </label>
        </div>
        <div className="button-row end">
          <button className="btn" type="submit" disabled={busy || disconnected}>
            {busy ? "提交中" : sample ? "写入样例" : "写入"}
          </button>
        </div>
      </form>
      {message ? (
        <div className="banner banner-green">
          <p>{message}</p>
          <button type="button" className="btn btn-ghost" onClick={() => onOpenGraph(name, null, groupId)}>
            用该名称刷新图谱
          </button>
        </div>
      ) : null}
      {error ? <div className="banner banner-danger">{error}</div> : null}
    </section>
  );
}
