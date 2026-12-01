import { useEffect, useRef, useState } from "react";
import {
  HANDOFF_DISPOSITION_LABEL,
  HANDOFF_RULE,
  HANDOFF_SAMPLE_NOTE,
  buildHandoffComparison,
  buildHandoffMemoryDraft,
  buildHandoffReviewPrompt,
  type HandoffDisposition,
  type HandoffMemoryDraft,
  type HandoffRunContext,
  type HandoffScenario,
  type HandoffSheet,
  type Settings,
} from "@graphiti-ui/domain";
import { formatBeijing } from "../format";
import { ReceiptPanel } from "../receipts";
import { Button, Feedback, StatusLabel, type StatusTone } from "../ui";
import { HandoffCitationDrift } from "./HandoffCitationDrift";
import {
  confirmHandoff,
  loadHandoff,
  loadHandoffIndex,
  loadListening,
  loadRunHandoff,
  openRunHandoff,
  loadSettings,
  materializeHandoff,
  saveDisposition,
  saveHandoff,
  saveHandoffReview,
  useSampleMode,
  type HandoffIndex,
} from "./handoffClient";
import "./handoff.css";

const SCENARIO_LABEL: Record<HandoffScenario, string> = {
  agree: "双方一致",
  diverge: "双方分歧",
  failed: "评审失败",
};

interface EditorState {
  title: string;
  agent: string;
  taskId: string;
  requirements: string;
  acceptance: string;
  conclusions: string;
  commitRef: string;
  questions: { id: string; text: string }[];
}

interface ReviewForm {
  agent: string;
  taskId: string;
  status: "recorded" | "failed";
  failure: string;
  opinions: { questionId: string; conclusion: string; evidence: string; remaining: string; agrees: boolean }[];
}

interface DraftEdit {
  decision?: string;
  reason?: string;
  scope?: string;
  finalChoice?: string;
  implementationTask?: string;
  reviewTask?: string;
}

export function HandoffPage({ runId = null }: { runId?: string | null } = {}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [listening, setListening] = useState(false);
  const [index, setIndex] = useState<HandoffIndex | null>(null);
  const [sheet, setSheet] = useState<HandoffSheet | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [reviewForm, setReviewForm] = useState<ReviewForm | null>(null);
  const [draftEdits, setDraftEdits] = useState<Record<string, DraftEdit>>({});
  const [prompt, setPrompt] = useState("");
  const [promptNote, setPromptNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receiptKey, setReceiptKey] = useState(0);
  const [stamped, setStamped] = useState<string | null>(null);
  const [context, setContext] = useState<HandoffRunContext | null>(null);
  const [blocker, setBlocker] = useState<string | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const seenKey = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [nextSettings, nextIndex] = await Promise.all([loadSettings(), loadHandoffIndex()]);
        if (cancelled) return;
        setSettings(nextSettings);
        setIndex(nextIndex);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "连不上本控制台 API");
      }
      try {
        const nextListening = await loadListening();
        if (!cancelled) setListening(nextListening);
      } catch {
        if (!cancelled) setListening(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    seenKey.current = null;
    setSheet(null);
    setEditor(null);
    setContext(null);
    setBlocker(null);
    setError(null);
    setRunLoading(true);
    void loadRunHandoff(runId)
      .then((view) => {
        if (cancelled) return;
        setContext(view.context);
        setBlocker(view.blocker);
        if (view.handoff) adoptSheet(view.handoff);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "打不开这次任务的交接单");
      })
      .finally(() => {
        if (!cancelled) setRunLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  function adoptSheet(next: HandoffSheet) {
    const key = `${next.id}:${next.updatedAt}`;
    if (seenKey.current === key) return;
    seenKey.current = key;
    show(next);
  }

  async function openRun() {
    if (!runId) return;
    setBusy(true);
    setNotice(null);
    try {
      const view = await openRunHandoff(runId);
      setContext(view.context);
      setBlocker(view.blocker);
      if (view.handoff) adoptSheet(view.handoff);
      setError(null);
      setNotice(view.created ? "已按这次派单建立交接单。" : "打开的是原来那张交接单，已保存的编辑还在。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "建立交接单失败");
    } finally {
      setBusy(false);
    }
  }

  function show(next: HandoffSheet) {
    setSheet(next);
    setEditor(toEditor(next));
    setReviewForm(toReviewForm(next));
    setDraftEdits({});
    setPrompt("");
    setPromptNote(null);
    setStamped(null);
    setError(null);
  }

  async function loadScenario(scenario: HandoffScenario) {
    setBusy(true);
    setNotice(null);
    try {
      const next = await materializeHandoff(scenario);
      show(next);
      setIndex(await loadHandoffIndex());
      setNotice(`已载入「${SCENARIO_LABEL[scenario]}」。再次载入会恢复这份样例。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "载入样例失败");
    } finally {
      setBusy(false);
    }
  }

  async function openSaved(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      show(await loadHandoff(id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "打开交接单失败");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!sheet || !editor) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await saveHandoff(sheet.id, editor);
      setSheet(next);
      setEditor(toEditor(next));
      setReviewForm(toReviewForm(next));
      setIndex(await loadHandoffIndex());
      setError(null);
      setNotice("已保存这张交接单。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function copyPrompt() {
    if (!editor) return;
    let text = "";
    try {
      text = buildHandoffReviewPrompt(editor);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "评审提示还不能生成");
      return;
    }
    setPrompt(text);
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setPromptNote("已复制评审提示。评审需要逐条给出结论、代码依据和剩余问题。");
    } catch {
      setPromptNote("浏览器没有写入剪贴板。下面的提示可以选中复制。");
    }
  }

  async function mark(questionId: string, disposition: HandoffDisposition) {
    if (!sheet) return;
    setBusy(true);
    try {
      const next = await saveDisposition(sheet.id, questionId, disposition);
      setSheet(next);
      setError(null);
      setNotice(`已把 ${questionId} 标为${HANDOFF_DISPOSITION_LABEL[disposition]}。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "标记失败");
    } finally {
      setBusy(false);
    }
  }

  async function saveReview() {
    if (!sheet || !reviewForm) return;
    setBusy(true);
    try {
      const next = await saveHandoffReview(sheet.id, {
        agent: reviewForm.agent,
        taskId: reviewForm.taskId,
        status: reviewForm.status,
        failure: reviewForm.failure,
        opinions: reviewForm.status === "recorded" ? reviewForm.opinions : [],
      });
      setSheet(next);
      setReviewForm(toReviewForm(next));
      setDraftEdits({});
      setError(null);
      setNotice(next.review?.status === "failed" ? "已记下评审失败，实现结果仍在。" : "已记下这轮评审。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存评审失败");
    } finally {
      setBusy(false);
    }
  }

  async function confirm(questionId: string) {
    if (!sheet) return;
    const edit = draftEdits[questionId] ?? {};
    let draft: HandoffMemoryDraft;
    try {
      draft = buildHandoffMemoryDraft(sheet, { questionId, ...edit });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "还不能确认");
      return;
    }
    setBusy(true);
    try {
      const result = await confirmHandoff(sheet.id, {
        questionId,
        decision: edit.decision ?? draft.decision,
        reason: edit.reason ?? draft.reason,
        scope: edit.scope ?? draft.scope,
        implementationTask: edit.implementationTask ?? draft.implementationTask,
        reviewTask: edit.reviewTask ?? draft.reviewTask,
        ...(draft.divergent ? { finalChoice: edit.finalChoice ?? draft.finalChoice } : {}),
      });
      setSheet(result.handoff);
      setStamped(result.stampedSourceDescription);
      setNotice(result.message);
      setError(null);
      setReceiptKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "确认失败");
    } finally {
      setBusy(false);
    }
  }

  async function switchSample() {
    setBusy(true);
    try {
      const next = await useSampleMode();
      setSettings(next);
      setError(null);
      setNotice("已改成样例模式。确认只会写入样例内存，不会连接 Graphiti。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "没能改成样例模式");
    } finally {
      setBusy(false);
    }
  }

  const sample = settings?.mode === "sample";
  const disconnected = settings != null && !sample && !listening;
  const comparison = sheet ? buildHandoffComparison(sheet) : null;

  return (
    <section className="page handoff-page">
      <div className="page-head">
        <h2>多 Agent 交接单</h2>
        <p>
          {runId
            ? "这张交接单来自项目里当前这次派单。阶段、任务编号、目标和分组由服务端读取，浏览器不填写身份。"
            : `一张交接单包含原始需求、验收标准、实现结论、提交 SHA 或 PR 链接，以及待评审问题。先用样例看 Cursor 已完成的任务，再编辑并复制成评审提示。${HANDOFF_SAMPLE_NOTE}`}
        </p>
      </div>
      <p className="hint">{HANDOFF_RULE}</p>
      {runId ? (
        <RunHandoffBar
          context={context}
          blocker={blocker}
          error={error}
          busy={busy}
          loading={runLoading}
          hasSheet={Boolean(sheet)}
          onOpen={() => void openRun()}
        />
      ) : null}
      {runId ? <HandoffCitationDrift key={runId} runId={runId} /> : null}
      {sample ? (
        <div className="sample-strip" role="status">
          样例模式：确认的记忆只在本进程内存里，不会写入 Graphiti。交接单本身写在本机数据目录，不进仓库。
        </div>
      ) : (
        <div className="banner banner-amber" role="status">
          <p>
            {listening
              ? "当前是实时模式。本预览用样例验收，确认仍走现有写入。"
              : "没有探测到 Graphiti。本页不会假装已经连上。验收请改用样例模式；实时确认失败时，交接单仍会留下。"}
          </p>
          <button type="button" className="btn btn-sm" disabled={busy || !settings} onClick={() => void switchSample()}>
            改用样例模式做验收
          </button>
        </div>
      )}
      {!runId && error ? (
        <div className="banner banner-danger" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? <div className="banner banner-green">{notice}</div> : null}

      {runId ? null : (
      <div className="button-row">
        {(Object.keys(SCENARIO_LABEL) as HandoffScenario[]).map((scenario) => (
          <button key={scenario} type="button" className="btn" disabled={busy} onClick={() => void loadScenario(scenario)}>
            载入{SCENARIO_LABEL[scenario]}
          </button>
        ))}
      </div>
      )}
      {!runId && index && index.handoffs.length > 0 ? (
        <div>
          <p className="handoff-kicker">已保存的交接单</p>
          <div className="handoff-saved">
            {index.handoffs.map((item) => (
              <button key={item.id} type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void openSaved(item.id)}>
                {item.title}
              </button>
            ))}
          </div>
        </div>
      ) : !runId ? (
        <p className="hint">还没有保存的交接单。载入一份样例后可以编辑、复制评审提示，并在下面对照实现和评审。</p>
      ) : null}

      {sheet && editor && comparison ? (
        <>
          <p className="hint">更新于 {formatBeijing(sheet.updatedAt)}。时间用北京时间（Asia/Shanghai）。</p>
          <div className="card stack" id="handoff-editor">
            <h3>交接单</h3>
            <div className="form-grid">
              <label>
                标题
                <input value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
              </label>
              <label>
                实现方 Agent
                <input value={editor.agent} onChange={(event) => setEditor({ ...editor, agent: event.target.value })} />
              </label>
              <label>
                来源任务
                <input value={editor.taskId} onChange={(event) => setEditor({ ...editor, taskId: event.target.value })} />
              </label>
            </div>
            <label>
              原始需求
              <textarea rows={3} value={editor.requirements} onChange={(event) => setEditor({ ...editor, requirements: event.target.value })} />
            </label>
            <label>
              验收标准
              <textarea rows={2} value={editor.acceptance} onChange={(event) => setEditor({ ...editor, acceptance: event.target.value })} />
            </label>
            <label>
              实现结论
              <textarea rows={3} value={editor.conclusions} onChange={(event) => setEditor({ ...editor, conclusions: event.target.value })} />
            </label>
            <label>
              提交 SHA 或 PR 链接
              <input value={editor.commitRef} onChange={(event) => setEditor({ ...editor, commitRef: event.target.value })} />
            </label>
            {editor.questions.map((question, index) => (
              <label key={question.id}>
                待评审问题 {question.id}
                <textarea
                  rows={2}
                  value={question.text}
                  onChange={(event) => {
                    const questions = editor.questions.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, text: event.target.value } : item,
                    );
                    setEditor({ ...editor, questions });
                  }}
                />
              </label>
            ))}
            <div className="button-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  setEditor({
                    ...editor,
                    questions: [...editor.questions, { id: nextQuestionId(editor.questions), text: "" }],
                  })
                }
              >
                增加问题
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
                保存交接单
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void copyPrompt()}>
                复制评审提示
              </button>
            </div>
          </div>

          {prompt ? (
            <label>
              评审提示
              <textarea id="handoff-prompt" rows={12} readOnly value={prompt} />
              {promptNote ? <span className="hint">{promptNote}</span> : null}
            </label>
          ) : null}

          <div id="handoff-compare" className="handoff-columns">
            <article className="card handoff-side">
              <p className="handoff-kicker">实现</p>
              <h3>{sheet.title}</h3>
              <p className="handoff-party">
                <span className="pill pill-muted">Agent {comparison.implementation.agent}</span>
                <span className="pill pill-muted">来源任务 {comparison.implementation.taskId}</span>
              </p>
              <p>
                <strong>原始需求</strong>
                <br />
                {sheet.requirements}
              </p>
              <p>
                <strong>验收标准</strong>
                <br />
                {sheet.acceptance}
              </p>
              <p>
                <strong>实现结论</strong>
                <br />
                {sheet.conclusions}
              </p>
              <p className="mono">{sheet.commitRef}</p>
            </article>
            <article className="card handoff-side">
              <p className="handoff-kicker">评审</p>
              {comparison.failed && comparison.review ? (
                <div className="banner banner-danger" role="alert">
                  <p>评审失败</p>
                  <p>
                    Agent {comparison.review.agent} · 来源任务 {comparison.review.taskId}
                  </p>
                  <p>{comparison.review.failure}</p>
                  <p>实现结果仍留在左边，可以继续编辑并复制评审提示。</p>
                </div>
              ) : comparison.review ? (
                <>
                  <h3>评审意见</h3>
                  <p className="handoff-party">
                    <span className="pill pill-muted">Agent {comparison.review.agent}</span>
                    <span className="pill pill-muted">来源任务 {comparison.review.taskId}</span>
                  </p>
                </>
              ) : (
                <p className="hint">还没有评审。可以复制提示，回来后在下面记下评审。</p>
              )}
              {comparison.rows.map((row) => {
                const opinion = row.opinion;
                return (
                  <div key={row.questionId} className="handoff-question">
                    <h4>{row.question}</h4>
                    {opinion ? (
                      <>
                        <p className="handoff-party">
                          <span className={opinion.agrees ? "pill pill-ok" : "pill pill-amber"}>
                            {opinion.agrees ? "双方一致" : "双方有分歧"}
                          </span>
                          {opinion.disposition ? (
                            <span className="pill pill-muted">{HANDOFF_DISPOSITION_LABEL[opinion.disposition]}</span>
                          ) : null}
                        </p>
                        <p>
                          <strong>结论</strong> {opinion.conclusion}
                        </p>
                        <p>
                          <strong>代码依据</strong> {opinion.evidence}
                        </p>
                        <p>
                          <strong>剩余问题</strong> {opinion.remaining}
                        </p>
                        <div className="handoff-marks">
                          {(["adopt", "recheck", "defer"] as const).map((disposition) => (
                            <button
                              key={disposition}
                              type="button"
                              className={opinion.disposition === disposition ? "btn btn-sm is-on" : "btn btn-ghost btn-sm"}
                              aria-label={`${HANDOFF_DISPOSITION_LABEL[disposition]} ${row.questionId}`}
                              aria-pressed={opinion.disposition === disposition}
                              disabled={busy}
                              onClick={() => void mark(row.questionId, disposition)}
                            >
                              {HANDOFF_DISPOSITION_LABEL[disposition]}
                            </button>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="hint">这个问题还没有逐条结论。</p>
                    )}
                    {sheet.writes
                      .filter((item) => item.questionId === row.questionId)
                      .map((item) => (
                        <p key={item.submissionId} className="mono">
                          已确认 {item.submissionId} · {formatBeijing(item.submittedAt)}
                        </p>
                      ))}
                  </div>
                );
              })}
            </article>
          </div>

          <div id="handoff-drafts" className="stack">
            <h3>记忆草稿</h3>
            {comparison.failed ? (
              <p className="hint">评审失败，不能生成记忆草稿。实现结果还在上面，改完可以再复制评审提示。</p>
            ) : comparison.rows.some((row) => row.canDraft) ? (
              comparison.rows.filter((row) => row.canDraft).map((row) => (
                <DraftCard
                  key={row.questionId}
                  sheet={sheet}
                  questionId={row.questionId}
                  edit={draftEdits[row.questionId]}
                  busy={busy}
                  disconnected={disconnected}
                  sample={sample}
                  onEdit={(edit) => setDraftEdits((current) => ({ ...current, [row.questionId]: edit }))}
                  onConfirm={() => void confirm(row.questionId)}
                />
              ))
            ) : (
              <p className="hint">
                当前不能生成草稿。双方一致的问题可以直接生成；有分歧时要先标采纳，草稿会保留双方依据和最终选择。需复查和暂缓不会写入。
              </p>
            )}
            {stamped ? (
              <div className="banner banner-green">
                <p>来源说明以提交标识开头。这是交给现有 add_memory 的 source_description，不是新的写入通道。</p>
                <p className="mono">{stamped}</p>
              </div>
            ) : null}
            <ReceiptPanel refreshKey={receiptKey} />
          </div>

          {reviewForm ? (
            <details className="card">
              <summary>记下评审，方便继续接力</summary>
              <div className="stack">
                <p className="hint">填写评审方的 Agent 和来源任务。失败时只留下失败说明，实现结果不会被清掉。</p>
                <div className="form-grid">
                  <label>
                    评审方 Agent
                    <input
                      value={reviewForm.agent}
                      onChange={(event) => setReviewForm({ ...reviewForm, agent: event.target.value })}
                    />
                  </label>
                  <label>
                    评审来源任务
                    <input
                      value={reviewForm.taskId}
                      onChange={(event) => setReviewForm({ ...reviewForm, taskId: event.target.value })}
                    />
                  </label>
                  <label>
                    评审状态
                    <select
                      value={reviewForm.status}
                      onChange={(event) =>
                        setReviewForm({
                          ...reviewForm,
                          status: event.target.value === "failed" ? "failed" : "recorded",
                        })
                      }
                    >
                      <option value="recorded">已完成评审</option>
                      <option value="failed">评审失败</option>
                    </select>
                  </label>
                </div>
                {reviewForm.status === "failed" ? (
                  <label>
                    失败说明
                    <textarea
                      rows={3}
                      value={reviewForm.failure}
                      onChange={(event) => setReviewForm({ ...reviewForm, failure: event.target.value })}
                    />
                  </label>
                ) : (
                  reviewForm.opinions.map((opinion, index) => (
                    <div key={opinion.questionId} className="stack">
                      <h4>问题 {opinion.questionId}</h4>
                      <label>
                        结论
                        <textarea
                          rows={2}
                          value={opinion.conclusion}
                          onChange={(event) => updateOpinion(reviewForm, index, { conclusion: event.target.value }, setReviewForm)}
                        />
                      </label>
                      <label>
                        代码依据
                        <textarea
                          rows={2}
                          value={opinion.evidence}
                          onChange={(event) => updateOpinion(reviewForm, index, { evidence: event.target.value }, setReviewForm)}
                        />
                      </label>
                      <label>
                        剩余问题
                        <textarea
                          rows={2}
                          value={opinion.remaining}
                          onChange={(event) => updateOpinion(reviewForm, index, { remaining: event.target.value }, setReviewForm)}
                        />
                      </label>
                      <label>
                        <span>
                          <input
                            type="checkbox"
                            checked={opinion.agrees}
                            onChange={(event) => updateOpinion(reviewForm, index, { agrees: event.target.checked }, setReviewForm)}
                          />{" "}
                          与实现一致
                        </span>
                      </label>
                    </div>
                  ))
                )}
                <button type="button" className="btn" disabled={busy} onClick={() => void saveReview()}>
                  保存评审
                </button>
              </div>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function DraftCard({
  sheet,
  questionId,
  edit,
  busy,
  disconnected,
  sample,
  onEdit,
  onConfirm,
}: {
  sheet: HandoffSheet;
  questionId: string;
  edit: DraftEdit | undefined;
  busy: boolean;
  disconnected: boolean;
  sample: boolean;
  onEdit: (edit: DraftEdit) => void;
  onConfirm: () => void;
}) {
  const base = buildHandoffMemoryDraft(sheet, { questionId });
  const current: DraftEdit = {
    decision: edit?.decision ?? base.decision,
    reason: edit?.reason ?? base.reason,
    scope: edit?.scope ?? base.scope,
    finalChoice: edit?.finalChoice ?? base.finalChoice,
    implementationTask: edit?.implementationTask ?? base.implementationTask,
    reviewTask: edit?.reviewTask ?? base.reviewTask,
  };
  let preview = base.body;
  let previewError: string | null = null;
  try {
    preview = buildHandoffMemoryDraft(sheet, { questionId, ...current }).body;
  } catch (caught) {
    previewError = caught instanceof Error ? caught.message : "草稿还不完整";
  }
  return (
    <article className="card stack">
      <h3>{base.name}</h3>
      {base.divergent ? (
        <>
          <p className="hint">双方有分歧。下面保留实现依据和评审依据，最终选择可以改。</p>
          <p>
            <strong>实现依据</strong>
          </p>
          <pre className="handoff-evidence">{base.implementationEvidence}</pre>
          <p>
            <strong>评审依据</strong>
          </p>
          <pre className="handoff-evidence">{base.reviewEvidence}</pre>
          <label>
            最终选择
            <textarea rows={2} value={current.finalChoice} onChange={(event) => onEdit({ ...current, finalChoice: event.target.value })} />
          </label>
        </>
      ) : (
        <p className="hint">双方一致，可以直接生成草稿。</p>
      )}
      <label>
        最终决策
        <textarea rows={2} value={current.decision} onChange={(event) => onEdit({ ...current, decision: event.target.value })} />
      </label>
      <label>
        理由
        <textarea rows={3} value={current.reason} onChange={(event) => onEdit({ ...current, reason: event.target.value })} />
      </label>
      <label>
        适用范围
        <textarea rows={2} value={current.scope} onChange={(event) => onEdit({ ...current, scope: event.target.value })} />
      </label>
      <div className="form-grid">
        <label>
          实现任务
          <input
            value={current.implementationTask}
            onChange={(event) => onEdit({ ...current, implementationTask: event.target.value })}
          />
        </label>
        <label>
          评审任务
          <input value={current.reviewTask} onChange={(event) => onEdit({ ...current, reviewTask: event.target.value })} />
        </label>
      </div>
      <p className="handoff-kicker">
        将通过现有 add_memory 写入
        {sheet.origin ? `，分组 ${sheet.origin.groupId}` : ""}
        。回执仍用原来的提交标识。
      </p>
      <pre className="handoff-preview">{preview}</pre>
      {previewError ? <p className="hint">{previewError}</p> : null}
      <button
        type="button"
        className="btn"
        aria-label={`${sample ? "确认写入样例" : "确认写入"} ${questionId}`}
        disabled={busy || disconnected || Boolean(previewError)}
        onClick={onConfirm}
      >
        {sample ? "确认写入样例" : "确认写入"}
      </button>
      {disconnected ? <p className="hint">实时模式还没有连上 Graphiti。确认已禁用，不会改存到样例里。</p> : null}
    </article>
  );
}

function toEditor(sheet: HandoffSheet): EditorState {
  return {
    title: sheet.title,
    agent: sheet.agent,
    taskId: sheet.taskId,
    requirements: sheet.requirements,
    acceptance: sheet.acceptance,
    conclusions: sheet.conclusions,
    commitRef: sheet.commitRef,
    questions: sheet.questions.map((question) => ({ id: question.id, text: question.text })),
  };
}

function toReviewForm(sheet: HandoffSheet): ReviewForm {
  return {
    agent: sheet.review?.agent ?? "",
    taskId: sheet.review?.taskId ?? "",
    status: sheet.review?.status ?? "recorded",
    failure: sheet.review?.failure ?? "",
    opinions: sheet.questions.map((question) => {
      const found = sheet.review?.opinions.find((item) => item.questionId === question.id);
      return {
        questionId: question.id,
        conclusion: found?.conclusion ?? "",
        evidence: found?.evidence ?? "",
        remaining: found?.remaining ?? "",
        agrees: found?.agrees ?? true,
      };
    }),
  };
}

function updateOpinion(
  form: ReviewForm,
  index: number,
  patch: Partial<ReviewForm["opinions"][number]>,
  setReviewForm: (form: ReviewForm) => void,
) {
  setReviewForm({
    ...form,
    opinions: form.opinions.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
  });
}

function RunHandoffBar({
  context,
  blocker,
  error,
  busy,
  loading,
  hasSheet,
  onOpen,
}: {
  context: HandoffRunContext | null;
  blocker: string | null;
  error: string | null;
  busy: boolean;
  loading: boolean;
  hasSheet: boolean;
  onOpen: () => void;
}) {
  return (
    <section className="handoff-origin" aria-label="这次派单">
      {loading && !context ? <Feedback tone="loading" title="正在读取这次派单" /> : null}
      {error ? <Feedback tone="error" title="交接单没有打开">{error}</Feedback> : null}
      {context ? (
        <>
          <div className="handoff-origin-row">
            <StatusLabel tone={phaseTone(context.phase)}>
              {context.roleLabel} · {context.phaseLabel}
            </StatusLabel>
            <StatusLabel tone="neutral">分组 {context.groupId}</StatusLabel>
          </div>
          <p className="ui-meta">来自{context.sourceTask}</p>
          <p className="ui-meta">
            项目 {context.projectName} · 编号 {context.projectId} · 草稿 {context.draftId}
          </p>
          <p>{context.goal}</p>
          {context.needsApproval ? <p className="ui-meta">{context.approvalNote}</p> : null}
          {context.citations.length > 0 ? (
            <ul className="handoff-citations">
              {context.citations.map((item) => (
                <li key={`${item.groupId}:${item.uuid}`}>
                  <span className="handoff-origin-row">
                    <StatusLabel tone={citationTone(item)}>{citationLabel(item)}</StatusLabel>
                    <span>{item.fact}</span>
                  </span>
                  <p className="ui-mono">
                    {item.uuid}
                    {item.episodes.length > 0 ? ` · ${item.episodes.join(" ")}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {blocker ? <Feedback tone="error" title="还不能建立交接单">{blocker}</Feedback> : null}
      {!loading && !error && !blocker && context && !hasSheet ? (
        <Feedback
          tone="empty"
          title="这次任务还没有交接单"
          action={
            <Button loading={busy} onClick={onOpen}>
              创建交接单
            </Button>
          }
        >
          服务端会读取这次 run 的实现、评审、任务目标和已复核引用。分组用草稿上冻结的那一个。
        </Feedback>
      ) : null}
      {hasSheet ? (
        <Button variant="secondary" loading={busy} onClick={onOpen}>
          重新打开
        </Button>
      ) : null}
    </section>
  );
}

function phaseTone(phase: HandoffRunContext["phase"]): StatusTone {
  if (phase === "done") return "success";
  if (phase === "failed" || phase === "stopped") return "danger";
  if (phase === "needsYou" || phase === "launching" || phase === "waiting" || phase === "working") return "warning";
  return "neutral";
}

function citationTone(item: HandoffRunContext["citations"][number]): StatusTone {
  if (item.historical) return "warning";
  if (item.temporal === "expired") return "danger";
  if (item.temporal === "pending") return "neutral";
  return "success";
}

function citationLabel(item: HandoffRunContext["citations"][number]): string {
  if (item.historical) return "历史背景";
  if (item.temporal === "expired") return "已失效";
  if (item.temporal === "pending") return "尚未生效";
  return "当前";
}

function nextQuestionId(questions: { id: string }[]): string {
  let number = questions.length + 1;
  let id = `q-added-${number}`;
  while (questions.some((question) => question.id === id)) {
    number += 1;
    id = `q-added-${number}`;
  }
  return id;
}
