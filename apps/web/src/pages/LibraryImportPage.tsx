import { useEffect, useRef, useState } from "react";
import type { LibraryBatch, LibraryRow, Settings } from "@graphiti-ui/domain";
import { api } from "../api";

type Instance = { identity: string; read: boolean; write: boolean; trace: boolean; groups: string[] };
type Entry = Pick<LibraryBatch, "id" | "createdAt" | "source" | "target" | "confirmed">;
const stateNames = {
  ready: "待提交",
  skipped: "已跳过",
  checking: "结果待核对",
  queued: "已入队",
  verified: "原文已核验",
};
const matchNames = { new: "新增", duplicate: "重复", review: "差异待审", unreadable: "无法导入" };
const post = <T,>(url: string, body: unknown) => api<T>(url, { method: "POST", body: JSON.stringify(body) });
const selectable = (r: LibraryRow) => r.match === "new" || r.match === "review";

export function LibraryImportPage({ settings }: { settings: Settings }) {
  const [sourceUrl, sourceUrlSet] = useState("http://127.0.0.1:8765/mcp");
  const [targetUrl, targetUrlSet] = useState(settings.mcpUrl);
  const [sourceGroup, sourceGroupSet] = useState(settings.groupId);
  const [targetGroup, targetGroupSet] = useState(settings.groupId);
  const [sourceInfo, sourceInfoSet] = useState<Instance | null>(null);
  const [targetInfo, targetInfoSet] = useState<Instance | null>(null);
  const [sourceToken, sourceTokenSet] = useState("");
  const [targetToken, targetTokenSet] = useState("");
  const [batch, setBatch] = useState<LibraryBatch | null>(null);
  const [history, setHistory] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const refresh = async () => setHistory(await api<Entry[]>("/api/libraries/batches"));
  useEffect(() => {
    if (settings.mode === "live") void refresh().catch((e) => setError(e.message));
    return () => {
      running.current = false;
    };
  }, [settings.mode]);
  function show(b: LibraryBatch) {
    setBatch(b);
    setSelected(b.rows.filter((r) => r.match === "new").map((r) => r.episode.uuid));
  }
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  async function resume(b: LibraryBatch) {
    running.current = true;
    try {
      let next: LibraryBatch;
      do {
        next = await post<LibraryBatch>("/api/libraries/batches/" + b.id + "/step", { targetToken });
        setBatch(next);
      } while (running.current && next.rows.some((r) => r.state === "ready"));
    } finally {
      running.current = false;
    }
  }
  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h2>旧库导入</h2>
          <p>按分组读取已有 Graphiti，核对原文后复制到目标。</p>
        </div>
      </div>
      {settings.mode !== "live" ? (
        <p className="banner">请在状态页切换到实时模式。</p>
      ) : (
        <>
          <form
            className="card stack"
            onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                const b = await post<LibraryBatch>("/api/libraries/preview", {
                  source: { url: sourceUrl, group: sourceGroup },
                  target: { url: targetUrl, group: targetGroup },
                  sourceToken,
                  targetToken,
                });
                show(b);
                await refresh();
              });
            }}
          >
            <div className="form-grid">
              <label>
                来源 MCP 地址
                <input
                  type="url"
                  required
                  value={sourceUrl}
                  onChange={(e) => {
                    sourceInfoSet(null);
                    sourceUrlSet(e.target.value);
                  }}
                />
              </label>
              <label>
                目标 MCP 地址
                <input
                  type="url"
                  required
                  value={targetUrl}
                  onChange={(e) => {
                    targetInfoSet(null);
                    targetUrlSet(e.target.value);
                  }}
                />
              </label>
              <label>
                来源分组
                <input
                  list="import-source-groups"
                  required
                  value={sourceGroup}
                  onChange={(e) => sourceGroupSet(e.target.value)}
                />
              </label>
              <label>
                目标分组
                <input
                  list="import-target-groups"
                  required
                  value={targetGroup}
                  onChange={(e) => targetGroupSet(e.target.value)}
                />
              </label>
            </div>
            <div className="form-grid">
              {(["source", "target"] as const).map((side) => {
                const sourceSide = side === "source",
                  info = sourceSide ? sourceInfo : targetInfo;
                return (
                  <div key={side}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void action(async () => {
                          const result = await post<Instance>("/api/libraries/inspect", {
                            address: {
                              url: sourceSide ? sourceUrl : targetUrl,
                              group: (sourceSide ? sourceGroup : targetGroup) || "main",
                            },
                            token: sourceSide ? sourceToken : targetToken,
                          });
                          if (sourceSide) sourceInfoSet(result);
                          else targetInfoSet(result);
                        })
                      }
                    >
                      {sourceSide ? "识别来源实例" : "识别目标实例"}
                    </button>
                    {info && (
                      <p>
                        {info.identity} · 可读{info.write ? " · 提供写入工具" : " · 只读"}
                        {info.trace && " · 可溯源"} ·{" "}
                        {info.groups.length ? "可选择服务返回的分组" : "实例未列出分组，请填写已知分组"}
                      </p>
                    )}
                    <datalist id={"import-" + side + "-groups"}>
                      {info?.groups.map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                  </div>
                );
              })}
            </div>
            <details>
              <summary>访问令牌（按需填写）</summary>
              <div className="form-grid">
                <label>
                  来源令牌
                  <input
                    type="password"
                    autoComplete="off"
                    value={sourceToken}
                    onChange={(e) => sourceTokenSet(e.target.value)}
                  />
                </label>
                <label>
                  目标令牌
                  <input
                    type="password"
                    autoComplete="off"
                    value={targetToken}
                    onChange={(e) => targetTokenSet(e.target.value)}
                  />
                </label>
              </div>
              <p className="hint">令牌仅用于当前页面。恢复批次时，受保护的目标需重新填写目标令牌。</p>
            </details>
            <div>
              <button className="btn" disabled={busy}>
                读取并预览
              </button>
            </div>
          </form>
          {history.length > 0 && (
            <label className="card">
              打开已有批次
              <select
                disabled={busy}
                value={batch?.id ?? ""}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id)
                    void action(async () => {
                      const b = await api<LibraryBatch>("/api/libraries/batches/" + id);
                      targetTokenSet("");
                      sourceTokenSet("");
                      sourceInfoSet(null);
                      targetInfoSet(null);
                      targetUrlSet(b.target.url);
                      sourceUrlSet(b.source.url);
                      targetGroupSet(b.target.group);
                      sourceGroupSet(b.source.group);
                      show(b);
                    });
                }}
              >
                <option value="">选择批次</option>
                {history.map((b) => (
                  <option key={b.id} value={b.id}>
                    {new Date(b.createdAt).toLocaleString()} · {b.source.group} → {b.target.group}
                  </option>
                ))}
              </select>
            </label>
          )}
          {batch && (
            <div className="card stack">
              <h3>{batch.confirmed ? "批次回执" : "导入预览"}</h3>
              <p>
                {batch.sourceInfo} · {batch.source.url} / {batch.source.group} → {batch.targetInfo} ·{" "}
                {batch.target.url} / {batch.target.group}
              </p>
              <p>{batch.window}</p>
              <p>
                {Object.entries(matchNames)
                  .map(([k, v]) => v + " " + batch.rows.filter((r) => r.match === k).length)
                  .join(" · ")}
              </p>
              {batch.rows.map((r) => (
                <article key={r.episode.uuid} className="card stack">
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy || batch.confirmed || !selectable(r)}
                      checked={batch.confirmed ? r.state !== "skipped" : selected.includes(r.episode.uuid)}
                      onChange={(e) =>
                        setSelected((old) =>
                          e.target.checked ? [...old, r.episode.uuid] : old.filter((x) => x !== r.episode.uuid),
                        )
                      }
                    />{" "}
                    {r.episode.name} · {matchNames[r.match]}
                  </label>
                  <div className="form-grid">
                    <div>
                      <strong>来源原文</strong>
                      <p>{r.episode.content || "正文不可读"}</p>
                    </div>
                    {r.comparison && (
                      <div>
                        <strong>对照原文</strong>
                        <p>{r.comparison.content}</p>
                      </div>
                    )}
                  </div>
                  <p className="hint">
                    {r.episode.validAt || r.episode.createdAt} · {r.reason}
                    {batch.confirmed && " · " + stateNames[r.state]}
                  </p>
                  <details>
                    <summary>来源与目标标识</summary>
                    <p>来源 {r.episode.uuid}</p>
                    <p>提交 {r.submission}</p>
                    <p>目标 {r.targetUuid || "待核对"}</p>
                  </details>
                </article>
              ))}
              <div className="button-row">
                {!batch.confirmed ? (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        const b = await post<LibraryBatch>("/api/libraries/batches/" + batch.id + "/confirm", {
                          selected,
                        });
                        setBatch(b);
                        await resume(b);
                      })
                    }
                  >
                    确认所选 {selected.length} 条
                  </button>
                ) : (
                  <button className="btn" disabled={busy} onClick={() => void action(() => resume(batch))}>
                    {batch.rows.some((r) => r.state === "ready") ? "继续导入" : "核对目标回执"}
                  </button>
                )}
                {busy && running.current && (
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      running.current = false;
                    }}
                  >
                    完成当前项后暂停
                  </button>
                )}
              </div>
            </div>
          )}
          {error && (
            <p className="banner banner-amber" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
