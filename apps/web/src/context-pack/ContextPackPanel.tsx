import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api";
import { Button, Feedback, StatusLabel } from "../ui";
import { contextPackPreviewText, contextPackRequest, type ContextPackResponse } from "./contextPackClient";
import "./contextPack.css";

export function ContextPackPanel({ draftId, onClose }: { draftId: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLTextAreaElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [pack, setPack] = useState<ContextPackResponse | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const preview = pack ? contextPackPreviewText(pack) : "";

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setPhase("loading");
    setError(null);
    setPack(null);
    setNotice(null);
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
    const nodes = [...root.querySelectorAll<HTMLElement>("button:not([disabled]), textarea:not([disabled])")];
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

  async function copyPack() {
    if (!pack) return;
    const text = preview;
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
            <p className="ui-meta">把已复核的任务和引用抄成 Markdown，交给任意 Agent。</p>
          </div>
          <Button variant="text" onClick={onClose}>
            关闭
          </Button>
        </div>
        <p id="context-pack-hint" className="hint-inline">
          Tab 可到达关闭、预览和复制。Escape 关闭。复制写入剪贴板的文字与预览框相同，只读取已保存草稿。
        </p>
        {phase === "loading" ? (
          <Feedback tone="loading" title="正在生成上下文包">
            按服务端保存的草稿和冻结分组复核引用。这一步只读取事实和来源。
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
        {pack ? (
          <>
            <div className="context-pack-status" aria-label="复核结果">
              <StatusLabel tone="neutral">{pack.mode === "sample" ? "样例" : "实时"}</StatusLabel>
              <StatusLabel tone="success">当前事实 {pack.counts.current}</StatusLabel>
              <StatusLabel tone="warning">历史背景 {pack.counts.historical}</StatusLabel>
              <StatusLabel tone="danger">已失效 {pack.counts.expired}</StatusLabel>
              <StatusLabel tone="neutral">无法核实 {pack.counts.unverifiable}</StatusLabel>
              <StatusLabel tone="neutral">离线 {pack.counts.offline}</StatusLabel>
            </div>
            <p className="hint-inline">
              分组 {pack.groupId} · 项目 {pack.projectName}。已失效是读到事实且失效时间已到。离线是服务没有返回。当前事实只收录仍有效的引用。
              {pack.omitted.total > 0 ? ` 预览末尾记着省略 ${pack.omitted.total} 条。` : ""}
            </p>
            <label className="context-pack-field" htmlFor="context-pack-preview">
              预览
              <textarea
                ref={previewRef}
                id="context-pack-preview"
                className="context-pack-preview"
                readOnly
                spellCheck={false}
                aria-label="项目上下文包预览，复制时使用这段文字"
                value={preview}
              />
            </label>
            <div className="button-row">
              <Button onClick={() => void copyPack()} aria-describedby="context-pack-hint">
                复制给 Agent
              </Button>
              {notice ? <span role="status">{notice}</span> : null}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
