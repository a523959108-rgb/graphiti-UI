import { useCallback, useEffect, useRef, useState } from "react";
import {
  CANDIDATE_QUEUE_NOTE,
  CANDIDATE_STATUS_LABEL,
  formatCandidateCopy,
  type CandidateSource,
  type CandidateStatus,
  type CandidateView,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone } from "../ui";
import "./candidates.css";

const STATUSES: CandidateStatus[] = ["pending", "adopted", "deferred"];

function toneOf(status: CandidateStatus): StatusTone {
  if (status === "adopted") return "success";
  if (status === "pending") return "warning";
  return "neutral";
}

function preview(summary: string): string {
  const flat = summary.replace(/\s+/g, " ").trim();
  return flat.length > 72 ? `${flat.slice(0, 72)}…` : flat;
}

export function CandidateQueue({
  projectId,
  groupId,
  reloadToken,
  pinnedRunId,
  onTrace,
}: {
  projectId: string;
  groupId: string;
  reloadToken: number;
  pinnedRunId: string | null;
  onTrace: (source: CandidateSource, target: "task" | "writeback") => void;
}) {
  const [items, setItems] = useState<CandidateView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detailOpen, setDetailOpen] = useState(true);
  const pinnedRef = useRef(pinnedRunId);
  pinnedRef.current = pinnedRunId;

  const load = useCallback(async (pinRunId: string | null) => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ projectId, groupId });
      const body = await api<{ candidates: CandidateView[] }>(`/api/candidates?${query}`);
      setItems(body.candidates);
      setLoadError(null);
      setSelectedId((current) => {
        if (pinRunId) {
          const match = body.candidates.find((item) => item.source.runId === pinRunId);
          if (match) return match.id;
        }
        if (current && body.candidates.some((item) => item.id === current)) return current;
        return body.candidates[0]?.id ?? null;
      });
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "队列没有读出来");
    } finally {
      setLoading(false);
    }
  }, [projectId, groupId]);

  useEffect(() => {
    void load(pinnedRef.current);
  }, [load, reloadToken]);

  const selected = items.find((item) => item.id === selectedId) ?? null;

  async function changeStatus(id: string, status: CandidateStatus) {
    setBusy(true);
    setActionError(null);
    try {
      const body = await api<{ candidate: CandidateView }>(`/api/candidates/${id}`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
      setItems((current) => current.map((item) => (item.id === body.candidate.id ? body.candidate : item)));
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "没有改成这个状态");
    } finally {
      setBusy(false);
    }
  }

  async function copy(candidate: CandidateView) {
    const text = `${formatCandidateCopy(candidate)}\n更新 ${formatBeijing(candidate.updatedAt)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setActionError(null);
    } catch {
      setCopied(false);
      setActionError("没有复制到剪贴板");
    }
  }

  return (
    <section className="card candidate-queue" aria-labelledby="candidate-queue-title">
      <div className="candidate-queue-head">
        <h3 id="candidate-queue-title">待采纳结论</h3>
        <Button variant="text" onClick={() => void load(null)}>
          刷新
        </Button>
      </div>
      <p className="ui-meta">{CANDIDATE_QUEUE_NOTE}</p>
      {loadError ? (
        <Feedback
          tone="error"
          title="队列没有读出来"
          action={
            <Button variant="secondary" onClick={() => void load(null)}>
              重试
            </Button>
          }
        >
          {loadError}
        </Feedback>
      ) : null}
      {items.length === 0 && loading ? <Feedback tone="loading" title="正在读取队列" /> : null}
      {items.length === 0 && !loading && !loadError ? (
        <Feedback tone="empty" title="还没有待采纳结论">
          从当前已完成的实施或评审任务加入一条。队列里的决定不会写入 Graphiti。
        </Feedback>
      ) : null}
      {items.length > 0 ? (
        <Workspace
          listLabel="待采纳结论队列"
          detailLabel="候选结论详情"
          listTitle={`队列 · ${items.length}`}
          detailTitle="详情"
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <SelectableList
              items={items}
              getKey={(item) => item.id}
              selectedKey={selectedId}
              onSelect={(item) => {
                setSelectedId(item.id);
                setDetailOpen(true);
                setCopied(false);
                setActionError(null);
              }}
              label="待采纳结论"
              renderItem={(item) => (
                <>
                  <span className="ui-row-title">{preview(item.source.summary)}</span>
                  <span className="ui-row-meta">
                    <StatusLabel tone={toneOf(item.status)}>{item.statusLabel}</StatusLabel>
                    <span>{item.source.projectName}</span>
                    <span className="ui-mono">{item.source.groupId}</span>
                    <span>
                      {item.roleLabel} · {item.source.botName}
                    </span>
                  </span>
                </>
              )}
            />
          }
          detail={
            selected ? (
              <>
                <StatusLabel tone={toneOf(selected.status)}>{selected.statusLabel}</StatusLabel>
                <dl className="ui-definition">
                  <dt>项目</dt>
                  <dd>{selected.source.projectName}</dd>
                  <dt>项目编号</dt>
                  <dd className="ui-mono">{selected.source.projectId}</dd>
                  <dt>分组</dt>
                  <dd className="ui-mono">{selected.source.groupId}</dd>
                  <dt>角色</dt>
                  <dd>{selected.roleLabel}</dd>
                  <dt>Bot</dt>
                  <dd>
                    {selected.source.botName} · <span className="ui-mono">{selected.source.botId}</span>
                  </dd>
                  <dt>任务</dt>
                  <dd className="ui-mono">{selected.source.taskId}</dd>
                  <dt>Run</dt>
                  <dd className="ui-mono">{selected.source.runId}</dd>
                  <dt>交接</dt>
                  <dd className="ui-mono">{selected.source.handoffId}</dd>
                  <dt>更新</dt>
                  <dd>{formatBeijing(selected.updatedAt)}</dd>
                </dl>
                <div className="ui-evidence-block">
                  <p className="ui-evidence-body">{selected.source.summary}</p>
                </div>
                <p className="ui-meta">{selected.writeback.note}</p>
                {actionError ? (
                  <Feedback tone="error" title="这一步没有完成">
                    {actionError}
                  </Feedback>
                ) : null}
                {copied ? <p className="ui-meta">已复制结论和来源。</p> : null}
                <div className="button-row">
                  {STATUSES.map((status) => (
                    <Button
                      key={status}
                      variant={selected.status === status ? "primary" : "secondary"}
                      disabled={busy || selected.status === status}
                      aria-pressed={selected.status === status}
                      onClick={() => void changeStatus(selected.id, status)}
                    >
                      {CANDIDATE_STATUS_LABEL[status]}
                    </Button>
                  ))}
                </div>
                <div className="button-row">
                  <Button variant="secondary" onClick={() => void copy(selected)}>
                    复制结论
                  </Button>
                  <Button variant="secondary" onClick={() => onTrace(selected.source, "task")}>
                    追到来源
                  </Button>
                  <Button variant="text" onClick={() => onTrace(selected.source, "writeback")}>
                    去交接回写
                  </Button>
                </div>
              </>
            ) : (
              <Feedback tone="empty" title="还没有选中结论" />
            )
          }
        />
      ) : null}
    </section>
  );
}
