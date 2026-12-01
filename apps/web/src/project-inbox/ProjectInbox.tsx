import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { filterProjectInbox, type ProjectInboxDraft, type ProjectInboxFilter, type ProjectInboxItem } from "@graphiti-ui/domain";
import { api } from "../api";
import { formatBeijing } from "../format";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type StatusTone } from "../ui";
import { projectInboxRequest, projectInboxTarget, readProjectInbox, type ProjectInboxPayload } from "./projectInboxClient";
import "./projectInbox.css";

const FILTERS: Array<{ id: ProjectInboxFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "pending", label: "待处理" },
  { id: "done", label: "已完成" },
];

/**
 * 项目待办。打开项目后看每份草稿上能确定的下一步。
 * 数据来自 GET /api/project-inbox?projectId=&groupId=。跳转只走回调：
 * 继续跟踪实施、继续跟踪评审、打开已完成的实施准备评审 → onOpenRun
 * 查看待处理结论 → onOpenDraft（runId 可用于定位来源运行）
 * 查写入回执 → onOpenReceipt（submissionId 是原来的提交标识）
 * 传入草稿冻结的 projectId，不要传项目名称或 Bot。
 */
export function ProjectInbox({
  projectId,
  groupId,
  onOpenDraft,
  onOpenRun,
  onOpenReceipt,
}: {
  projectId: string;
  groupId: string;
  onOpenDraft: (target: { draftId: string; runId: string | null }) => void;
  onOpenRun: (target: { draftId: string; runId: string; role: "implement" | "review" }) => void;
  onOpenReceipt: (target: { draftId: string; submissionId: string }) => void;
}) {
  const id = projectId.trim();
  if (!id) {
    return (
      <section className="card project-inbox" aria-labelledby="project-inbox-title">
        <h3 id="project-inbox-title" className="ui-section-title">项目待办</h3>
        <Feedback tone="empty" title="先打开一个项目">
          待办按草稿上冻结的项目编号和分组汇总下一步。
        </Feedback>
      </section>
    );
  }
  return (
    <ProjectInboxLoaded
      projectId={id}
      groupId={groupId}
      onOpenDraft={onOpenDraft}
      onOpenRun={onOpenRun}
      onOpenReceipt={onOpenReceipt}
    />
  );
}

function ProjectInboxLoaded({
  projectId,
  groupId,
  onOpenDraft,
  onOpenRun,
  onOpenReceipt,
}: {
  projectId: string;
  groupId: string;
  onOpenDraft: (target: { draftId: string; runId: string | null }) => void;
  onOpenRun: (target: { draftId: string; runId: string; role: "implement" | "review" }) => void;
  onOpenReceipt: (target: { draftId: string; submissionId: string }) => void;
}) {
  const [drafts, setDrafts] = useState<ProjectInboxDraft[]>([]);
  const [items, setItems] = useState<ProjectInboxItem[]>([]);
  const [filter, setFilter] = useState<ProjectInboxFilter>("pending");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [detailOpen, setDetailOpen] = useState(true);
  const visible = useMemo(() => filterProjectInbox(items, filter), [items, filter]);
  const pendingCount = useMemo(() => filterProjectInbox(items, "pending").length, [items]);
  const doneCount = useMemo(() => filterProjectInbox(items, "done").length, [items]);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    setDrafts([]);
    setItems([]);
    try {
      const body = await api<ProjectInboxPayload>(projectInboxRequest(projectId, groupId), { signal });
      if (signal.aborted) return;
      const view = readProjectInbox(projectId, groupId, body);
      setDrafts(view.drafts);
      setItems(view.items);
    } catch (caught) {
      if (signal.aborted) return;
      setLoadError(caught instanceof Error ? caught.message : "待办没有读出来");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [projectId, groupId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, attempt]);

  useEffect(() => {
    setSelectedId((current) => {
      if (current && visible.some((item) => item.id === current)) return current;
      return visible[0]?.id ?? null;
    });
  }, [visible]);

  const selected = visible.find((item) => item.id === selectedId) ?? null;
  const sharedName = drafts.length > 0 && drafts.every((draft) => draft.projectName === drafts[0]?.projectName)
    ? drafts[0]?.projectName ?? null
    : null;

  function reload() {
    setAttempt((current) => current + 1);
  }

  function onFilterKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = FILTERS.findIndex((entry) => entry.id === filter);
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % FILTERS.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + FILTERS.length) % FILTERS.length;
    else return;
    event.preventDefault();
    const entry = FILTERS[next];
    if (!entry) return;
    setFilter(entry.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  function openItem(item: ProjectInboxItem) {
    const target = projectInboxTarget(item);
    if (!target) return;
    if (target.kind === "draft") onOpenDraft(target);
    else if (target.kind === "run") onOpenRun(target);
    else onOpenReceipt(target);
  }

  const counts: Record<ProjectInboxFilter, number> = {
    all: items.length,
    pending: pendingCount,
    done: doneCount,
  };

  return (
    <section className="card project-inbox" aria-labelledby="project-inbox-title">
      <div className="project-inbox-head">
        <h3 id="project-inbox-title" className="ui-section-title">项目待办</h3>
        <Button variant="text" onClick={reload} disabled={loading}>刷新</Button>
      </div>
      <p className="ui-meta">
        {sharedName ? <span>{sharedName} · </span> : null}
        分组 <span className="ui-mono">{groupId}</span>
        {drafts.length > 0 ? <span> · {drafts.length} 份草稿</span> : null}
      </p>
      {!loading && !loadError ? (
        <div className="project-inbox-filters" role="radiogroup" aria-label="待办状态" onKeyDown={onFilterKey}>
          {FILTERS.map((entry) => {
            const pressed = filter === entry.id;
            return (
              <Button
                key={entry.id}
                variant={pressed ? "primary" : "secondary"}
                role="radio"
                aria-checked={pressed}
                tabIndex={pressed ? 0 : -1}
                onClick={() => setFilter(entry.id)}
              >
                {entry.label} {counts[entry.id]}
              </Button>
            );
          })}
        </div>
      ) : null}
      {loadError ? (
        <Feedback
          tone="error"
          title="待办没有读出来"
          action={<Button variant="secondary" onClick={reload}>重试</Button>}
        >
          {loadError}
        </Feedback>
      ) : null}
      {loading && items.length === 0 && !loadError ? <Feedback tone="loading" title="正在读取项目待办" /> : null}
      {!loading && !loadError && visible.length === 0 ? (
        <Feedback tone="empty" title={emptyTitle(filter, drafts.length, items.length)}>
          {emptyDetail(filter, drafts.length, items.length)}
        </Feedback>
      ) : null}
      {visible.length > 0 ? (
        <Workspace
          listLabel="项目待办"
          detailLabel="待办详情"
          listTitle={`下一步 · ${visible.length}`}
          detailTitle={selected?.actionLabel ?? "详情"}
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <SelectableList
              items={visible}
              getKey={(item) => item.id}
              selectedKey={selectedId}
              label="项目待办"
              onSelect={(item) => {
                setSelectedId(item.id);
                setDetailOpen(true);
              }}
              renderItem={(item) => (
                <>
                  <span className="ui-row-title">{item.actionLabel}</span>
                  <span className="ui-row-meta">
                    <StatusLabel tone={toneOf(item)}>{item.statusLabel}</StatusLabel>
                    <span>{item.projectName}</span>
                    <span className="ui-mono">{item.groupId}</span>
                    <span>{item.roleLabel}</span>
                    <span className="project-inbox-goal">{item.draftGoal}</span>
                  </span>
                </>
              )}
            />
          }
          detail={
            selected ? (
              <>
                <StatusLabel tone={toneOf(selected)}>{selected.statusLabel}</StatusLabel>
                <dl className="ui-definition">
                  <dt>项目</dt>
                  <dd>{selected.projectName}</dd>
                  <dt>项目编号</dt>
                  <dd className="ui-mono">{selected.projectId}</dd>
                  <dt>分组</dt>
                  <dd className="ui-mono">{selected.groupId}</dd>
                  <dt>草稿</dt>
                  <dd>{selected.draftGoal}</dd>
                  <dt>草稿编号</dt>
                  <dd className="ui-mono">{selected.draftId}</dd>
                  <dt>角色</dt>
                  <dd>{selected.roleLabel}</dd>
                  <dt>状态</dt>
                  <dd>{selected.statusLabel}</dd>
                  <dt>更新</dt>
                  <dd>{formatBeijing(selected.updatedAt)}</dd>
                  {selected.runId ? (
                    <>
                      <dt>运行</dt>
                      <dd className="ui-mono">{selected.runId}</dd>
                    </>
                  ) : null}
                  {selected.submissionId ? (
                    <>
                      <dt>回执</dt>
                      <dd className="ui-mono">{selected.submissionId}</dd>
                    </>
                  ) : null}
                </dl>
                {selected.note ? (
                  <div className="ui-evidence-block">
                    <p className="ui-evidence-body">{selected.note}</p>
                  </div>
                ) : null}
                <div className="button-row">
                  <Button className="project-inbox-action" onClick={() => openItem(selected)} disabled={!projectInboxTarget(selected)}>
                    {selected.actionLabel}
                  </Button>
                </div>
              </>
            ) : (
              <Feedback tone="empty" title="还没有选中待办" />
            )
          }
        />
      ) : null}
    </section>
  );
}

function emptyTitle(filter: ProjectInboxFilter, draftCount: number, itemCount: number): string {
  if (draftCount === 0) return "这个项目还没有草稿";
  if (itemCount === 0) return "还没有能确定的下一步";
  if (filter === "pending") return "没有待处理的下一步";
  if (filter === "done") return "没有已完成的条目";
  return "还没有能确定的下一步";
}

function emptyDetail(filter: ProjectInboxFilter, draftCount: number, itemCount: number): string {
  if (draftCount === 0) return "保存任务草稿之后，这里会汇总能确定的下一步。";
  if (itemCount === 0) return "进行中的实施或评审、待审结论和写入回执会显示在这里。";
  if (filter === "pending") return "可以切换到已完成，查看已经找到对应片段的回执。";
  if (filter === "done") return "可以切换到待处理，查看还要继续的实施、评审和结论。";
  return "上下键可以移动列表。";
}

function toneOf(item: ProjectInboxItem): StatusTone {
  if (item.status === "done" || item.status === "matched" || item.status === "已找到对应片段") return "success";
  if (item.status === "failed" || item.status === "stopped") return "danger";
  if (
    item.status === "needsYou" ||
    item.status === "pending" ||
    item.status === "queued" ||
    item.status === "unconfirmed" ||
    item.status === "已入队" ||
    item.status === "暂未确认" ||
    item.status === ""
  ) {
    return "warning";
  }
  return "neutral";
}
