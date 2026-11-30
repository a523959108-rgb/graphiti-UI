import { useState } from "react";
import { ApiError, api } from "./api";
import { formatBeijing } from "./format";

interface TraceEpisode {
  uuid: string;
  name: string;
  content: string;
  created_at: string | null;
  source_description: string;
}

interface TraceResponse {
  episodes?: TraceEpisode[];
  missing?: string[];
  rangeNote?: string;
  error?: string;
}

export function EpisodeSources({ groupId, uuids }: { groupId: string; uuids: string[] }) {
  const [opened, setOpened] = useState<string | null>(null);
  const [episode, setEpisode] = useState<TraceEpisode | null>(null);
  const [missingNote, setMissingNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function open(uuid: string) {
    setBusy(true);
    setError(null);
    setEpisode(null);
    setMissingNote(null);
    setOpened(uuid);
    try {
      const body = await api<TraceResponse>("/api/episodes/trace", {
        method: "POST",
        body: JSON.stringify({ groupId, uuids: [uuid] }),
      });
      if (body.error) throw new ApiError(body.error);
      const found = body.episodes?.find((item) => item.uuid === uuid) ?? null;
      if (found) {
        setEpisode(found);
        return;
      }
      if (body.missing?.includes(uuid) || !found) {
        setMissingNote(body.rangeNote || "当前读不到这段原文。");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "来源读取失败");
    } finally {
      setBusy(false);
    }
  }

  if (uuids.length === 0) return <p className="hint">没有来源 UUID。</p>;

  return (
    <div className="sources">
      <h4>来源</h4>
      <ul className="source-list">
        {uuids.map((uuid) => {
          const active = opened === uuid;
          return (
            <li key={uuid}>
              <p className="mono">{uuid}</p>
              <button type="button" className="btn btn-ghost" disabled={busy && active} onClick={() => void open(uuid)}>
                {active && busy ? "读取中" : "查看原文"}
              </button>
              {active && error ? <div className="banner banner-danger">{error}</div> : null}
              {active && episode ? (
                <div className="source-body">
                  {episode.name ? <p className="meta">{episode.name}</p> : null}
                  <p>{episode.content}</p>
                  <p className="meta">
                    时间 {formatBeijing(episode.created_at)} · 来源说明 {episode.source_description || "无"}
                  </p>
                </div>
              ) : null}
              {active && !busy && !error && !episode && missingNote ? (
                <p className="meta">读不到原文。{missingNote}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
