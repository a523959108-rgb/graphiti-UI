import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api";
import { Button, Feedback, SelectableList, StatusLabel, Workspace } from "../ui";
import {
  contextPackCanSelect,
  contextPackCitationIncluded,
  contextPackDelivery,
  contextPackRequest,
  contextPackSelectableCitations,
  contextPackSelection,
  contextPackStatusTone,
  downloadContextPack,
  toggleContextPackCitation,
  type ContextPackCitation,
  type ContextPackResponse,
} from "./contextPackClient";
import "./contextPack.css";

const FOCUSABLE = "button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), summary, a[href]";

export function ContextPackPanel({ draftId, onClose }: { draftId: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [pack, setPack] = useState<ContextPackResponse | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setPhase("loading");
    setError(null);
    setPack(null);
    const request = contextPackRequest(draftId);
    void api<ContextPackResponse>(request.path, {
      method: "POST",
      body: JSON.stringify(request.body),
      signal: controller.signal,
    })
      .then((body) => {
        if (controller.signal.aborted) return;
        setPack(body);
        setPhase("ready");
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setPhase("error");
        setError(caught instanceof Error ? caught.message : "上下文包读取失败");
      });
    return () => controller.abort();
  }, [attempt, draftId]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const root = dialogRef.current;
    if (!root) return;
    const nodes = trapTargets(root);
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="context-pack-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        id="context-pack-dialog"
        className="context-pack-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="context-pack-title"
        aria-describedby="context-pack-hint"
        aria-busy={phase === "loading" ? true : undefined}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="context-pack-head">
          <div>
            <h2 id="context-pack-title">项目上下文包</h2>
            <p className="ui-meta">按复核结果选择要交接的引用，再复制或下载。</p>
          </div>
          <Button variant="text" onClick={onClose}>
            关闭
          </Button>
        </div>
        <p id="context-pack-hint" className="hint-inline">
          内容来自已保存草稿和冻结分组上的只读复核。勾选只改变这次预览、复制和下载，不改草稿，也不写入记忆。方向键在一组引用里移动，Tab 到「取消勾选」或「加入交接」。
        </p>
        {phase === "loading" ? (
          <Feedback tone="loading" title="正在生成上下文包">
            正在按草稿的冻结分组核对引用和来源。
          </Feedback>
        ) : null}
        {phase === "error" ? (
          <Feedback
            tone="error"
            title="上下文包没有生成"
            action={
              <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
                重试
              </Button>
            }
          >
            {error}
          </Feedback>
        ) : null}
        {pack ? <ContextPackReady key={`${pack.draftId}:${pack.generatedAt}`} pack={pack} /> : null}
      </div>
    </div>
  );
}

export function ContextPackReady({ pack }: { pack: ContextPackResponse }) {
  const previewRef = useRef<HTMLTextAreaElement>(null);
  const [excluded, setExcluded] = useState<ReadonlySet<string> | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(() => firstFocus(pack.citations));
  const [detailOpen, setDetailOpen] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => initialOpenSections(pack));
  const selection = contextPackSelection(pack.citations, excluded);
  const delivery = contextPackDelivery(pack, selection);
  const text = delivery.text;
  const focused = pack.citations.find((citation) => citation.factUuid === focusedId) ?? null;
  const selectable = contextPackSelectableCitations(pack.citations);

  function toggleFocused() {
    if (!focused) return;
    setNotice(null);
    setExcluded((current) => toggleContextPackCitation(pack.citations, current, focused.factUuid));
  }

  async function copyPack() {
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      previewRef.current?.focus();
      previewRef.current?.select();
      setNotice("剪贴板不可用。预览框里的文字就是要复制的全文，已经选中。");
      return;
    }
    try {
      await clipboard.writeText(text);
      setNotice("已复制预览中的全文。");
    } catch {
      previewRef.current?.focus();
      previewRef.current?.select();
      setNotice("剪贴板不可用。预览框里的文字就是要复制的全文，已经选中。");
    }
  }

  function downloadPack() {
    downloadContextPack(text, delivery.fileName);
    setNotice("已开始下载。文件内容和预览是同一份文字。");
  }

  return (
    <>
      <div className="context-pack-status" aria-label="复核结果">
        <StatusLabel tone="neutral">{pack.mode === "sample" ? "样例" : "实时"}</StatusLabel>
        <StatusLabel tone="success">当前事实 {pack.counts.current}</StatusLabel>
        <StatusLabel tone="warning">历史背景 {pack.counts.historical}</StatusLabel>
        <StatusLabel tone="neutral">尚未生效 {pack.counts.pending}</StatusLabel>
        <StatusLabel tone="danger">已失效 {pack.counts.expired}</StatusLabel>
        <StatusLabel tone="neutral">无法核实 {pack.counts.unverifiable}</StatusLabel>
        <StatusLabel tone="neutral">离线 {pack.counts.offline}</StatusLabel>
      </div>
      <p className="hint-inline">
        分组 {pack.groupId} · 项目 {pack.projectName}。
        {selection.kind === "full"
          ? " 现在是完整预览。"
          : ` 已选 ${selection.factUuids.length} 条。`}
        {pack.omitted.total > 0 ? ` 预览末尾记着省略 ${pack.omitted.total} 条。` : ""}
      </p>
      {selectable.length === 0 ? (
        <Feedback tone="empty" title="没有可交接的引用">
          已失效、离线、无法核实和分组不符的引用不能加入，也不会写成当前事实。下面仍可展开核对来源、时间和复核状态。完整预览保持不变。
        </Feedback>
      ) : null}
      <Workspace
        listLabel="可交接引用"
        detailLabel="引用复核"
        listTitle="按复核结果选择"
        detailTitle="来源与时间"
        detailOpen={detailOpen}
        onCloseDetail={() => setDetailOpen(false)}
        list={
          pack.citations.length === 0 ? (
            <Feedback tone="empty" title="这份草稿没有引用">
              预览里只有任务目标、验收和约束。
            </Feedback>
          ) : (
            <div className="context-pack-groups">
              {pack.sections.map((section) => {
                const items = pack.citations.filter((citation) => citation.section === section.id);
                if (items.length === 0) return null;
                const handoffCount = items.filter(contextPackCanSelect).length;
                return (
                  <details
                    key={section.id}
                    className="context-pack-group"
                    open={openSections.has(section.id)}
                    onToggle={(event) => {
                      const next = event.currentTarget.open;
                      setOpenSections((current) => {
                        if (current.has(section.id) === next) return current;
                        const copy = new Set(current);
                        if (next) copy.add(section.id);
                        else copy.delete(section.id);
                        return copy;
                      });
                    }}
                  >
                    <summary>
                      <span>{section.title}</span>
                      <span className="ui-meta">{handoffCount > 0 ? `可交接 ${handoffCount} 条` : "不能加入"}</span>
                    </summary>
                    <SelectableList
                      items={items}
                      getKey={(citation) => citation.factUuid}
                      selectedKey={focusedId}
                      onSelect={(citation) => {
                        setFocusedId(citation.factUuid);
                        setDetailOpen(true);
                      }}
                      label={section.title}
                      renderItem={(citation) => <CitationRow citation={citation} excluded={excluded} />}
                    />
                  </details>
                );
              })}
            </div>
          )
        }
        detail={
          focused ? (
            <CitationDetail citation={focused} excluded={excluded} onToggle={toggleFocused} />
          ) : (
            <Feedback tone="empty" title="还没有引用">
              这份草稿没有保存引用。
            </Feedback>
          )
        }
      />
      <p role="status" className="hint-inline">
        {selection.kind === "full"
          ? "完整预览。复制和下载都是这段全文。"
          : `已选 ${selection.factUuids.length} 条。预览里写着已选数和复核提示。复制和下载是同一份文字。`}
      </p>
      <label className="context-pack-field" htmlFor="context-pack-preview">
        预览
        <textarea
          ref={previewRef}
          id="context-pack-preview"
          className="context-pack-preview"
          readOnly
          spellCheck={false}
          aria-label={
            selection.kind === "full"
              ? "项目上下文包预览，复制和下载使用这段全文"
              : `项目上下文包预览，已选 ${selection.factUuids.length} 条，复制和下载使用这段文字`
          }
          value={text}
        />
      </label>
      <div className="button-row">
        <Button onClick={() => void copyPack()} aria-describedby="context-pack-hint">
          复制给 Agent
        </Button>
        <Button variant="secondary" onClick={downloadPack} aria-describedby="context-pack-hint">
          下载 .md
        </Button>
        {notice ? <span role="status">{notice}</span> : null}
      </div>
    </>
  );
}

function CitationRow({
  citation,
  excluded,
}: {
  citation: ContextPackCitation;
  excluded: ReadonlySet<string> | null;
}) {
  const canSelect = contextPackCanSelect(citation);
  const included = contextPackCitationIncluded(citation, excluded);
  return (
    <>
      <span className="ui-row-title">{citation.text}</span>
      <span className="ui-row-meta">
        <StatusLabel tone={contextPackStatusTone(citation)}>{citation.mark}</StatusLabel>
        <span>{canSelect ? (included ? "已选" : "未选") : citation.blockReason ?? "不能加入"}</span>
        <span>{citation.sources[0] ? citation.sources[0].createdAtText : "没有来源时间"}</span>
      </span>
    </>
  );
}

function CitationDetail({
  citation,
  excluded,
  onToggle,
}: {
  citation: ContextPackCitation;
  excluded: ReadonlySet<string> | null;
  onToggle: () => void;
}) {
  const canSelect = contextPackCanSelect(citation);
  const included = contextPackCitationIncluded(citation, excluded);
  const savedSources = citation.savedSourceUuids.length > 0 ? citation.savedSourceUuids.join("、") : "没有";
  const currentSources =
    citation.currentSourceUuids === null
      ? "这次没有读到当前来源"
      : citation.currentSourceUuids.length > 0
        ? citation.currentSourceUuids.join("、")
        : "没有";
  return (
    <>
      <StatusLabel tone={contextPackStatusTone(citation)}>{citation.mark}</StatusLabel>
      <p className="ui-evidence-body">{citation.text}</p>
      <dl className="ui-definition">
        <dt>关系</dt>
        <dd>{citation.name}</dd>
        <dt>事实</dt>
        <dd className="ui-mono">{citation.factUuid}</dd>
        <dt>保存时</dt>
        <dd>{citation.savedValidity}</dd>
        <dt>当前</dt>
        <dd>{citation.currentValidity}</dd>
        <dt>保存来源</dt>
        <dd className="ui-mono">{savedSources}</dd>
        <dt>当前来源</dt>
        <dd className="ui-mono">{currentSources}</dd>
        <dt>来源时间</dt>
        <dd className="context-pack-sources">
          {citation.sources.length === 0
            ? "没有读到"
            : citation.sources.map((source) => `${source.uuid} · ${source.createdAtText}`).join("\n")}
        </dd>
      </dl>
      <p className="hint-inline">{citation.note}</p>
      {citation.alternate ? (
        <p className="hint-inline">
          {citation.alternate.label}：{citation.alternate.text}
        </p>
      ) : null}
      {citation.reviewHint ? <p className="hint-inline">{citation.reviewHint}</p> : null}
      {canSelect ? (
        <Button onClick={onToggle} aria-describedby="context-pack-hint">
          {included ? "取消勾选" : "加入交接"}
        </Button>
      ) : (
        <>
          <Button disabled aria-describedby="context-pack-block">
            不能加入
          </Button>
          <p id="context-pack-block" className="hint-inline">
            {citation.blockReason ?? "这条引用不能加入交接。"}
          </p>
        </>
      )}
    </>
  );
}

function firstFocus(citations: readonly ContextPackCitation[]): string | null {
  return contextPackSelectableCitations(citations)[0]?.factUuid ?? citations[0]?.factUuid ?? null;
}

function initialOpenSections(pack: ContextPackResponse): ReadonlySet<string> {
  const selectable = contextPackSelectableCitations(pack.citations).length;
  const open = new Set<string>();
  for (const section of pack.sections) {
    const items = pack.citations.filter((citation) => citation.section === section.id);
    if (items.length === 0) continue;
    const handoffCount = items.filter(contextPackCanSelect).length;
    if (handoffCount > 0 || selectable === 0) open.add(section.id);
  }
  return open;
}

function trapTargets(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) => {
    if (node.tabIndex < 0) return false;
    return node.getClientRects().length > 0;
  });
}
