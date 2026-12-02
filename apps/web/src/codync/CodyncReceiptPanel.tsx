import { useEffect, useRef, useState } from "react";
import { CHECK_SUBMISSION_LABEL, type CodyncReceiptLink, type CodyncReceiptLinkState, type MemoryEpisode } from "@graphiti-ui/domain";
import { api } from "../api";
import type { GraphIntent } from "../intent";
import { Button, Feedback, StatusLabel, type StatusTone } from "../ui";
import { checkCodyncSubmission, fetchCodyncReceiptLink } from "./codyncClient";

interface EpisodeTraceBody {
  episodes: MemoryEpisode[];
  missing: string[];
  rangeNote: string;
}

/**
 * 打开同一任务、同一分组的导入回执。
 * 事实和来源片段都跟回执上的标识走，核对仍走原来的回执接口。
 */
export function CodyncReceiptPanel({
  botId,
  taskId,
  groupId,
  onOpenGraph,
  onOpenDiagnostic,
}: {
  botId: string;
  taskId: string;
  groupId: string;
  onOpenGraph?: (intent: Omit<GraphIntent, "nonce">) => void;
  onOpenDiagnostic?: (submissionId: string) => void;
}) {
  const [link, setLink] = useState<CodyncReceiptLink | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [episode, setEpisode] = useState<MemoryEpisode | null>(null);
  const [episodeNote, setEpisodeNote] = useState<string | null>(null);
  const [episodeError, setEpisodeError] = useState<string | null>(null);
  const [episodeLoading, setEpisodeLoading] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const id = requestId.current + 1;
    requestId.current = id;
    setLoading(true);
    setError(null);
    setLink(null);
    void fetchCodyncReceiptLink({ botId, taskId, groupId })
      .then((next) => {
        if (requestId.current !== id) return;
        setLink(next);
      })
      .catch((caught: unknown) => {
        if (requestId.current !== id) return;
        setError(caught instanceof Error ? caught.message : "回执没有读到");
      })
      .finally(() => {
        if (requestId.current === id) setLoading(false);
      });
  }, [botId, taskId, groupId]);

  const episodeUuid = link?.episodeUuid ?? null;
  const episodeGroup = link?.groupId ?? null;
  useEffect(() => {
    if (!episodeUuid || !episodeGroup) {
      setEpisode(null);
      setEpisodeNote(null);
      setEpisodeError(null);
      setEpisodeLoading(false);
      return;
    }
    let cancelled = false;
    setEpisode(null);
    setEpisodeNote(null);
    setEpisodeError(null);
    setEpisodeLoading(true);
    api<EpisodeTraceBody>("/api/episodes/trace", {
      method: "POST",
      body: JSON.stringify({ groupId: episodeGroup, uuids: [episodeUuid] }),
    })
      .then((body) => {
        if (cancelled) return;
        setEpisode(body.episodes.find((item) => item.uuid === episodeUuid && item.group_id === episodeGroup) ?? null);
        setEpisodeNote(body.rangeNote || null);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setEpisodeError(caught instanceof Error ? caught.message : "来源片段没有读到");
      })
      .finally(() => {
        if (!cancelled) setEpisodeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [episodeUuid, episodeGroup]);

  async function reload() {
    const id = requestId.current + 1;
    requestId.current = id;
    setCheckBusy(true);
    setError(null);
    try {
      const next = await fetchCodyncReceiptLink({ botId, taskId, groupId });
      if (requestId.current !== id) return;
      setLink(next);
    } catch (caught) {
      if (requestId.current !== id) return;
      setError(caught instanceof Error ? caught.message : "回执没有读到");
    } finally {
      if (requestId.current === id) setCheckBusy(false);
    }
  }

  async function check() {
    if (!link?.submissionId || !link.checkAvailable || checkBusy) return;
    setCheckBusy(true);
    setError(null);
    try {
      const receipt = await checkCodyncSubmission(link.submissionId, link.groupId);
      if (receipt.submissionId !== link.submissionId || receipt.groupId !== link.groupId) {
        setError("核对结果不是这一分组的回执");
        setCheckBusy(false);
        return;
      }
      await reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "核对失败");
      setCheckBusy(false);
    }
  }

  return (
    <section className="codync-trace" aria-label={`分组 ${groupId} 的导入回执`}>
      <h4 className="ui-section-title">这一分组的导入回执</h4>
      <p className="ui-meta">分组 {groupId}</p>
      {loading && !link ? <Feedback tone="loading" title="正在读取这一分组的回执" /> : null}
      {error ? (
        <Feedback tone="error" title="回执没有读到">
          {error}
        </Feedback>
      ) : null}
      {link?.state === "absent" ? (
        <Feedback tone="empty" title="没有这一分组的回执">
          {link.note}
        </Feedback>
      ) : null}
      {link && link.state !== "absent" ? (
        <div className="stack">
          <div className="ui-row-meta">
            <StatusLabel tone={statusTone(link.receiptStatus)}>{link.statusLabel || "回执"}</StatusLabel>
            <StatusLabel tone={linkTone(link.state)}>{linkTitle(link.state, link.mode)}</StatusLabel>
          </div>
          <p>{link.note}</p>
          {link.submissionId ? <p className="ui-mono">提交标识 {link.submissionId}</p> : null}
          {link.episodeUuid ? (
            <div className="stack">
              <h4 className="ui-section-title">来源片段</h4>
              <p className="ui-meta">
                {link.episodeName || episode?.name || "未命名片段"} · {link.episodeUuid}
              </p>
              {episodeLoading ? <Feedback tone="loading" title="正在读取来源片段" /> : null}
              {episodeError ? (
                <Feedback tone="error" title="来源片段没有读到">
                  {episodeError} 片段标识仍在上面。
                </Feedback>
              ) : null}
              {!episodeLoading && episode?.content ? <p className="ui-evidence-body">{episode.content}</p> : null}
              {!episodeLoading && !episodeError && !episode?.content ? (
                <Feedback tone="unreadable" title="这段正文当前读不到">
                  {episodeNote || "只保留了片段标识。"} {link.episodeUuid}
                </Feedback>
              ) : null}
              {onOpenGraph ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    onOpenGraph({
                      kind: "episode",
                      query: "",
                      highlight: link.episodeUuid,
                      episodeName: link.episodeName || episode?.name || "",
                      groupId: link.groupId,
                      sourceTab: "episodes",
                      ...(episode ? { episode } : {}),
                    })
                  }
                >
                  在图谱中查看这段证据
                </Button>
              ) : null}
            </div>
          ) : null}
          {link.facts.length > 0 ? (
            <div className="stack">
              <h4 className="ui-section-title">关联事实</h4>
              <ul className="codync-trace-facts">
                {link.facts.map((fact) => (
                  <li key={fact.uuid} className="codync-trace-fact">
                    <p>{fact.fact || "这条事实没有正文"}</p>
                    <p className="ui-meta">
                      {fact.name || "未命名"} · 分组 {fact.groupId}
                    </p>
                    <p className="ui-mono">{fact.uuid}</p>
                    {onOpenGraph ? (
                      <Button
                        variant="secondary"
                        onClick={() =>
                          onOpenGraph({
                            kind: "fact",
                            query: fact.fact,
                            highlight: fact.uuid,
                            groupId: fact.groupId,
                            sourceTab: "facts",
                          })
                        }
                      >
                        在图谱中查看这条事实
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {link.checkAvailable ? (
            <div className="stack">
              <p className="ui-meta">核对只读取已有片段，不会把这条提交再写一次。</p>
              <div className="button-row">
                <Button variant="secondary" loading={checkBusy} onClick={() => void check()}>
                  {checkBusy ? "正在核对" : CHECK_SUBMISSION_LABEL}
                </Button>
                {link.receiptStatus === "unconfirmed" && link.submissionId && onOpenDiagnostic ? (
                  <Button variant="secondary" onClick={() => onOpenDiagnostic(link.submissionId)}>
                    到集成诊断核对
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function statusTone(status: CodyncReceiptLink["receiptStatus"]): StatusTone {
  if (status === "matched") return "success";
  if (status === "unconfirmed") return "warning";
  return "neutral";
}

function linkTone(state: CodyncReceiptLinkState): StatusTone {
  if (state === "linked") return "success";
  if (state === "unreadable") return "danger";
  return "warning";
}

function linkTitle(state: CodyncReceiptLinkState, mode: CodyncReceiptLink["mode"]): string {
  if (state === "linked") return "已关联事实";
  if (state === "received") return mode === "sample" ? "样例待索引" : "已接收，待索引";
  if (state === "pending-index") return "事实待索引";
  if (state === "unconfirmed") return "尚未确认";
  if (state === "unlinked") return "缺少事实关联";
  if (state === "legacy") return "较早的回执";
  if (state === "unreadable") return "事实没有读到";
  return "没有回执";
}
