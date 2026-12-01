import { useMemo, useState } from "react";
import {
  buildEvidenceText,
  evidenceFromFact,
  evidenceFromLink,
  type GraphLink,
  type MemoryEpisode,
  type MemoryFact,
} from "@graphiti-ui/domain";
import "./p2.css";

export function CopyEvidenceButton({
  facts,
  links,
  episodes,
  asOfDate,
  query,
  groupId,
  variant = "panel",
}: {
  facts?: MemoryFact[];
  links?: GraphLink[];
  episodes?: MemoryEpisode[];
  asOfDate?: string | null;
  query?: string;
  groupId?: string;
  variant?: "panel" | "inline";
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const text = useMemo(() => {
    try {
      const rows = facts ? facts.map(evidenceFromFact) : (links ?? []).map(evidenceFromLink);
      return buildEvidenceText({
        facts: rows,
        episodes: (episodes ?? []).map((episode) => ({
          uuid: episode.uuid,
          name: episode.name,
          content: episode.content,
        })),
        asOfDate,
        query,
        groupId,
      });
    } catch (error) {
      return error instanceof Error ? error.message : "无法生成证据";
    }
  }, [asOfDate, episodes, facts, groupId, links, query]);
  const empty = facts ? facts.length === 0 : (links ?? []).length === 0;

  function copy() {
    const clipboard = navigator.clipboard;
    if (!clipboard) {
      setMessage("剪贴板不可用，请在下面的文本里全选复制。");
      setOpen(true);
      return;
    }
    void clipboard.writeText(text).then(
      () => setMessage("已复制到剪贴板。"),
      () => {
        setMessage("剪贴板不可用，请在下面的文本里全选复制。");
        setOpen(true);
      },
    );
  }

  if (variant === "inline") {
    return (
      <div className="p2-inline-evidence">
        <button className="btn btn-ghost btn-sm" type="button" disabled={empty} onClick={copy}>
          复制证据
        </button>
        <button className="text-button" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? "收起证据" : "查看证据"}
        </button>
        {message ? <span className="hint">{message}</span> : null}
        {open ? <textarea className="p2-evidence" readOnly aria-label="证据文本" value={text} /> : null}
      </div>
    );
  }

  return (
    <section className="p2-panel" aria-label="复制证据">
      <h3>复制证据</h3>
      <p className="p2-note">
        把当前事实、来源 UUID、原文摘要、分组和时间状态抄成一段中文。正文还没读到时仍保留来源 UUID。不包含密钥，也不包含 MCP 地址以外的本机配置。
      </p>
      <div className="button-row">
        <button className="btn" type="button" disabled={empty} onClick={copy}>
          复制证据
        </button>
        {message ? <span className="hint">{message}</span> : null}
      </div>
      <textarea className="p2-evidence" readOnly aria-label="证据文本" value={text} />
    </section>
  );
}
