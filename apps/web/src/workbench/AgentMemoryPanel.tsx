import { useEffect, useRef, useState } from "react";
import { acceptAgentMemoryPreview, type AgentMemoryPreview } from "@graphiti-ui/domain";
import { api } from "../api";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone } from "../ui";
import { agentMemoryPreviewRequest } from "./agentMemoryClient";

export function AgentMemoryPanel({
  projectId,
  projectName,
  groupId,
  botId,
  botName,
}: {
  projectId: string;
  projectName: string;
  groupId: string;
  botId: string;
  botName: string;
}) {
  const selection = { projectId, groupId, botId };
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [view, setView] = useState<AgentMemoryPreview | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!projectId.trim() || !botId.trim()) {
      setView(null);
      setError(null);
      setLoading(false);
      return;
    }
    const issued = { projectId, groupId, botId };
    let cancelled = false;
    setView(null);
    setSelectedId(null);
    setDetailOpen(false);
    setError(null);
    setLoading(true);
    const request = agentMemoryPreviewRequest(projectId, botId);
    api<AgentMemoryPreview>(request.path, { method: "POST", body: JSON.stringify(request.body) })
      .then((body) => {
        if (cancelled) return;
        const accepted = acceptAgentMemoryPreview(issued, selectionRef.current, body);
        if (!accepted) return;
        setView(accepted);
        setSelectedId(accepted.facts[0]?.uuid ?? null);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setView(null);
        setError(caught instanceof Error ? caught.message : "可见记忆没有读出来");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, groupId, botId, reloadToken]);

  const ready = !projectId.trim() || !botId.trim() ? "missing" : loading ? "loading" : error ? "error" : "ready";
  const selected = view?.facts.find((fact) => fact.uuid === selectedId) ?? null;

  return (
    <section className="agent-memory">
      <p className="hint">
        项目 {projectName || "未命名项目"} · 草稿分组 {groupId || "无"} · Bot {botName || botId || "未选择"}
        {botId ? <span className="ui-mono"> {botId}</span> : null}
        。这里确认项目实际绑定的 Graphiti 分组，并在当前授权允许时做一次只读试读。
      </p>
      <div className="agent-memory-meta">
        {view ? <StatusLabel tone={authTone(view.auth.state)}>{view.auth.label}</StatusLabel> : null}
        <StatusLabel tone="neutral">尚未做真实连接验证</StatusLabel>
      </div>
      {ready === "missing" ? (
        <Feedback tone="empty" title="先选择一个已有的 Bot">
          这份草稿还没有项目或 Bot。回到准备草稿，保存项目并选好 Bot 后再看可见记忆。
        </Feedback>
      ) : null}
      {ready === "loading" ? <Feedback tone="loading" title="正在确认分组和授权" /> : null}
      {ready === "error" ? (
        <Feedback
          tone="error"
          title="可见记忆没有读出来"
          action={
            <Button variant="secondary" onClick={() => setReloadToken((token) => token + 1)}>
              再读一次
            </Button>
          }
        >
          {error}
        </Feedback>
      ) : null}
      {ready === "ready" && view ? (
        <>
          <p className="hint">
            项目实际分组 {view.scope.groupId}。{view.auth.detail} {view.connection.detail}
            {view.scope.groupId !== groupId ? " 试读使用项目绑定的分组，不用草稿里另一份分组。" : ""}
            {view.scope.botMatchesProject ? "" : ` 所选 Bot 和项目里保存的 ${view.scope.savedBotName} 不一致，授权仍按所选 Bot 判断。`}
          </p>
          {view.reader ? (
            <p className="hint">
              读取身份：{view.reader.label}。
              {view.reader.botReadable ? "这次是在该 Bot 的权限下读取的。" : "这次不能标成该 Bot 可读。"}
            </p>
          ) : (
            <p className="hint">这次没有试读，所以没有读取身份。</p>
          )}
          <div className="button-row">
            <Button variant="secondary" onClick={() => setReloadToken((token) => token + 1)}>
              再读一次
            </Button>
          </div>
          {view.preview === "failed" ? (
            <Feedback tone="error" title="试读没有完成">
              {view.previewDetail}
            </Feedback>
          ) : null}
          {view.preview === "skipped" ? (
            <Feedback tone="empty" title="这次没有试读">
              {view.previewDetail}
            </Feedback>
          ) : null}
          {view.preview === "ready" && view.facts.length === 0 ? (
            <Feedback tone="empty" title="这个分组里没有命中">
              {view.previewDetail}
            </Feedback>
          ) : null}
          {view.preview === "ready" && view.facts.length > 0 ? (
            <Workspace
              listLabel="试读结果"
              detailLabel="事实详情"
              listTitle={`试读 ${view.facts.length}`}
              detailTitle="这条事实"
              detailOpen={detailOpen}
              onCloseDetail={() => setDetailOpen(false)}
              list={
                <SelectableList
                  items={view.facts}
                  label="当前分组的试读事实"
                  getKey={(fact) => fact.uuid}
                  selectedKey={selectedId}
                  onSelect={(fact) => {
                    setSelectedId(fact.uuid);
                    setDetailOpen(true);
                  }}
                  renderItem={(fact) => (
                    <>
                      <span className="ui-row-title">{fact.fact}</span>
                      <span className="ui-row-meta">
                        <StatusLabel tone="neutral">{fact.temporalLabel}</StatusLabel>
                        <span>{fact.groupId}</span>
                      </span>
                    </>
                  )}
                />
              }
              detail={
                selected ? (
                  <div className="agent-memory">
                    <p>{selected.fact}</p>
                    <p className="hint">
                      关系 {selected.name} · 分组 {selected.groupId} · {selected.temporalLabel}
                    </p>
                    <p className="ui-mono">事实 {selected.uuid}</p>
                    <p className="hint">
                      {view.reader
                        ? `读取身份是${view.reader.label}。${view.reader.botReadable ? "这次是在该 Bot 的权限下读取的。" : "这次不能标成该 Bot 可读。"}`
                        : "没有读取身份。"}
                    </p>
                  </div>
                ) : (
                  <Feedback tone="empty" title="还没有选中">
                    在左侧选择一条事实。
                  </Feedback>
                )
              }
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function authTone(state: AgentMemoryPreview["auth"]["state"]): StatusTone {
  if (state === "allowed") return "success";
  if (state === "denied") return "danger";
  return "warning";
}
