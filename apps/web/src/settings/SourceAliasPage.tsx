import { useEffect, useState } from "react";
import type { Settings, SourceAliasRow } from "@graphiti-ui/domain";
import { api } from "../api";
import { SourceBadge } from "../activity/SourceBadge";
import { SourceAliasBackupPanel } from "./SourceAliasBackupPanel";
import type { SourceAliasCatalog } from "./sourceAliasBackup";
import "./source-alias.css";

function draftsFrom(rows: SourceAliasRow[], previous: Record<string, string>, keepPrevious: boolean): Record<string, string> {
  const next: Record<string, string> = {};
  for (const row of rows) {
    next[row.sourceDescription] =
      keepPrevious && previous[row.sourceDescription] !== undefined
        ? previous[row.sourceDescription]
        : (row.agentName ?? "");
  }
  return next;
}

function originText(row: SourceAliasRow): string {
  if (row.origin === "user") return row.agentName ? "你的映射" : "已取消映射";
  if (row.origin === "builtin") return "内置映射";
  return "尚未映射";
}

/**
 * 来源别名。左侧导航「设置」渲染本页。
 * 活动流只消费接口返回的标签和筛选项，映射表不写在页面里。
 */
export function SourceAliasPage() {
  const [groupDraft, setGroupDraft] = useState("main");
  const [groupId, setGroupId] = useState("main");
  const [catalog, setCatalog] = useState<SourceAliasCatalog | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  async function load(nextGroup: string, keepDrafts: boolean) {
    setBusy(true);
    setError(null);
    try {
      const body = await api<SourceAliasCatalog>(`/api/source-aliases?groupId=${encodeURIComponent(nextGroup)}`);
      setCatalog(body);
      setGroupId(body.groupId);
      setGroupDraft(body.groupId);
      setDrafts((current) => draftsFrom(body.rows, current, keepDrafts));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "来源别名读取失败");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let initialGroup = "main";
      try {
        const settings = await api<Settings>("/api/settings");
        if (cancelled) return;
        initialGroup = settings.groupId || "main";
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "设置读取失败");
      }
      if (!cancelled) await load(initialGroup, false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(row: SourceAliasRow, agentName: string | null) {
    setSaving(row.sourceDescription);
    setError(null);
    setNotice(null);
    try {
      const body = await api<SourceAliasCatalog>("/api/source-aliases", {
        method: "PUT",
        body: JSON.stringify({
          sourceDescription: row.sourceDescription,
          agentName,
          groupId,
        }),
      });
      setCatalog(body);
      setGroupId(body.groupId);
      setDrafts((current) => {
        const next = draftsFrom(body.rows, current, true);
        const saved = body.rows.find((item) => item.sourceDescription === row.sourceDescription);
        next[row.sourceDescription] = saved?.agentName ?? "";
        return next;
      });
      setNotice(
        agentName
          ? `已把这条来源说明归到「${agentName}」。打开活动流就会换成这个标签和筛选项，不用重启。`
          : "已取消映射。这条来源说明回到「来源未知」。打开活动流就能看到，不用重启。",
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "来源别名保存失败");
    } finally {
      setSaving(null);
    }
  }

  const rows = catalog?.rows ?? [];
  const seen = rows.filter((row) => row.seen);
  const unseen = rows.filter((row) => !row.seen);

  return (
    <section className="page">
      <div className="page-head">
        <h2>来源别名</h2>
        <p>
          把一条来源说明归到你认得的 Agent。多条不同的说明可以填同一个名称，活动流会收成一个筛选项。比较前若说明以 `submission:` 加提交标识和一个空格开头，会先去掉这一段；其余仍是去掉首尾空白后的全文相等，前缀相近不会并到一起。活动项上的来源说明保留原文。活动流里的入库时间仍是北京时间（Asia/Shanghai）。
        </p>
      </div>
      {catalog?.mode === "sample" ? (
        <div className="banner banner-amber">样例模式：数据只在本进程内存里，不会写入 Graphiti。</div>
      ) : null}
      {catalog?.note ? <p className="hint">{catalog.note}</p> : null}
      {catalog ? (
        <SourceAliasBackupPanel
          aliases={catalog.aliases ?? []}
          revision={catalog.revision ?? ""}
          groupId={groupId}
          onCatalog={(body) => {
            setCatalog(body);
            setGroupId(body.groupId);
            setGroupDraft(body.groupId);
            setDrafts(draftsFrom(body.rows, {}, false));
            setNotice(null);
            setError(null);
          }}
        />
      ) : null}
      <form
        className="toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setNotice(null);
          void load(groupDraft, false);
        }}
      >
        <input aria-label="分组" value={groupDraft} onChange={(event) => setGroupDraft(event.target.value)} />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "读取中" : "按分组刷新"}
        </button>
      </form>
      {error ? <div className="banner banner-danger">{error}</div> : null}
      {notice ? <div className="banner banner-green">{notice}</div> : null}
      {seen.length > 0 ? <h3 className="alias-section">出现过的来源说明</h3> : null}
      <div className="alias-list">
        {seen.map((row) => (
          <AliasRow key={row.sourceDescription} row={row} draft={drafts[row.sourceDescription] ?? ""} saving={saving} onDraft={(value) => setDrafts((current) => ({ ...current, [row.sourceDescription]: value }))} onSave={save} />
        ))}
      </div>
      {unseen.length > 0 ? (
        <>
          <h3 className="alias-section">还没出现的映射</h3>
          <p className="hint">这些说明还没出现在当前分组的最近片段里。内置规则只是默认种子，填上 Agent 名称并保存后，以你填的为准。</p>
        </>
      ) : null}
      <div className="alias-list">
        {unseen.map((row) => (
          <AliasRow key={row.sourceDescription} row={row} draft={drafts[row.sourceDescription] ?? ""} saving={saving} onDraft={(value) => setDrafts((current) => ({ ...current, [row.sourceDescription]: value }))} onSave={save} />
        ))}
      </div>
      {!busy && catalog && rows.length === 0 ? <p className="hint">这个分组里还没有可设置的来源说明。</p> : null}
    </section>
  );
}

function AliasRow({
  row,
  draft,
  saving,
  onDraft,
  onSave,
}: {
  row: SourceAliasRow;
  draft: string;
  saving: string | null;
  onDraft: (value: string) => void;
  onSave: (row: SourceAliasRow, agentName: string | null) => Promise<void>;
}) {
  const pending = saving === row.sourceDescription;
  const nextName = draft.trim();
  const saveDisabled = pending || nextName === (row.agentName ?? "");
  const cancelDisabled = pending || (row.agentName == null && row.kind === "unknown");
  return (
    <article className="result">
      <div className="alias-row-top">
        <SourceBadge label={row.label} kind={row.kind} />
        <div className="alias-meta">
          <span>{originText(row)}</span>
          <span>{row.seen ? `出现 ${row.count} 次` : "尚未出现"}</span>
        </div>
      </div>
      <p className="mono alias-description">{row.sourceDescription}</p>
      <form
        className="alias-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(row, nextName ? nextName : null);
        }}
      >
        <label>
          Agent 名称
          <input
            aria-label={`Agent 名称 ${row.sourceDescription}`}
            value={draft}
            placeholder="填你认得的 Agent 名称"
            onChange={(event) => onDraft(event.target.value)}
          />
        </label>
        <button className="btn" type="submit" disabled={saveDisabled}>
          {pending ? "保存中" : "保存"}
        </button>
        <button
          className="btn btn-ghost"
          type="button"
          disabled={cancelDisabled}
          onClick={() => void onSave(row, null)}
        >
          取消映射
        </button>
      </form>
    </article>
  );
}
