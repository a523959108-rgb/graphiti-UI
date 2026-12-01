import { useEffect, useState } from "react";
import {
  SAMPLE_CITATION_BURIED,
  SAMPLE_CITATION_QUERY,
  SAMPLE_CITATION_TOP_K,
  createCitationSampleDraft,
  type MemoryFact,
  type Settings,
  type TaskCitationSnapshot,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { CitationCheckPanel } from "./CitationCheckPanel";

/**
 * 独立样例页。草稿只存在这次页面状态里，用来看五类核实结果。
 * 任务预览页应渲染 CitationCheckPanel，而不是整页替换自己的草稿存储。
 */
export function CitationSamplePage() {
  const [snapshots, setSnapshots] = useState<TaskCitationSnapshot[]>(() => createCitationSampleDraft());
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchFacts, setSearchFacts] = useState<MemoryFact[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<Settings>("/api/settings")
      .then((next) => {
        if (!cancelled) setSettings(next);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setSettingsError(caught instanceof Error ? caught.message : "读不到设置");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function searchTopK() {
    setSearchBusy(true);
    setSearchError(null);
    try {
      const body = await api<{ facts: MemoryFact[] }>("/api/query/facts", {
        method: "POST",
        body: JSON.stringify({ query: SAMPLE_CITATION_QUERY, groupId: "main", limit: SAMPLE_CITATION_TOP_K }),
      });
      setSearchFacts(body.facts);
    } catch (caught) {
      setSearchError(caught instanceof Error ? caught.message : "搜索失败");
    } finally {
      setSearchBusy(false);
    }
  }

  const buriedInSearch = searchFacts?.some((fact) => fact.uuid === SAMPLE_CITATION_BURIED) ?? false;

  return (
    <div className="citation-page">
      <section className="card citation-intro">
        <h2>样例草稿</h2>
        <p>
          下面五条是保存草稿时记下的快照。核实会按原来的分组和事实 UUID 读取当前事实，不会用「{SAMPLE_CITATION_QUERY}」的 Top{" "}
          {SAMPLE_CITATION_TOP_K} 来判断引用还在不在。
        </p>
        <ul>
          <li>仍有效：快照和当前事实一致。</li>
          <li>后来失效：保存时还没有失效时间，现在失效时间已经到了，原文和来源也换了。</li>
          <li>主动选作历史背景：保存时就选定的背景，和后来才失效的引用分开显示。</li>
          <li>服务超时：按 UUID 再读会超时，旧快照留着。</li>
          <li>跌出 Top {SAMPLE_CITATION_TOP_K}：搜索带不回这条，按 UUID 仍能核实为仍有效。</li>
        </ul>
        {settingsError ? <p className="banner banner-danger">{settingsError}</p> : null}
        {settings && settings.mode !== "sample" ? (
          <p className="citation-status">
            当前是实时模式。这五条样例只在样例内存里对得上。请先在状态页把模式改成「样例」再核实。实时模式下会按 UUID 询问本机 MCP。
          </p>
        ) : null}
        {settings?.mode === "sample" ? <p className="citation-meta">当前是样例模式，核实不会发到 Graphiti。</p> : null}
      </section>
      <CitationCheckPanel snapshots={snapshots} onDraftChange={setSnapshots} />
      <section className="card">
        <h3>Top {SAMPLE_CITATION_TOP_K} 对照</h3>
        <p className="citation-meta">
          同一句「{SAMPLE_CITATION_QUERY}」只取前 {SAMPLE_CITATION_TOP_K} 条。跌出这个范围的事实 UUID 是{" "}
          <span className="mono">{SAMPLE_CITATION_BURIED}</span>
          。引用检查不看这次搜索。
        </p>
        <button type="button" className="btn btn-ghost" onClick={() => void searchTopK()} disabled={searchBusy}>
          {searchBusy ? "正在搜索…" : `搜索 Top ${SAMPLE_CITATION_TOP_K}`}
        </button>
        {searchError ? <p className="banner banner-danger">{searchError}</p> : null}
        {searchFacts ? (
          <>
            <p className="citation-status">
              {buriedInSearch
                ? "这次 Top K 里出现了那条事实。请把条数保持在样例约定的上限后再看。"
                : "这次 Top K 里没有那条事实。回到上面的核实结果，它仍可以是「仍有效」。"}
            </p>
            <ol className="citation-rank">
              {searchFacts.map((fact, index) => (
                <li key={fact.uuid}>
                  <span className="mono">{index + 1}</span> <span className="mono citation-uuid">{fact.uuid}</span>
                  <span>{fact.fact}</span>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </section>
      <section className="card" aria-label="当前草稿快照">
        <h3>当前草稿快照</h3>
        <p className="citation-meta">更新草稿之后，这里换成用户确认过的依据。没有点更新的，以及无法核实的，仍是原来的快照。</p>
        <ul className="citation-draft">
          {snapshots.map((snapshot) => (
            <li key={`${snapshot.groupId}:${snapshot.factUuid}`}>
              <p className="mono citation-uuid">
                {snapshot.groupId} · {snapshot.factUuid}
                {snapshot.historicalBackground ? " · 当时主动选作历史背景" : ""}
              </p>
              <p>{snapshot.fact}</p>
              <p className="citation-meta">
                有效期 {snapshot.validAt ? formatBeijing(snapshot.validAt) : "没有生效时间"} 至{" "}
                {snapshot.invalidAt ? formatBeijing(snapshot.invalidAt) : "没有失效时间"}
              </p>
              <p className="citation-meta mono">来源 {snapshot.episodeUuids.join("、") || "无"}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
