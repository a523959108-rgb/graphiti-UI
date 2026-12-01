import { useEffect, useMemo, useRef, useState } from "react";
import type { MemoryFact, Settings, TaskDraft, TaskFactSnapshot, TaskProject, TemporalPhase } from "@graphiti-ui/domain";
import {
  TASK_DRAFT_TARGET_NOTE,
  TASK_HISTORY_NOTE,
  TASK_HISTORICAL_MARK,
  TASK_PREP_NORTH_GROUP,
  TASK_PREP_QUERY,
  TASK_PREP_SOUTH_GROUP,
  TASK_SELECTION_NOTE,
  TASK_SWITCH_PROJECT_NOTE,
  buildTaskBrief,
  retainTaskSelection,
  visibleTaskFacts,
} from "@graphiti-ui/domain";
import { ContextPackPanel } from "../context-pack/ContextPackPanel";
import "../context-pack/contextPack.css";
import { api } from "../api";
import { formatBeijing } from "../format";

interface PrepBody {
  projects: TaskProject[];
  drafts: TaskDraft[];
  project?: TaskProject;
  draft?: TaskDraft;
  brief?: string;
}

interface AnnotatedFact extends MemoryFact {
  temporal: TemporalPhase;
}

interface TraceEpisode {
  uuid: string;
  name: string;
  content: string;
  created_at: string | null;
  source_description: string;
}

interface TraceBody {
  episodes: TraceEpisode[];
  missing: string[];
  rangeNote: string;
}

interface ProjectForm {
  name: string;
  groupId: string;
  codyncBot: string;
  botId: string;
  workdir: string;
}

type Pending =
  | { kind: "project"; id: string }
  | { kind: "new" }
  | { kind: "draft"; id: string }
  | { kind: "fresh" }
  | null;

const EMPTY_FORM: ProjectForm = { name: "", groupId: "", codyncBot: "", botId: "", workdir: "" };

const SAMPLE_BOT = { codyncBot: "纸样 Cursor", botId: "bot-cursor", workdir: "/Users/demo/paper-studio" };

function toSnapshot(fact: AnnotatedFact): TaskFactSnapshot {
  return {
    uuid: fact.uuid,
    fact: fact.fact,
    name: fact.name,
    groupId: fact.group_id,
    validAt: fact.valid_at,
    invalidAt: fact.invalid_at,
    episodes: Array.isArray(fact.episodes) ? fact.episodes : [],
    temporal: fact.temporal,
    historical: fact.temporal !== "current",
  };
}

function validityText(fact: Pick<TaskFactSnapshot, "validAt" | "invalidAt" | "temporal">): string {
  const start = fact.validAt ? formatBeijing(fact.validAt) : "没有生效时间";
  if (!fact.invalidAt) {
    if (fact.temporal === "pending") return `${start} 起尚未生效`;
    return `${start} 起，尚未失效`;
  }
  return `${start} 至 ${formatBeijing(fact.invalidAt)}`;
}

function sameTarget(project: TaskProject, draft: TaskDraft): boolean {
  return (
    project.name === draft.projectName &&
    project.groupId === draft.groupId &&
    project.codyncBot === draft.codyncBot &&
    project.botId === draft.botId &&
    project.workdir === draft.workdir
  );
}

export function TaskPrepPage({
  embedded = false,
  initialDraftId = null,
  onActiveDraft,
}: {
  embedded?: boolean;
  initialDraftId?: string | null;
  onActiveDraft?: (draft: TaskDraft | null) => void;
} = {}) {
  const [mode, setMode] = useState<"live" | "sample" | null>(null);
  const [projects, setProjects] = useState<TaskProject[]>([]);
  const [drafts, setDrafts] = useState<TaskDraft[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [creating, setCreating] = useState(true);
  const [form, setForm] = useState<ProjectForm>(EMPTY_FORM);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [constraints, setConstraints] = useState("");
  const [selected, setSelected] = useState<TaskFactSnapshot[]>([]);
  const [results, setResults] = useState<TaskFactSnapshot[]>([]);
  const [query, setQuery] = useState("");
  const [includeHistory, setIncludeHistory] = useState(false);
  const [trace, setTrace] = useState<{ factUuid: string; body: TraceBody | null; error: string | null } | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [packDraftId, setPackDraftId] = useState<string | null>(null);
  const packOpener = useRef<HTMLButtonElement | null>(null);

  const project = projects.find((item) => item.id === projectId) ?? null;
  const draft = drafts.find((item) => item.id === draftId) ?? null;
  const projectDrafts = drafts.filter((item) => item.projectId === projectId);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [settings, prep] = await Promise.all([api<Settings>("/api/settings"), api<PrepBody>("/api/task-prep")]);
        if (cancelled) return;
        setMode(settings.mode);
        setProjects(prep.projects);
        setDrafts(prep.drafts);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "任务准备读取失败");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const openedInitial = useRef(false);
  useEffect(() => {
    if (openedInitial.current || !initialDraftId) return;
    const found = drafts.find((item) => item.id === initialDraftId);
    if (!found) return;
    openedInitial.current = true;
    openDraft(found.id, drafts);
  }, [drafts, initialDraftId]);

  useEffect(() => {
    onActiveDraft?.(drafts.find((item) => item.id === draftId) ?? null);
  }, [drafts, draftId, onActiveDraft]);

  const frozen = draft
    ? {
        projectName: draft.projectName,
        groupId: draft.groupId,
        codyncBot: draft.codyncBot,
        botId: draft.botId,
        workdir: draft.workdir,
      }
    : project
      ? {
          projectName: project.name,
          groupId: project.groupId,
          codyncBot: project.codyncBot,
          botId: project.botId,
          workdir: project.workdir,
        }
      : null;

  const brief = useMemo(() => {
    if (!frozen || !goal.trim() || !acceptance.trim() || !constraints.trim()) return "";
    return buildTaskBrief({ ...frozen, goal, acceptance, constraints, facts: selected });
  }, [frozen, goal, acceptance, constraints, selected]);

  const visible = visibleTaskFacts(results, includeHistory);
  const dirty =
    selected.length > 0 ||
    goal.trim() !== (draft?.goal ?? "") ||
    acceptance.trim() !== (draft?.acceptance ?? "") ||
    constraints.trim() !== (draft?.constraints ?? "") ||
    form.name !== (project?.name ?? "") ||
    form.groupId !== (project?.groupId ?? "") ||
    form.codyncBot !== (project?.codyncBot ?? "") ||
    form.botId !== (project?.botId ?? "") ||
    form.workdir !== (project?.workdir ?? "");

  function applyPrep(body: PrepBody) {
    setProjects(body.projects);
    setDrafts(body.drafts);
  }

  function resetEditor() {
    setDraftId(null);
    setGoal("");
    setAcceptance("");
    setConstraints("");
    setSelected([]);
    setResults([]);
    setTrace(null);
    setIncludeHistory(false);
  }

  function openProject(id: string, source: TaskProject[] = projects) {
    const next = source.find((item) => item.id === id);
    if (!next) return;
    setProjectId(id);
    setCreating(false);
    setPackDraftId(null);
    setForm({ name: next.name, groupId: next.groupId, codyncBot: next.codyncBot, botId: next.botId, workdir: next.workdir });
    resetEditor();
    setPending(null);
  }

  function startNewProject() {
    setProjectId(null);
    setCreating(true);
    setPackDraftId(null);
    setForm(EMPTY_FORM);
    resetEditor();
    setPending(null);
  }

  function openDraft(id: string, source: TaskDraft[] = drafts) {
    const next = source.find((item) => item.id === id);
    if (!next) return;
    setDraftId(next.id);
    setGoal(next.goal);
    setAcceptance(next.acceptance);
    setConstraints(next.constraints);
    setSelected(next.facts);
    setResults([]);
    setTrace(null);
    setIncludeHistory(next.facts.some((fact) => fact.historical));
    setPending(null);
    const owner = projects.find((item) => item.id === next.projectId);
    if (owner) {
      setProjectId(owner.id);
      setCreating(false);
      setForm({
        name: owner.name,
        groupId: owner.groupId,
        codyncBot: owner.codyncBot,
        botId: owner.botId,
        workdir: owner.workdir,
      });
    }
    setNotice("已打开保存时的事实快照。分组和目标仍是创建这份草稿时的那一份。");
  }

  function request(next: Pending) {
    if (!next) return;
    if (next.kind === "project" && next.id === projectId && !creating) return;
    if (next.kind === "draft" && next.id === draftId) return;
    if (dirty) {
      setPending(next);
      return;
    }
    commit(next);
  }

  function commit(next: Pending) {
    if (!next) return;
    if (next.kind === "project") openProject(next.id);
    if (next.kind === "new") startNewProject();
    if (next.kind === "draft") openDraft(next.id);
    if (next.kind === "fresh") {
      resetEditor();
      setPending(null);
      setNotice("已清空勾选。新草稿会使用项目现在的分组和目标。");
    }
  }

  async function useSample() {
    setBusy(true);
    setError(null);
    try {
      const settings = await api<Settings>("/api/settings");
      const saved = await api<Settings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ ...settings, mode: "sample" }),
      });
      setMode(saved.mode);
      setNotice("已改成样例模式。样例只在本进程内存里，没有连接 Graphiti。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "切换样例模式失败");
    } finally {
      setBusy(false);
    }
  }

  async function saveProject() {
    const wasCreating = creating || !projectId;
    setBusy(true);
    setError(null);
    try {
      const body = await api<PrepBody>(wasCreating ? "/api/task-prep/projects" : `/api/task-prep/projects/${projectId}`, {
        method: wasCreating ? "POST" : "PUT",
        body: JSON.stringify(form),
      });
      applyPrep(body);
      if (body.project && wasCreating) openProject(body.project.id, body.projects);
      if (body.project && !wasCreating) {
        setForm({
          name: body.project.name,
          groupId: body.project.groupId,
          codyncBot: body.project.codyncBot,
          botId: body.project.botId,
          workdir: body.project.workdir,
        });
      }
      setNotice(
        wasCreating
          ? "项目已保存。分组用来检索记忆。Bot ID 和目录会冻进之后保存的草稿。"
          : "项目已更新。已经生成的草稿仍用创建时的分组、Bot 和目录。",
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "项目保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function search() {
    if (!frozen) return;
    setBusy(true);
    setError(null);
    try {
      const body = await api<{ facts: AnnotatedFact[] }>("/api/query/facts", {
        method: "POST",
        body: JSON.stringify({ query: query.trim(), groupId: frozen.groupId, limit: 20 }),
      });
      const mapped = body.facts.map((fact) => toSnapshot(fact));
      setResults(mapped);
      setSelected((current) => retainTaskSelection(current, mapped));
      setNotice(`这次只检索分组 ${frozen.groupId}，返回 ${mapped.length} 条。已勾选的事实还在。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "事实查询失败");
    } finally {
      setBusy(false);
    }
  }

  function toggle(fact: TaskFactSnapshot) {
    setSelected((current) =>
      current.some((item) => item.uuid === fact.uuid) ? current.filter((item) => item.uuid !== fact.uuid) : [...current, fact],
    );
  }

  async function openSource(fact: TaskFactSnapshot) {
    if (fact.episodes.length === 0) {
      setTrace({ factUuid: fact.uuid, body: null, error: "这条事实没有来源 UUID。" });
      return;
    }
    setTrace({ factUuid: fact.uuid, body: null, error: null });
    try {
      const body = await api<TraceBody>("/api/episodes/trace", {
        method: "POST",
        body: JSON.stringify({ groupId: fact.groupId, uuids: fact.episodes }),
      });
      setTrace({ factUuid: fact.uuid, body, error: null });
    } catch (caught) {
      setTrace({ factUuid: fact.uuid, body: null, error: caught instanceof Error ? caught.message : "来源读取失败" });
    }
  }

  async function saveDraft() {
    if (!project || !brief) return;
    setBusy(true);
    setError(null);
    try {
      const payload = { projectId: project.id, goal, acceptance, constraints, facts: selected };
      const body = await api<PrepBody>(draftId ? `/api/task-prep/drafts/${draftId}` : "/api/task-prep/drafts", {
        method: draftId ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      applyPrep(body);
      if (body.draft) {
        setDraftId(body.draft.id);
        setGoal(body.draft.goal);
        setAcceptance(body.draft.acceptance);
        setConstraints(body.draft.constraints);
        setSelected(body.draft.facts);
      }
      setNotice("草稿已保存，并记下了当时勾选的事实。可以接着按 UUID 复核，确认后再派单。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "草稿保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function copyBrief() {
    if (!brief) return;
    try {
      await navigator.clipboard.writeText(brief);
      setNotice("已复制。请粘贴给 Codync Bot。这一步没有派单。");
    } catch {
      setNotice("浏览器没有写入剪贴板。发送前预览里的文字可以手动选中复制，这一步仍然没有派单。");
    }
  }

  return (
    <div className={embedded ? "task-embed" : "shell"}>
      {embedded ? null : <header className="topbar">
        <div className="brand">
          <div>
            <h1>项目任务准备</h1>
            <p>独立页面 · 还没有接进工作台导航</p>
          </div>
        </div>
        <div className="topbar-meta">
          <span className={mode === "sample" ? "pill pill-amber" : "pill pill-muted"}>
            <span className="pill-dot" aria-hidden="true" />
            {mode === "sample" ? "样例模式" : mode === "live" ? "实时模式" : "正在读取"}
          </span>
          <a className="task-link" href="/">
            返回工作台
          </a>
        </div>
      </header>}
      {!embedded && mode === "sample" ? (
        <div className="sample-strip" role="status">
          样例模式：数据只在本进程内存里，不会写入 Graphiti。任务草稿写在本机数据目录，重启后还在。
        </div>
      ) : null}
      <div className="body">
        <main className="content task-page">
          <header className="page-head">
            <h2>从项目记忆准备一份任务</h2>
            <p>
              保存项目名称、Graphiti 分组、Bot 名称、Bot ID 和工作目录。分组决定从哪里检索事实。保存草稿时会冻住这一份 Bot 和目录，之后改项目不会改写已有草稿。时间都是北京时间。
            </p>
          </header>
          {mode === "live" ? (
            <div className="banner banner-amber" role="status">
              <div className="banner-action">
                <p>实时模式会去查询本机 Graphiti。这里通常没有 127.0.0.1:8765，请改用样例验收。</p>
                <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void useSample()}>
                  改成样例模式
                </button>
              </div>
            </div>
          ) : null}
          {mode === "sample" ? (
            <p className="hint">
              样例可以建两个项目，分组分别填 {TASK_PREP_NORTH_GROUP} 和 {TASK_PREP_SOUTH_GROUP}。查询词用「{TASK_PREP_QUERY}
              」。北窗里先勾两条当前决定，再显示历史决策并勾上那条已经结束的。南窗的事实留在南窗自己的项目里。
            </p>
          ) : null}
          {error ? (
            <div className="banner banner-danger" role="alert">
              <p>{error}</p>
            </div>
          ) : null}
          {notice ? (
            <div className="banner banner-green" role="status">
              <p>{notice}</p>
            </div>
          ) : null}
          {pending ? (
            <div className="banner banner-amber" role="alert">
              <p>
                {pending.kind === "draft"
                  ? "打开这份草稿会换成它保存时勾选的事实。当前还没保存的勾选会被换掉，需要重新确认。"
                  : pending.kind === "fresh"
                    ? "新建草稿会清掉当前勾选，需要重新确认事实。"
                    : TASK_SWITCH_PROJECT_NOTE}
              </p>
              <div className="button-row">
                <button className="btn btn-sm" type="button" onClick={() => commit(pending)}>
                  继续，并重新确认事实
                </button>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => setPending(null)}>
                  留在这里
                </button>
              </div>
            </div>
          ) : null}

          <div className="task-layout">
            <section className="card">
              <div className="split">
                <h3>{creating ? "新项目" : "项目设置"}</h3>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => request({ kind: "new" })}>
                  新建项目
                </button>
              </div>
              <form
                className="task-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveProject();
                }}
              >
                <label>
                  项目名称
                  <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
                </label>
                <label>
                  Graphiti 分组
                  <input
                    value={form.groupId}
                    onChange={(event) => setForm({ ...form, groupId: event.target.value })}
                    required
                    spellCheck={false}
                  />
                </label>
                <label>
                  Bot 名称
                  <input
                    value={form.codyncBot}
                    onChange={(event) => setForm({ ...form, codyncBot: event.target.value })}
                    required
                    spellCheck={false}
                  />
                </label>
                <label>
                  Bot ID
                  <input
                    value={form.botId}
                    onChange={(event) => setForm({ ...form, botId: event.target.value })}
                    placeholder="不填则与 Bot 名称相同"
                    spellCheck={false}
                  />
                </label>
                <label>
                  工作目录
                  <input
                    value={form.workdir}
                    onChange={(event) => setForm({ ...form, workdir: event.target.value })}
                    required
                    spellCheck={false}
                  />
                </label>
                <p className="hint-inline">分组用来检索这一个项目的记忆。样例派单请用 Bot ID bot-cursor，目录 /Users/demo/paper-studio。</p>
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  onClick={() => setForm({ ...form, ...SAMPLE_BOT })}
                >
                  填入样例 Bot
                </button>
                <button className="btn" type="submit" disabled={busy}>
                  保存项目
                </button>
              </form>
              <h3 className="stack">已有项目</h3>
              {projects.length === 0 ? <p className="hint">还没有项目。</p> : null}
              <ul className="task-projects">
                {projects.map((item) => (
                  <li key={item.id}>
                    <button
                      className={item.id === projectId && !creating ? "task-project is-active" : "task-project"}
                      type="button"
                      onClick={() => request({ kind: "project", id: item.id })}
                    >
                      <strong>{item.name}</strong>
                      <span>
                        分组 {item.groupId} · {item.botId}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <div className="task-main">
              <section className="card">
                <h3>从记忆挑证据</h3>
                {!frozen ? <p className="hint">先保存一个项目。检索只会使用那个项目的分组。</p> : null}
                {frozen ? (
                  <>
                    <p className="hint">
                      这次检索分组 <span className="mono-inline">{frozen.groupId}</span>。{TASK_SELECTION_NOTE}
                    </p>
                    {draft && project && !sameTarget(project, draft) ? <p className="hint task-drift">{TASK_DRAFT_TARGET_NOTE}</p> : null}
                    {project && !draft && form.groupId.trim() !== project.groupId ? (
                      <p className="hint">分组要先保存。这次搜索仍使用已保存的 {project.groupId}。</p>
                    ) : null}
                    <div className="form-grid">
                      <label className="span-2">
                        查询词
                        <input value={query} onChange={(event) => setQuery(event.target.value)} spellCheck={false} />
                      </label>
                    </div>
                    <div className="button-row stack">
                      <button className="btn" type="button" disabled={busy || !query.trim()} onClick={() => void search()}>
                        搜索事实
                      </button>
                      {mode === "sample" ? (
                        <button className="btn btn-ghost" type="button" onClick={() => setQuery(TASK_PREP_QUERY)}>
                          填入样例查询
                        </button>
                      ) : null}
                      <label className="task-check">
                        <input
                          type="checkbox"
                          checked={includeHistory}
                          onChange={(event) => setIncludeHistory(event.target.checked)}
                        />
                        显示历史决策
                      </label>
                    </div>
                    <p className="hint-inline">{TASK_HISTORY_NOTE}</p>
                    {selected.length > 0 ? (
                      <>
                        <h3 className="stack">已选 {selected.length} 条</h3>
                        <ul className="task-selected">
                          {selected.map((fact) => (
                            <li key={fact.uuid} className="task-fact">
                              <div className="task-fact-top">
                                <strong>
                                  {fact.historical ? `【${TASK_HISTORICAL_MARK}】` : "【当前有效】"}
                                  {fact.fact}
                                </strong>
                                <button className="btn btn-ghost btn-sm" type="button" onClick={() => toggle(fact)}>
                                  取消勾选
                                </button>
                              </div>
                              {!results.some((item) => item.uuid === fact.uuid) && results.length > 0 ? (
                                <p className="hint-inline">这次搜索没有返回，仍保留在草稿里。</p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                    {results.length === 0 ? <p className="hint">还没有搜索结果。只有勾选的事实会进草稿。</p> : null}
                    <ul className="task-facts stack">
                      {visible.map((fact) => {
                        const checked = selected.some((item) => item.uuid === fact.uuid);
                        return (
                          <li key={fact.uuid} className="task-fact">
                            <label className="task-check">
                              <input type="checkbox" checked={checked} onChange={() => toggle(fact)} />
                              <span>{fact.historical ? "作为历史背景加入" : "加入草稿"}</span>
                            </label>
                            <p>
                              {fact.historical ? <span className="pill pill-amber">{TASK_HISTORICAL_MARK}</span> : null} {fact.fact}
                            </p>
                            <p className="hint-inline">
                              关系 {fact.name} · 有效期 {validityText(fact)}
                            </p>
                            <p className="mono">事实 {fact.uuid}</p>
                            <div className="button-row">
                              <button className="btn btn-ghost btn-sm" type="button" onClick={() => void openSource(fact)}>
                                查看来源
                              </button>
                              {fact.episodes.length === 0 ? <span className="hint-inline">没有来源 UUID</span> : null}
                            </div>
                            {trace?.factUuid === fact.uuid ? <SourceTrace trace={trace} /> : null}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : null}
              </section>

              <section className="card stack">
                <div className="split">
                  <h3>任务草稿</h3>
                  {project ? (
                    <button className="btn btn-ghost btn-sm" type="button" onClick={() => request({ kind: "fresh" })}>
                      新建一份草稿
                    </button>
                  ) : null}
                </div>
                {projectDrafts.length > 0 ? (
                  <>
                    <p className="hint-inline" id="context-pack-entry-hint">
                      已保存的草稿可以生成项目上下文包。请求只提交草稿编号，项目和分组以服务端保存的为准。页面上还没保存的修改不会进入预览。
                    </p>
                    <ul className="task-drafts">
                      {projectDrafts.map((item) => (
                        <li key={item.id} className="context-pack-draft">
                          <button
                            className={item.id === draftId ? "task-draft is-active" : "task-draft"}
                            type="button"
                            onClick={() => request({ kind: "draft", id: item.id })}
                          >
                            <strong>{item.goal}</strong>
                            <span>
                              {item.facts.length} 条事实 · {item.facts.filter((fact) => fact.historical).length} 条历史背景 ·{" "}
                              {formatBeijing(item.updatedAt)}
                            </span>
                          </button>
                          <button
                            className="btn btn-ghost context-pack-open"
                            type="button"
                            aria-haspopup="dialog"
                            aria-expanded={packDraftId === item.id}
                            aria-controls={packDraftId === item.id ? "context-pack-dialog" : undefined}
                            aria-describedby="context-pack-entry-hint"
                            aria-label={`为已保存草稿生成上下文包，${item.goal}`}
                            onClick={(event) => {
                              packOpener.current = event.currentTarget;
                              setPackDraftId(item.id);
                            }}
                          >
                            上下文包
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {packDraftId ? (
                  <ContextPackPanel
                    draftId={packDraftId}
                    onClose={() => {
                      setPackDraftId(null);
                      packOpener.current?.focus();
                    }}
                  />
                ) : null}
                {frozen ? (
                  <dl className="facts">
                    <div>
                      <dt>项目</dt>
                      <dd>{frozen.projectName}</dd>
                    </div>
                    <div>
                      <dt>分组</dt>
                      <dd>{frozen.groupId}</dd>
                    </div>
                    <div>
                      <dt>Bot</dt>
                      <dd>
                        {frozen.codyncBot} · {frozen.botId}
                      </dd>
                    </div>
                    <div>
                      <dt>工作目录</dt>
                      <dd>{frozen.workdir}</dd>
                    </div>
                  </dl>
                ) : (
                  <p className="hint">保存项目之后，在这里写目标和要带上的事实。</p>
                )}
                {draft ? <p className="hint-inline">{TASK_DRAFT_TARGET_NOTE}</p> : null}
                <div className="task-form stack">
                  <label>
                    目标
                    <textarea rows={3} value={goal} onChange={(event) => setGoal(event.target.value)} />
                  </label>
                  <label>
                    验收标准
                    <textarea rows={3} value={acceptance} onChange={(event) => setAcceptance(event.target.value)} />
                  </label>
                  <label>
                    项目约束
                    <textarea rows={3} value={constraints} onChange={(event) => setConstraints(event.target.value)} />
                  </label>
                </div>
                <h3 className="stack">发送前预览</h3>
                {brief ? (
                  <pre className="task-preview">{brief}</pre>
                ) : (
                  <p className="hint">写上目标、验收标准和项目约束之后，这里会显示将要复制的全文。只包含当前勾选的事实。</p>
                )}
                <div className="button-row stack">
                  <button className="btn" type="button" disabled={busy || !project || !brief} onClick={() => void saveDraft()}>
                    保存草稿
                  </button>
                  <button className="btn btn-ghost" type="button" disabled={!brief} onClick={() => void copyBrief()}>
                    复制任务到 Codync
                  </button>
                </div>
                <p className="hint-inline">复制只放进剪贴板，不会向 Codync 派单。保存时会记下勾选事实的快照，方便以后核对当时的上下文。</p>
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

function SourceTrace({ trace }: { trace: { body: TraceBody | null; error: string | null } }) {
  if (trace.error) return <p className="hint">{trace.error}</p>;
  if (!trace.body) return <p className="hint">正在读来源…</p>;
  return (
    <div className="task-source">
      {trace.body.rangeNote ? <p className="hint-inline">{trace.body.rangeNote}</p> : null}
      {trace.body.episodes.map((episode) => (
        <div key={episode.uuid}>
          <p>{episode.content || "这次只读到名称、入库时间和来源说明。"}</p>
          <p className="hint-inline">
            {episode.source_description || episode.name} · {formatBeijing(episode.created_at)}
          </p>
          <p className="mono">{episode.uuid}</p>
        </div>
      ))}
      {trace.body.missing.map((uuid) => (
        <p key={uuid} className="mono">
          读不到正文，来源 UUID 仍保留：{uuid}
        </p>
      ))}
    </div>
  );
}
