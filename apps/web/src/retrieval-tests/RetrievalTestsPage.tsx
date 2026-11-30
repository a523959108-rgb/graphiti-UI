import { useEffect, useState, type FormEvent } from "react";
import {
  RETRIEVAL_OUTCOME_LABEL,
  SAMPLE_MCP_TIMEOUT_QUERY,
  SAMPLE_RETRIEVAL_RANK,
  type RetrievalCase,
  type RetrievalExpectation,
  type Settings,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import type { GraphIntent } from "../intent";
import "./retrieval.css";

export function RetrievalTestsPage({
  settings,
  onOpenGraph,
}: {
  settings: Settings | null;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
}) {
  const [cases, setCases] = useState<RetrievalCase[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
  const [topK, setTopK] = useState(10);
  const [uuid, setUuid] = useState("");

  useEffect(() => {
    const next = settings?.groupId;
    if (!next) return;
    setGroupId((current) => (current === "main" ? next : current));
  }, [settings?.groupId]);

  async function refresh() {
    const body = await api<{ cases: RetrievalCase[] }>("/api/retrieval-tests");
    setCases(body.cases);
    setError(null);
  }

  useEffect(() => {
    refresh()
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "读不到检索测试");
      })
      .finally(() => setLoading(false));
  }, []);

  async function rerun() {
    setRunning(true);
    setError(null);
    try {
      const body = await api<{ cases: RetrievalCase[] }>("/api/retrieval-tests/run", { method: "POST" });
      setCases(body.cases);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "重跑失败");
    } finally {
      setRunning(false);
    }
  }

  async function addExpectation(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api("/api/retrieval-tests/expectations", {
        method: "POST",
        body: JSON.stringify({ query, groupId, topK, uuid }),
      });
      setUuid("");
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能记入预期");
    } finally {
      setSaving(false);
    }
  }

  async function changeTopK(item: RetrievalCase, next: number) {
    if (!Number.isFinite(next) || next === item.topK) return;
    setError(null);
    try {
      await api(`/api/retrieval-tests/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ topK: next }),
      });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能改 Top K");
    }
  }

  async function cancelExpectation(item: RetrievalCase, exp: RetrievalExpectation) {
    setError(null);
    try {
      await api(`/api/retrieval-tests/${item.id}/expectations/${encodeURIComponent(exp.uuid)}`, { method: "DELETE" });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能取消预期");
    }
  }

  async function removeCase(item: RetrievalCase) {
    setError(null);
    try {
      await api(`/api/retrieval-tests/${item.id}`, { method: "DELETE" });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能删除用例");
    }
  }

  function openFact(item: RetrievalCase, exp: RetrievalExpectation) {
    onOpenGraph({
      kind: "fact",
      query: item.query === SAMPLE_MCP_TIMEOUT_QUERY ? "" : item.query,
      highlight: exp.uuid,
      groupId: item.groupId,
      sourceTab: "facts",
      limit: item.topK,
    });
  }

  return (
    <section className="page retrieval-page">
      <div className="page-head">
        <h2>检索测试</h2>
        <p>
          把一次事实查询里的结果记成预期命中，再整组重跑。命中表示该 UUID 出现在返回列表里，而且名次不超过 Top K，排名从 1 计。
          请求失败不会当成未命中，也不会改掉上次排名。时间用北京时间。
        </p>
      </div>
      <p className="hint">
        样例可搜分组 lab 的「实验室」，或查询「检索探针」（甲到丁的顺序固定）。查询词「（样例）MCP 超时」会让这次搜索失败，用来看请求失败，不会连接真实 MCP。
      </p>
      <div className="button-row">
        <button className="btn" type="button" disabled={running || cases.length === 0} onClick={() => void rerun()}>
          {running ? "重跑中…" : "重跑全部用例"}
        </button>
      </div>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {loading ? <p className="hint">正在读取用例…</p> : null}
      {!loading && cases.length === 0 ? (
        <p className="hint">还没有用例。在查询页的事实结果上点「设为预期命中」，或在下面添加。</p>
      ) : null}
      <div className="results">
        {cases.map((item) => (
          <article key={item.id} className="card retrieval-case">
            <div className="split">
              <h3>「{item.query}」</h3>
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => void removeCase(item)}>
                删除用例
              </button>
            </div>
            <dl className="facts">
              <div>
                <dt>分组</dt>
                <dd className="mono-inline">{item.groupId}</dd>
              </div>
              <div>
                <dt>Top K</dt>
                <dd>
                  <input
                    className="retrieval-k"
                    aria-label={`${item.query} 的 Top K`}
                    type="number"
                    min={1}
                    max={80}
                    key={`${item.id}-${item.topK}`}
                    defaultValue={item.topK}
                    onBlur={(event) => void changeTopK(item, Number(event.target.value))}
                  />
                </dd>
              </div>
              <div>
                <dt>上次重跑</dt>
                <dd>{item.lastRanAt ? formatBeijing(item.lastRanAt) : "尚未运行"}</dd>
              </div>
            </dl>
            {item.lastError ? <div className="banner banner-danger">{item.lastError}</div> : null}
            <div className="results">
              {item.expectations.map((exp) => (
                <div key={exp.uuid} className="result">
                  <div className="result-head">
                    <div className="badge-row">
                      <span className={pillClass(exp)}>{exp.outcome ? RETRIEVAL_OUTCOME_LABEL[exp.outcome] : "尚未运行"}</span>
                      {exp.name ? <span className="tag-pill">{exp.name}</span> : null}
                    </div>
                  </div>
                  <button type="button" className="retrieval-open" onClick={() => openFact(item, exp)}>
                    <strong>{exp.fact || "查看这条事实和来源"}</strong>
                    <span className="mono">{exp.uuid}</span>
                  </button>
                  <dl className="facts">
                    <div>
                      <dt>当前排名</dt>
                      <dd>{currentRankText(exp)}</dd>
                    </div>
                    <div>
                      <dt>上次排名</dt>
                      <dd>{exp.previousRank == null ? "无" : `第 ${exp.previousRank} 名`}</dd>
                    </div>
                  </dl>
                  <div className="button-row">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => openFact(item, exp)}>
                      查看事实与来源
                    </button>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => void cancelExpectation(item, exp)}>
                      取消这条预期
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </article>
        ))}
      </div>
      <form className="card stack retrieval-add" onSubmit={(event) => void addExpectation(event)}>
        <label>
          查询词
          <input aria-label="检索测试查询词" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label>
          分组
          <input aria-label="检索测试分组" value={groupId} onChange={(event) => setGroupId(event.target.value)} />
        </label>
        <label>
          Top K
          <input
            aria-label="检索测试 Top K"
            type="number"
            min={1}
            max={80}
            value={topK}
            onChange={(event) => setTopK(Number(event.target.value))}
          />
        </label>
        <label>
          事实 UUID
          <input
            aria-label="事实 UUID"
            className="mono"
            value={uuid}
            placeholder={SAMPLE_RETRIEVAL_RANK[2]}
            onChange={(event) => setUuid(event.target.value)}
          />
        </label>
        <div className="query-submit">
          <button className="btn" type="submit" disabled={saving}>
            {saving ? "保存中…" : "设为预期命中"}
          </button>
        </div>
      </form>
      <p className="hint">同一查询词、分组和 Top K 会并进同一条用例。已经在列表里的 UUID 不会重复。</p>
    </section>
  );
}

function pillClass(exp: RetrievalExpectation): string {
  if (exp.outcome === "hit") return "retrieval-pill retrieval-pill-hit";
  if (exp.outcome === "miss") return "retrieval-pill retrieval-pill-miss";
  if (exp.outcome === "failed") return "retrieval-pill retrieval-pill-failed";
  return "retrieval-pill";
}

function currentRankText(exp: RetrievalExpectation): string {
  if (exp.outcome === "hit" && exp.rank != null) return `第 ${exp.rank} 名`;
  if (exp.outcome === "miss") return "无（未进 Top K）";
  if (exp.outcome === "failed") return "无（请求失败）";
  return "无";
}
