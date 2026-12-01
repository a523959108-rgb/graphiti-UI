import { useEffect, useRef, useState } from "react";
import {
  PROJECT_MEMORY_EMPTY_QUERY,
  PROJECT_MEMORY_NAME,
  type MemoryEpisode,
  type MemoryFact,
  type ProjectMemoryTrialEpisode,
  type ProjectMemoryTrialFact,
  type ProjectMemoryTrialView,
} from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { CopyEvidenceButton } from "../p2";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, statusToneForPhase } from "../ui";
import { projectMemoryChoiceError, type ProjectMemorySetupChoice } from "./projectMemorySetupClient";
import {
  emptyProjectMemoryTrialBoard,
  openProjectMemoryTrialHop,
  projectMemoryTrialBindingKey,
  projectMemoryTrialFactRequest,
  projectMemoryTrialFactsForBinding,
  projectMemoryTrialQueryRequest,
  projectMemoryTrialShownBoard,
  projectMemoryTrialTraceRequest,
  projectMemoryVisibleGroup,
  resetProjectMemoryTrialBoard,
  settleProjectMemoryTrialHop,
  type ProjectMemoryTrialBoard,
} from "./projectMemoryTrialClient";

interface TrialProject {
  id: string;
  name: string;
  groupId: string;
}

export function ProjectMemoryTrialPanel({
  choice,
  projects,
}: {
  choice: ProjectMemorySetupChoice;
  projects: TrialProject[];
}) {
  const visible = projectMemoryVisibleGroup(choice, projects);
  const bindingKey = projectMemoryTrialBindingKey(choice);
  const visibleKey = `${visible?.projectId ?? ""}|${visible?.groupId ?? ""}`;
  const [query, setQuery] = useState(PROJECT_MEMORY_NAME);
  const [board, setBoard] = useState<ProjectMemoryTrialBoard>(() => emptyProjectMemoryTrialBoard(bindingKey, visible));
  const [selectedUuid, setSelectedUuid] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    setSelectedUuid(null);
    setDetailOpen(false);
    setCopied(null);
    setBoard((current) => resetProjectMemoryTrialBoard(current, bindingKey, visibleRef.current));
  }, [bindingKey, visibleKey]);

  const shown = projectMemoryTrialShownBoard(board, bindingKey, visible);
  const blocked = projectMemoryChoiceError(choice);
  const facts = projectMemoryTrialFactsForBinding(shown.query?.facts ?? [], visible);

  async function runHop(hop: "query" | "fact" | "trace", uuid?: string) {
    const problem = projectMemoryChoiceError(choice);
    if (problem || !visible) {
      setBoard((current) => ({ ...current, pending: "", error: problem ?? "还没有绑定分组。空白不会改用 main。" }));
      return;
    }
    const opened = openProjectMemoryTrialHop(boardRef.current, hop);
    boardRef.current = opened.board;
    setBoard(opened.board);
    if (hop === "query") {
      setSelectedUuid(null);
      setDetailOpen(false);
    }
    try {
      const request =
        hop === "query"
          ? projectMemoryTrialQueryRequest(choice, query)
          : hop === "fact"
            ? projectMemoryTrialFactRequest(choice, uuid ?? "")
            : projectMemoryTrialTraceRequest(choice, opened.board.fact?.fact?.sourceUuids ?? []);
      const body = await api<ProjectMemoryTrialView>(request.path, { method: "POST", body: JSON.stringify(request.body) });
      setBoard((current) => settleProjectMemoryTrialHop(current, opened.ticket, hop, body));
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "试用没有完成";
      setBoard((current) => settleProjectMemoryTrialHop(current, opened.ticket, hop, { error: message }));
    }
  }

  function selectFact(fact: ProjectMemoryTrialFact) {
    if (!visible || fact.groupId !== visible.groupId) return;
    setSelectedUuid(fact.uuid);
    setDetailOpen(true);
    void runHop("fact", fact.uuid);
  }

  const loaded = shown.fact?.outcome === "success" ? shown.fact.fact : null;
  const displayFact = loaded && visible && loaded.groupId === visible.groupId ? loaded : null;

  return (
    <section className="memory-trial" aria-labelledby="memory-trial-title">
      <div className="page-head">
        <h3 id="memory-trial-title">只读试用</h3>
        <p>
          在当前绑定上走连接器的三步：搜索事实、查看这一条、追踪到可读来源。每一跳都按这个项目重新核对分组。切换项目或分组会清空已经显示的结果。
        </p>
      </div>
      {visible ? (
        <dl className="ui-definition memory-trial-binding">
          <dt>当前绑定分组</dt>
          <dd className="mono">{visible.groupId}</dd>
          {visible.projectName ? (
            <>
              <dt>项目</dt>
              <dd>{visible.projectName}</dd>
            </>
          ) : (
            <>
              <dt>项目</dt>
              <dd>未选择，使用填写的分组</dd>
            </>
          )}
        </dl>
      ) : (
        <Feedback tone="empty" title="还没有绑定">
          先选择项目或填写分组，并选择样例或实时。空白不会改用 main。
        </Feedback>
      )}
      {blocked ? <p className="hint">{blocked}</p> : null}
      <form
        className="memory-setup-fields"
        onSubmit={(event) => {
          event.preventDefault();
          void runHop("query");
        }}
      >
        <label>
          查询
          <input
            id="memory-trial-query"
            value={query}
            aria-describedby="memory-trial-hint"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p id="memory-trial-hint" className="hint">
          样例可搜「{PROJECT_MEMORY_NAME}」。查询「{PROJECT_MEMORY_EMPTY_QUERY}」是空结果，不是连接失败。实时模式连不上时会单独显示服务不可用。
        </p>
        <div className="button-row">
          <Button type="submit" loading={shown.pending === "query"}>
            {shown.pending === "query" ? "搜索中" : "搜索事实"}
          </Button>
        </div>
      </form>
      <div aria-live="polite">
        {shown.pending === "query" ? <Feedback tone="loading" title="正在搜索事实" /> : null}
        {shown.error && !(facts.length > 0 && selectedUuid) ? (
          <Feedback tone="error" title="这一跳没有完成">
            {shown.error}
          </Feedback>
        ) : null}
        {shown.query && shown.query.outcome === "unavailable" ? (
          <Feedback tone="error" title={shown.query.title}>
            {shown.query.detail}
          </Feedback>
        ) : null}
        {shown.query && shown.query.outcome === "error" ? (
          <Feedback tone="error" title={shown.query.title}>
            {shown.query.detail}
          </Feedback>
        ) : null}
        {shown.query && shown.query.outcome === "zero" ? (
          <Feedback tone="empty" title={shown.query.title}>
            {shown.query.detail}
          </Feedback>
        ) : null}
        {shown.query && shown.query.outcome === "success" && facts.length === 0 ? (
          <Feedback tone="empty" title="没有可显示的事实">
            搜索结果里没有属于当前绑定分组的事实。
          </Feedback>
        ) : null}
        {facts.length > 0 && visible ? (
          <Workspace
            listLabel="试用结果"
            detailLabel="事实与来源"
            listTitle="事实"
            detailTitle="事实与来源"
            detailOpen={detailOpen}
            onCloseDetail={() => setDetailOpen(false)}
            list={
              <SelectableList
                items={facts}
                getKey={(fact) => fact.uuid}
                selectedKey={selectedUuid}
                onSelect={selectFact}
                label="搜索到的事实"
                renderItem={(fact) => (
                  <>
                    <span className="ui-row-title">{fact.fact}</span>
                    <span className="ui-row-meta">
                      <StatusLabel tone={statusToneForPhase(fact.temporal)}>{fact.temporalLabel}</StatusLabel>
                      <span className="mono">{visible.groupId}</span>
                    </span>
                  </>
                )}
              />
            }
            detail={
              shown.pending === "fact" ? (
                <Feedback tone="loading" title="正在读取这一条" />
              ) : shown.fact && shown.fact.outcome === "not-found" ? (
                <Feedback tone="unreadable" title={shown.fact.title}>
                  {shown.fact.detail}
                </Feedback>
              ) : shown.fact && (shown.fact.outcome === "error" || shown.fact.outcome === "unavailable") ? (
                <Feedback tone="error" title={shown.fact.title}>
                  {shown.fact.detail}
                </Feedback>
              ) : shown.error && selectedUuid ? (
                <Feedback tone="error" title="这一跳没有完成">
                  {shown.error}
                </Feedback>
              ) : displayFact ? (
                <TrialFactDetail
                  fact={displayFact}
                  groupId={visible.groupId}
                  query={query}
                  trace={shown.trace}
                  tracing={shown.pending === "trace"}
                  copied={copied}
                  onCopy={(uuid) => void copyUuid(uuid, setCopied)}
                  onTrace={() => void runHop("trace")}
                />
              ) : (
                <Feedback tone="empty" title="还没有选中">
                  选择一条事实。查看时会按当前绑定再读一次，不沿用搜索列表里的正文。
                </Feedback>
              )
            }
          />
        ) : null}
      </div>
    </section>
  );
}

function TrialFactDetail({
  fact,
  groupId,
  query,
  trace,
  tracing,
  copied,
  onCopy,
  onTrace,
}: {
  fact: ProjectMemoryTrialFact;
  groupId: string;
  query: string;
  trace: ProjectMemoryTrialView | null;
  tracing: boolean;
  copied: string | null;
  onCopy: (uuid: string) => void;
  onTrace: () => void;
}) {
  const episodes = (trace?.episodes ?? []).filter((episode) => episode.groupId === groupId);
  return (
    <div>
      <div className="badge-row">
        <StatusLabel tone={statusToneForPhase(fact.temporal)}>{fact.temporalLabel}</StatusLabel>
        {fact.name ? <span className="ui-meta">{fact.name}</span> : null}
      </div>
      <h3 className="ui-section-title ui-follow">{fact.fact}</h3>
      <dl className="ui-definition">
        <dt>分组</dt>
        <dd className="mono">{groupId}</dd>
        <dt>生效</dt>
        <dd className="ui-mono">{formatBeijing(fact.validAt)}</dd>
        <dt>失效</dt>
        <dd className="ui-mono">{formatBeijing(fact.invalidAt)}</dd>
      </dl>
      <div className="button-row">
        <span className="ui-mono">{fact.uuid}</span>
        <Button variant="text" onClick={() => onCopy(fact.uuid)}>
          {copied === fact.uuid ? "已复制" : copied === "" ? "剪贴板不可用" : "复制 UUID"}
        </Button>
      </div>
      <CopyEvidenceButton
        variant="inline"
        facts={[evidenceFact(fact, groupId)]}
        episodes={episodes.map((episode) => evidenceEpisode(episode, groupId))}
        query={query}
        groupId={groupId}
      />
      <div className="button-row ui-follow">
        <Button variant="secondary" loading={tracing} disabled={fact.sourceUuids.length === 0} onClick={onTrace}>
          {tracing ? "追踪中" : "追踪来源"}
        </Button>
      </div>
      {fact.sourceUuids.length === 0 ? <p className="hint">这条事实没有来源 UUID。</p> : null}
      <TrialSources trace={trace} tracing={tracing} groupId={groupId} copied={copied} onCopy={onCopy} />
    </div>
  );
}

function TrialSources({
  trace,
  tracing,
  groupId,
  copied,
  onCopy,
}: {
  trace: ProjectMemoryTrialView | null;
  tracing: boolean;
  groupId: string;
  copied: string | null;
  onCopy: (uuid: string) => void;
}) {
  if (tracing) return <Feedback tone="loading" title="正在读取来源" />;
  if (!trace) return null;
  if (trace.outcome === "error" || trace.outcome === "unavailable") {
    return (
      <Feedback tone="error" title={trace.title}>
        {trace.detail}
      </Feedback>
    );
  }
  if (trace.outcome === "zero") {
    return (
      <Feedback tone="empty" title={trace.title}>
        {trace.detail}
      </Feedback>
    );
  }
  const episodes = trace.episodes.filter((episode) => episode.groupId === groupId);
  return (
    <div className="ui-evidence-block">
      <p className="ui-section-title">{trace.title}</p>
      {trace.detail ? <p className="ui-meta">{trace.detail}</p> : null}
      {episodes.map((episode) => (
        <div key={episode.uuid}>
          <p className="ui-meta">
            {episode.name || "来源"} · {episode.sourceDescription || "无来源说明"} · {formatBeijing(episode.createdAt)}
          </p>
          {episode.content.trim() ? (
            <p className="ui-evidence-body">{episode.content}</p>
          ) : (
            <Feedback tone="unreadable" title="读不到来源正文">
              来源 UUID 仍保留。
            </Feedback>
          )}
          <UuidLine uuid={episode.uuid} copied={copied} onCopy={onCopy} />
        </div>
      ))}
      {trace.missing.map((item) => (
        <div key={item.uuid}>
          <Feedback tone="unreadable" title="来源不在可读范围">
            {item.rangeNote || "正文读不到，UUID 保留。"}
          </Feedback>
          <UuidLine uuid={item.uuid} copied={copied} onCopy={onCopy} />
        </div>
      ))}
    </div>
  );
}

function UuidLine({ uuid, copied, onCopy }: { uuid: string; copied: string | null; onCopy: (uuid: string) => void }) {
  return (
    <div className="button-row">
      <span className="ui-mono">{uuid}</span>
      <Button variant="text" onClick={() => onCopy(uuid)}>
        {copied === uuid ? "已复制" : copied === "" ? "剪贴板不可用" : "复制 UUID"}
      </Button>
    </div>
  );
}

function evidenceFact(fact: ProjectMemoryTrialFact, groupId: string): MemoryFact {
  return {
    uuid: fact.uuid,
    name: fact.name,
    fact: fact.fact,
    source_node_uuid: "",
    target_node_uuid: "",
    group_id: groupId,
    created_at: fact.validAt,
    valid_at: fact.validAt,
    invalid_at: fact.invalidAt,
    expired_at: fact.expiredAt,
    episodes: fact.sourceUuids,
    attributes: {},
  };
}

function evidenceEpisode(episode: ProjectMemoryTrialEpisode, groupId: string): MemoryEpisode {
  return {
    uuid: episode.uuid,
    name: episode.name,
    content: episode.content,
    created_at: episode.createdAt,
    source: "text",
    source_description: episode.sourceDescription,
    group_id: groupId,
  };
}

async function copyUuid(uuid: string, setCopied: (value: string) => void) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("clipboard");
    await navigator.clipboard.writeText(uuid);
    setCopied(uuid);
  } catch {
    setCopied("");
  }
}
