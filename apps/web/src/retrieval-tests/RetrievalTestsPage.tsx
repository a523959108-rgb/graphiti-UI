import { useEffect, useState, type FormEvent } from "react";
import {
  REGRESSION_STATUS_LABEL,
  RETRIEVAL_ACCEPTANCE_RULE,
  RETRIEVAL_OUTCOME_LABEL,
  RETRIEVAL_VERDICT_LABEL,
  SAMPLE_MCP_TIMEOUT_QUERY,
  SAMPLE_RETRIEVAL_RANK,
  groupRetrievalCases,
  retrievalComparison,
  retrievalVerdict,
  type MemoryEpisode,
  type RetrievalCase,
  type RetrievalExpectation,
  type RetrievalFactView,
  type RetrievalOutcome,
  type RetrievalRunView,
  type RetrievalSuiteView,
  type Settings,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { beijingInputToIso, formatBeijing } from "../format";
import type { GraphIntent } from "../intent";
import { Button, StatusLabel } from "../ui";
import { RetrievalRegressionPanel, toneFor, type RegressionResponse } from "./RetrievalRegressionPanel";
import { RetrievalSuitePanel } from "./RetrievalSuitePanel";
import "./retrieval.css";

interface EpisodeTrace {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
}

export function RetrievalTestsPage({
  settings,
  onOpenGraph,
}: {
  settings: Settings | null;
  onOpenGraph: (intent: Omit<GraphIntent, "nonce">) => void;
}) {
  const [cases, setCases] = useState<RetrievalCase[]>([]);
  const [regression, setRegression] = useState<RegressionResponse | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [suiteRunning, setSuiteRunning] = useState(false);
  const [suiteResult, setSuiteResult] = useState<RetrievalSuiteView | null>(null);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [traces, setTraces] = useState<Record<string, EpisodeTrace>>({});
  const [traceBusy, setTraceBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [groupId, setGroupId] = useState(settings?.groupId ?? "main");
  const [topK, setTopK] = useState(10);
  const [uuid, setUuid] = useState("");
  const [title, setTitle] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
  const [includesText, setIncludesText] = useState("");
  const [excludesText, setExcludesText] = useState("");

  useEffect(() => {
    const next = settings?.groupId;
    if (!next) return;
    setGroupId((current) => (current === "main" ? next : current));
  }, [settings?.groupId]);

  async function refresh() {
    const [body, compared] = await Promise.all([
      api<{ cases: RetrievalCase[] }>("/api/retrieval-tests"),
      api<RegressionResponse>("/api/retrieval-tests/regression"),
    ]);
    setCases(body.cases);
    setRegression(compared);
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
      await api<{ cases: RetrievalCase[] }>("/api/retrieval-tests/run", { method: "POST" });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "重跑失败");
    } finally {
      setRunning(false);
    }
  }

  async function runSuite(body: { groupId: string; caseIds?: string[] }) {
    setSuiteRunning(true);
    setError(null);
    try {
      const response = await api<RetrievalSuiteView>("/api/retrieval-tests/run", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setSuiteResult(response);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "按分组运行失败");
    } finally {
      setSuiteRunning(false);
    }
  }

  async function loadSamples() {
    setSeeding(true);
    setError(null);
    try {
      await api<{ cases: RetrievalCase[] }>("/api/retrieval-tests/samples", { method: "POST" });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能载入样例");
    } finally {
      setSeeding(false);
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

  async function addCase(event: FormEvent) {
    event.preventDefault();
    const iso = beijingInputToIso(checkedAt);
    if (iso == null) {
      setError("核对时间要用北京时间，例如 2026-03-15T12:00");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api("/api/retrieval-tests/cases", {
        method: "POST",
        body: JSON.stringify({
          title,
          query,
          groupId,
          topK,
          checkedAt: iso || null,
          includes: linesOf(includesText).map((item) => ({ uuid: item })),
          excludes: linesOf(excludesText).map((item) => ({ uuid: item })),
        }),
      });
      setTitle("");
      setIncludesText("");
      setExcludesText("");
      setCheckedAt("");
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能保存用例");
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

  async function changeCheckedAt(item: RetrievalCase, raw: string) {
    const iso = beijingInputToIso(raw);
    if (iso == null) {
      setError("核对时间要用北京时间，例如 2026-03-15T12:00");
      return;
    }
    const next = iso ? new Date(iso).toISOString() : null;
    if (next === item.checkedAt) return;
    setError(null);
    try {
      await api(`/api/retrieval-tests/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ checkedAt: next }),
      });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能改核对时间");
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

  async function saveBaseline(item: RetrievalCase) {
    setSavingId(item.id);
    setError(null);
    try {
      await api(`/api/retrieval-tests/${item.id}/baseline`, { method: "POST" });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能保存基线");
    } finally {
      setSavingId(null);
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

  function openFact(item: RetrievalCase, factUuid: string) {
    onOpenGraph({
      kind: "fact",
      query: item.query === SAMPLE_MCP_TIMEOUT_QUERY ? "" : item.query,
      highlight: factUuid,
      groupId: item.groupId,
      sourceTab: "facts",
      limit: item.topK,
    });
  }

  function openEpisode(item: RetrievalCase, episodeUuid: string) {
    onOpenGraph({
      kind: "episode",
      query: item.query === SAMPLE_MCP_TIMEOUT_QUERY ? "" : item.query,
      highlight: episodeUuid,
      groupId: item.groupId,
      sourceTab: "episodes",
      limit: item.topK,
    });
  }

  async function traceSources(key: string, item: RetrievalCase, episodes: string[]) {
    if (episodes.length === 0) {
      setError("这条结果没有带来源 UUID");
      return;
    }
    setTraceBusy(key);
    setError(null);
    try {
      const body = await api<EpisodeTrace>("/api/episodes/trace", {
        method: "POST",
        body: JSON.stringify({ groupId: item.groupId, uuids: episodes }),
      });
      setTraces((prev) => ({ ...prev, [key]: body }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能读来源");
    } finally {
      setTraceBusy(null);
    }
  }

  const groups = groupRetrievalCases(cases);

  return (
    <section className="page retrieval-page">
      <div className="page-head">
        <h2>检索测试</h2>
        <p>
          每个分组可以保存多条用例。一条用例记下查询词、Top K、预期命中、预期排除，以及可选的核对时间。可以重跑全部，也可以只跑一个分组里的一条、所选的几条，或该分组的全部。重跑后分列原始检索和当时可作决策的结果。通过与否只看决策层。跑完的结果可以存成基线，下一次按必要证据、有效和失效、Top K 排名、跨分组误召回对照。时间用北京时间。
        </p>
      </div>
      <p className="hint">{RETRIEVAL_ACCEPTANCE_RULE}</p>
      <p className="hint">
        样例可搜分组 lab 的「实验室」，或查询「检索探针」。查询词「（样例）MCP 超时」会让这次搜索失败。三套项目记忆样例分别是两个分组的同名项目、同一项目更换负责人、两条事实有效期重叠；每套都有一条可以通过、一条故意失败。载入会重置这六条，不会删掉你自己的用例。样例只在内存里，不连接 MCP。
      </p>
      <div className="button-row">
        <button className="btn" type="button" disabled={running || cases.length === 0} onClick={() => void rerun()}>
          {running ? "重跑中…" : "重跑全部用例"}
        </button>
        <button className="btn btn-ghost" type="button" disabled={seeding} onClick={() => void loadSamples()}>
          {seeding ? "载入中…" : "载入三套样例"}
        </button>
      </div>
      <RetrievalSuitePanel
        cases={cases}
        extraGroupId={settings?.groupId ?? null}
        running={suiteRunning}
        result={suiteResult}
        regression={regression}
        savingId={savingId}
        onRun={(body) => void runSuite(body)}
        onSave={(item) => void saveBaseline(item)}
      />
      {error ? <div className="banner banner-danger">{error}</div> : null}
      <RetrievalRegressionPanel cases={cases} regression={regression} savingId={savingId} onSave={(item) => void saveBaseline(item)} />
      {loading ? <p className="hint">正在读取用例…</p> : null}
      {!loading && cases.length === 0 ? (
        <p className="hint">还没有用例。可以载入三套样例，在查询页把事实设为预期命中，或在下面添加。</p>
      ) : null}
      {groups.map((group) => (
        <section key={group.groupId} className="retrieval-group">
          <div className="split">
            <h3>
              分组 <span className="mono-inline">{group.groupId}</span>
            </h3>
            <p className="hint">{group.cases.length} 条用例</p>
          </div>
          <div className="results">
            {group.cases.map((item) => (
              <CaseCard
                key={item.id}
                item={item}
                report={regression?.reports.find((report) => report.caseId === item.id) ?? null}
                saving={savingId === item.id}
                traces={traces}
                traceBusy={traceBusy}
                onTopK={(next) => void changeTopK(item, next)}
                onCheckedAt={(raw) => void changeCheckedAt(item, raw)}
                onSave={() => void saveBaseline(item)}
                onRemove={() => void removeCase(item)}
                onCancel={(exp) => void cancelExpectation(item, exp)}
                onOpenFact={(factUuid) => openFact(item, factUuid)}
                onOpenEpisode={(episodeUuid) => openEpisode(item, episodeUuid)}
                onTrace={(key, episodes) => void traceSources(key, item, episodes)}
              />
            ))}
          </div>
        </section>
      ))}
      <form className="card stack retrieval-add" onSubmit={(event) => void addCase(event)}>
        <h3>保存一条验收用例</h3>
        <label>
          标题
          <input aria-label="验收用例标题" value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          查询词
          <input aria-label="验收用例查询词" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label>
          分组
          <input aria-label="验收用例分组" value={groupId} onChange={(event) => setGroupId(event.target.value)} />
        </label>
        <label>
          Top K
          <input
            aria-label="验收用例 Top K"
            type="number"
            min={1}
            max={80}
            value={topK}
            onChange={(event) => setTopK(Number(event.target.value))}
          />
        </label>
        <label>
          核对时间（北京时间，可空）
          <input
            aria-label="核对时间"
            type="datetime-local"
            value={checkedAt}
            onChange={(event) => setCheckedAt(event.target.value)}
          />
        </label>
        <label>
          预期命中 UUID，每行一个
          <textarea
            aria-label="预期命中 UUID"
            className="mono"
            rows={3}
            value={includesText}
            placeholder={SAMPLE_RETRIEVAL_RANK[0]}
            onChange={(event) => setIncludesText(event.target.value)}
          />
        </label>
        <label>
          预期排除 UUID，每行一个
          <textarea
            aria-label="预期排除 UUID"
            className="mono"
            rows={3}
            value={excludesText}
            onChange={(event) => setExcludesText(event.target.value)}
          />
        </label>
        <div className="query-submit">
          <button className="btn" type="submit" disabled={saving}>
            {saving ? "保存中…" : "保存这条用例"}
          </button>
        </div>
      </form>
      <form className="card stack retrieval-legacy" onSubmit={(event) => void addExpectation(event)}>
        <h3>只记一条预期命中</h3>
        <p className="hint">同一查询词、分组和 Top K 的这类旧用例仍会并在一起。已经在列表里的 UUID 不会重复。</p>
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
          <button className="btn btn-ghost" type="submit" disabled={saving}>
            {saving ? "保存中…" : "设为预期命中"}
          </button>
        </div>
      </form>
    </section>
  );
}

function CaseCard({
  item,
  report,
  saving,
  traces,
  traceBusy,
  onTopK,
  onCheckedAt,
  onSave,
  onRemove,
  onCancel,
  onOpenFact,
  onOpenEpisode,
  onTrace,
}: {
  item: RetrievalCase;
  report: RegressionResponse["reports"][number] | null;
  saving: boolean;
  traces: Record<string, EpisodeTrace>;
  traceBusy: string | null;
  onTopK: (next: number) => void;
  onCheckedAt: (raw: string) => void;
  onSave: () => void;
  onRemove: () => void;
  onCancel: (exp: RetrievalExpectation) => void;
  onOpenFact: (uuid: string) => void;
  onOpenEpisode: (uuid: string) => void;
  onTrace: (key: string, episodes: string[]) => void;
}) {
  const verdict = retrievalVerdict(item);
  const comparison = retrievalComparison(item);
  const stale = item.lastRun != null && item.lastRun.checkedAt !== item.checkedAt;
  return (
    <article className="card retrieval-case">
      <div className="split">
        <h3>{item.title || `「${item.query}」`}</h3>
        <span className="regression-metrics">
          <span className={verdictClass(verdict)}>{RETRIEVAL_VERDICT_LABEL[verdict]}</span>
          {report ? <StatusLabel tone={toneFor(report.status)}>{REGRESSION_STATUS_LABEL[report.status]}</StatusLabel> : null}
        </span>
      </div>
      {item.title ? <p className="hint">查询词「{item.query}」</p> : null}
      {item.demonstration === "pass" ? <div className="banner banner-green">这套样例按决策层可以通过。</div> : null}
      {item.demonstration === "fail" ? (
        <div className="banner banner-amber">故意失败：预期写错了，用来看漏召回或错误纳入。</div>
      ) : null}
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
              aria-label={`${item.title || item.query} 的 Top K`}
              type="number"
              min={1}
              max={80}
              key={`${item.id}-${item.topK}`}
              defaultValue={item.topK}
              onBlur={(event) => onTopK(Number(event.target.value))}
            />
          </dd>
        </div>
        <div>
          <dt>核对时间</dt>
          <dd>
            <input
              aria-label={`${item.title || item.query} 的核对时间`}
              type="datetime-local"
              key={`${item.id}-${item.checkedAt ?? "none"}`}
              defaultValue={isoToBeijingInput(item.checkedAt)}
              onBlur={(event) => onCheckedAt(event.target.value)}
            />
          </dd>
        </div>
        <div>
          <dt>上次重跑</dt>
          <dd>{item.lastRanAt ? formatBeijing(item.lastRanAt) : "尚未运行"}</dd>
        </div>
      </dl>
      {item.checkedAt ? <p className="hint">决策层按 {formatBeijing(item.checkedAt)} 判断当时是否有效。</p> : (
        <p className="hint">没有核对时间。决策层用每次重跑当时的时刻。</p>
      )}
      {stale ? <p className="hint">核对时间已经改过，下面仍是上一次的结果。再跑一次才会按新时间重算。</p> : null}
      {item.lastError ? <div className="banner banner-danger">{item.lastError}</div> : null}
      <div className="results">
        {item.expectations.map((exp) => (
          <ExpectationRow key={exp.uuid} item={item} exp={exp} onOpenFact={onOpenFact} onCancel={onCancel} />
        ))}
      </div>
      <ComparisonBlock comparisonKind={comparison.kind} current={comparison.current} baseline={comparison.baseline} />
      {verdict === "error" && item.lastRun ? (
        <p className="hint">下面两层是上一次请求成功时留下的，不是这次失败返回的结果。</p>
      ) : null}
      {item.lastRun ? (
        <div className="retrieval-layers">
          <FactLayer
            title="原始检索结果"
            note="查询返回的 Top K。尚未生效和已失效的事实也留在这里。"
            facts={item.lastRun.raw}
            item={item}
            traces={traces}
            traceBusy={traceBusy}
            onOpenFact={onOpenFact}
            onOpenEpisode={onOpenEpisode}
            onTrace={onTrace}
          />
          <FactLayer
            title="当时可作决策"
            note="只留下核对时间上当时有效的事实。通过与否看这一层。"
            facts={item.lastRun.decision}
            item={item}
            traces={traces}
            traceBusy={traceBusy}
            onOpenFact={onOpenFact}
            onOpenEpisode={onOpenEpisode}
            onTrace={onTrace}
          />
        </div>
      ) : (
        <p className="hint">重跑之后，这里会分列原始检索结果和当时可作决策的结果。</p>
      )}
      <div className="button-row">
        <Button variant="secondary" disabled={verdict === "error" || item.lastRun == null} loading={saving} onClick={onSave}>
          把这次运行存为基线
        </Button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onRemove}>
          删除用例
        </button>
      </div>
    </article>
  );
}

function ExpectationRow({
  item,
  exp,
  onOpenFact,
  onCancel,
}: {
  item: RetrievalCase;
  exp: RetrievalExpectation;
  onOpenFact: (uuid: string) => void;
  onCancel: (exp: RetrievalExpectation) => void;
}) {
  const decision = exp.decisionOutcome;
  return (
    <div className="result">
      <div className="result-head">
        <div className="badge-row">
          <span className="tag-pill">{exp.role === "exclude" ? "预期排除" : "预期命中"}</span>
          {decision ? (
            <span className={pillClass(decision)}>决策层 · {RETRIEVAL_OUTCOME_LABEL[decision]}</span>
          ) : (
            <span className={pillClass(exp.outcome)}>{exp.outcome ? `原始 · ${RETRIEVAL_OUTCOME_LABEL[exp.outcome]}` : "尚未运行"}</span>
          )}
          {decision && exp.outcome ? (
            <span className={pillClass(exp.outcome)}>原始 · {RETRIEVAL_OUTCOME_LABEL[exp.outcome]}</span>
          ) : null}
          {exp.name ? <span className="tag-pill">{exp.name}</span> : null}
        </div>
      </div>
      <button type="button" className="retrieval-open" onClick={() => onOpenFact(exp.uuid)}>
        <strong>{exp.fact || "查看这条事实和来源"}</strong>
        <span className="mono">{exp.uuid}</span>
      </button>
      <dl className="retrieval-ranks">
        <div>
          <dt>决策层排名</dt>
          <dd>{rankText(exp.decisionOutcome, exp.decisionRank)}</dd>
        </div>
        <div>
          <dt>原始排名</dt>
          <dd>{rankText(exp.outcome, exp.rank)}</dd>
        </div>
        <div>
          <dt>上次决策层排名</dt>
          <dd>{exp.previousDecisionRank == null ? "无" : `第 ${exp.previousDecisionRank} 名`}</dd>
        </div>
        <div>
          <dt>上次原始排名</dt>
          <dd>{exp.previousRank == null ? "无" : `第 ${exp.previousRank} 名`}</dd>
        </div>
      </dl>
      <div className="button-row">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenFact(exp.uuid)}>
          查看事实与来源
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => onCancel(exp)}>
          取消这条预期
        </button>
      </div>
      {item.lastRun == null && exp.outcome ? (
        <p className="hint">这是还没有决策层快照的结果。再跑一次会补上两层对照。</p>
      ) : null}
    </div>
  );
}

function ComparisonBlock({
  comparisonKind,
  current,
  baseline,
}: {
  comparisonKind: ReturnType<typeof retrievalComparison>["kind"];
  current: RetrievalRunView | null;
  baseline: RetrievalRunView | null;
}) {
  if (comparisonKind === "none") return <p className="hint">还没有成功运行可以对照。</p>;
  if (comparisonKind === "first-success") {
    return <p className="hint">这是记下的第一次成功运行{current ? `，${formatBeijing(current.ranAt)}` : ""}。再通过一次，或失败之后，才能并排对照。</p>;
  }
  if (!current) {
    return (
      <div className="retrieval-compare">
        <h4>这次请求失败</h4>
        <p className="hint">没有新的检索结果，上次成功运行还留着。</p>
        <RunSummary title="上次成功" run={baseline} />
      </div>
    );
  }
  return (
    <div className="retrieval-compare">
      <h4>{comparisonKind === "against-success" ? "这次对照上次成功运行" : "这次成功对照上一次成功"}</h4>
      <div className="retrieval-layers">
        <RunSummary title="上次成功" run={baseline} />
        <RunSummary title={comparisonKind === "against-success" ? "这次" : "这次成功"} run={current} />
      </div>
    </div>
  );
}

function RunSummary({ title, run }: { title: string; run: RetrievalRunView | null }) {
  if (!run) return <p className="hint">{title}还没有记录。</p>;
  return (
    <div className="retrieval-layer">
      <h4>{title}</h4>
      <p className="hint">
        {formatBeijing(run.ranAt)}
        {run.checkedAt ? ` · 核对 ${formatBeijing(run.checkedAt)}` : " · 按运行时刻"}
      </p>
      <ul className="retrieval-uuid-list">
        {run.decision.length === 0 ? <li>决策层是空的</li> : null}
        {run.decision.map((fact) => (
          <li key={fact.uuid}>
            决策层第 {fact.rank} 名 <span className="mono">{fact.uuid}</span>
          </li>
        ))}
      </ul>
      <ul className="retrieval-uuid-list">
        {run.expectations.map((exp) => (
          <li key={exp.uuid}>
            {exp.role === "exclude" ? "排除" : "命中项"} {RETRIEVAL_OUTCOME_LABEL[exp.decisionOutcome]}{" "}
            <span className="mono">{exp.uuid}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FactLayer({
  title,
  note,
  facts,
  item,
  traces,
  traceBusy,
  onOpenFact,
  onOpenEpisode,
  onTrace,
}: {
  title: string;
  note: string;
  facts: RetrievalFactView[];
  item: RetrievalCase;
  traces: Record<string, EpisodeTrace>;
  traceBusy: string | null;
  onOpenFact: (uuid: string) => void;
  onOpenEpisode: (uuid: string) => void;
  onTrace: (key: string, episodes: string[]) => void;
}) {
  return (
    <div className="retrieval-layer">
      <h4>{title}</h4>
      <p className="hint">{note}</p>
      {facts.length === 0 ? <p className="hint">这一层没有事实。</p> : null}
      {facts.map((fact) => {
        const key = `${item.id}:${title}:${fact.uuid}`;
        const trace = traces[key];
        return (
          <div key={fact.uuid} className="result">
            <div className="badge-row">
              <span className="tag-pill">第 {fact.rank} 名</span>
              {fact.name ? <span className="tag-pill">{fact.name}</span> : null}
            </div>
            <button type="button" className="retrieval-open" onClick={() => onOpenFact(fact.uuid)}>
              <strong>{fact.fact || "查看这条事实"}</strong>
              <span className="mono">{fact.uuid}</span>
            </button>
            <p className="hint">
              生效 {formatBeijing(fact.validAt)} · 失效 {formatBeijing(fact.invalidAt)}
            </p>
            <div className="button-row">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenFact(fact.uuid)}>
                查看事实
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={traceBusy === key}
                onClick={() => onTrace(key, fact.episodes)}
              >
                {traceBusy === key ? "读取来源…" : "查看来源"}
              </button>
            </div>
            {fact.episodes.length === 0 ? <p className="hint">没有来源 UUID。</p> : null}
            <ul className="retrieval-uuid-list">
              {fact.episodes.map((episode) => (
                <li key={episode}>
                  <button type="button" className="retrieval-open" onClick={() => onOpenEpisode(episode)}>
                    <span className="mono">{episode}</span>
                  </button>
                </li>
              ))}
            </ul>
            {trace ? <TraceBody trace={trace} onOpenEpisode={onOpenEpisode} /> : null}
          </div>
        );
      })}
    </div>
  );
}

function TraceBody({
  trace,
  onOpenEpisode,
}: {
  trace: EpisodeTrace;
  onOpenEpisode: (uuid: string) => void;
}) {
  return (
    <div className="retrieval-trace">
      {trace.rangeNote ? <p className="hint">{trace.rangeNote}</p> : null}
      {trace.episodes.map((episode) => (
        <div key={episode.uuid}>
          <button type="button" className="retrieval-open" onClick={() => onOpenEpisode(episode.uuid)}>
            <strong>{episode.name || "片段"}</strong>
            <span className="mono">{episode.uuid}</span>
          </button>
          <p>{episode.content || "这次只读到名称、入库时间和来源说明。"}</p>
          <p className="hint">
            {formatBeijing(episode.created_at)} · {episode.source_description || "没有来源说明"}
          </p>
        </div>
      ))}
      {trace.missing.map((uuid) => (
        <p key={uuid} className="hint">
          读不到正文，UUID 仍保留：<span className="mono">{uuid}</span>
        </p>
      ))}
    </div>
  );
}

function linesOf(value: string): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const line of value.split(/\r?\n/)) {
    const uuid = line.trim();
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    lines.push(uuid);
  }
  return lines;
}

function isoToBeijingInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}`;
}

function pillClass(outcome: RetrievalOutcome | null): string {
  if (outcome === "hit" || outcome === "clear") return "retrieval-pill retrieval-pill-hit";
  if (outcome === "miss") return "retrieval-pill retrieval-pill-miss";
  if (outcome === "wrong" || outcome === "failed") return "retrieval-pill retrieval-pill-failed";
  return "retrieval-pill";
}

function verdictClass(verdict: ReturnType<typeof retrievalVerdict>): string {
  if (verdict === "passed") return "retrieval-pill retrieval-pill-hit";
  if (verdict === "failed") return "retrieval-pill retrieval-pill-miss";
  if (verdict === "error") return "retrieval-pill retrieval-pill-failed";
  return "retrieval-pill";
}

function rankText(outcome: RetrievalOutcome | null, rank: number | null): string {
  if ((outcome === "hit" || outcome === "wrong") && rank != null) return `第 ${rank} 名`;
  if (outcome === "miss") return "无（漏召回）";
  if (outcome === "clear") return "无（已排除）";
  if (outcome === "failed") return "无（请求失败）";
  return "无";
}
