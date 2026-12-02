import { useEffect, useState } from "react";
import { REGRESSION_STATUS_LABEL, type RegressionReport } from "@graphiti-ui/domain";
import type { AgentMemoryPreview, MemoryEpisode, MemoryFact, TaskProject } from "@graphiti-ui/domain";
import { api } from "../api";
import { Button } from "../ui";
import { checkCodyncSubmission, fetchCodyncReceiptLink, type CodyncBatchRow } from "./codyncClient";
import { checkPoints, clientChallenge, matchClientEvidence, type AcceptanceQuestion } from "./batchEvidence";

type Checked = AcceptanceQuestion & {
  live: boolean;
  saved: boolean;
  note: string;
  preview: boolean;
  baselineKey?: string;
  caseId?: string;
  comparison?: string;
};
const post = (body: unknown) => ({
  method: "POST",
  body: JSON.stringify(body),
});

export function BatchAcceptance({
  group,
  rows,
  openReceipt,
}: {
  group: string;
  rows: CodyncBatchRow[];
  openReceipt?: (row: CodyncBatchRow) => void;
}) {
  const [projects, setProjects] = useState<TaskProject[]>([]);
  const [projectId, select] = useState("");
  const draftKeys = rows.map(
    (r) =>
      "batch-points:" +
      JSON.stringify([group, r.botId, r.taskId, r.receipt?.submissionId || r.import?.submissionId]),
  );
  const [drafts, setDrafts] = useState(() =>
    rows.map((r, i) => {
      const fallback = { question: r.name || r.taskId, phrases: "" };
      try {
        const draft = JSON.parse(localStorage.getItem(draftKeys[i]) || "null");
        return typeof draft?.question === "string" && typeof draft.phrases === "string"
          ? { question: String(draft.question), phrases: String(draft.phrases) }
          : fallback;
      } catch {
        return fallback;
      }
    }),
  );
  const questions = drafts.map((d) => d.question);
  function changeDraft(i: number, field: "question" | "phrases", value: string) {
    clear();
    const draft = { ...drafts[i], [field]: value };
    setDrafts(drafts.map((d, j) => (i === j ? draft : d)));
    try {
      localStorage.setItem(draftKeys[i], JSON.stringify(draft));
    } catch {
      notify("浏览器未保存本次编辑。");
    }
  }
  async function runCase(id: string) {
    const result = await api<{ reports: RegressionReport[] }>(
      "/api/retrieval-tests/run",
      post({ groupId: group, caseIds: [id] }),
    );
    const report = result.reports[0];
    return [
      REGRESSION_STATUS_LABEL[report.status],
      ...report.ranking
        .filter((r) => r.direction === "down" || r.direction === "dropped")
        .map((r) => "排名 " + r.baselineRank + " → " + (r.rank ?? "前十以外")),
    ].join(" · ");
  }
  async function saveBaseline(item: Checked) {
    if (!item.baselineKey || !item.preview) return;
    setBusy(true);
    try {
      let id = localStorage.getItem(item.baselineKey);
      if (!id) {
        const created = await api<{ case: { id: string } }>(
          "/api/retrieval-tests/cases",
          post({
            title: item.question,
            query: item.question,
            groupId: group,
            topK: 10,
            includes: item.expected,
          }),
        );
        id = created.case.id;
        localStorage.setItem(item.baselineKey, id);
      }
      await runCase(id);
      await api("/api/retrieval-tests/" + encodeURIComponent(id) + "/baseline", post({}));
      localStorage.setItem(item.baselineKey + ":points", JSON.stringify(item.points));
      setChecked((items) =>
        items.map((c) => (c.key === item.key ? { ...c, caseId: id!, comparison: "已保存检索基线" } : c)),
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : "基线保存失败");
    } finally {
      setBusy(false);
    }
  }
  const [checked, setChecked] = useState<Checked[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState("");
  const [run, setRun] = useState("");
  const [client, setClient] = useState<Record<string, string>>({});
  const [raw, setRaw] = useState("");
  const [auth, setAuth] = useState("");
  const project = projects.find((p) => p.id === projectId);
  useEffect(() => {
    let active = true;
    api<{ projects: TaskProject[] }>("/api/task-prep")
      .then((r) => {
        if (active) setProjects(r.projects.filter((p) => p.groupId === group && p.botId));
      })
      .catch(() => {
        if (active) notify("项目读取失败，请重新打开批次。");
      });
    return () => {
      active = false;
    };
  }, [group]);
  function clear() {
    setChecked([]);
    setClient({});
    setRun("");
    setRaw("");
    setAuth("");
    notify("");
  }
  async function verify() {
    clear();
    setBusy(true);
    try {
      const visibility = project
        ? await api<AgentMemoryPreview>(
            "/api/project-memory/visibility",
            post({ projectId, botId: project.botId }),
          ).catch(() => null)
        : null;
      const sameScope =
        !!visibility &&
        visibility.scope.groupId === group &&
        visibility.scope.projectId === projectId &&
        visibility.scope.botId === project?.botId;
      const allowed = sameScope && visibility.auth.state === "allowed";
      setAuth(!project ? "尚未选择目标助手" : sameScope ? visibility.auth.label : "目标助手授权或范围未确认");
      const result: Checked[] = [];
      for (const [i, row] of rows.entries()) {
        const item: Checked = {
          key: String(i + 1),
          question: questions[i],
          expected: [],
          live: false,
          saved: false,
          preview: false,
          note: "",
        };
        result.push(item);
        try {
          const receiptId = row.receipt?.submissionId || row.import?.submissionId;
          if (!receiptId) {
            item.note = "无回执，请先核对导入。";
            continue;
          }
          const source = {
            botId: row.botId,
            taskId: row.taskId,
            groupId: group,
          };
          let link = await fetchCodyncReceiptLink(source);
          if (link.submissionId === receiptId && !link.episodeUuid && link.checkAvailable) {
            await checkCodyncSubmission(receiptId, group);
            link = await fetchCodyncReceiptLink(source);
          }
          if (link.submissionId !== receiptId || !link.episodeUuid) {
            item.note = "尚未确认原文，请打开回执。";
            continue;
          }
          const phrases = [
            ...new Set(
              drafts[i].phrases
                .split("\n")
                .map((p) => p.trim())
                .filter(Boolean),
            ),
          ];
          if (allowed) {
            item.baselineKey =
              "batch-baseline:" +
              JSON.stringify([
                draftKeys[i],
                projectId,
                project?.botId,
                visibility.mode,
                link.episodeUuid,
                item.question,
                phrases,
              ]);
            item.caseId = localStorage.getItem(item.baselineKey) || undefined;
            if (item.caseId) {
              try {
                item.comparison = await runCase(item.caseId);
              } catch {
                item.comparison = "检索基线复测未完成";
              }
            }
          }
          const trace = await api<{
            mode: string;
            episodes: MemoryEpisode[];
            facts: MemoryFact[];
          }>("/api/episodes/trace", post({ groupId: group, uuids: [link.episodeUuid] }));
          item.live = link.mode === "live" && trace.mode === "live";
          const original = trace.episodes.find((e) => e.uuid === link.episodeUuid && e.group_id === group);
          item.saved = !!original;
          if (!original) {
            item.note = "最近 30 条中未读到原文，来源暂时无法核实。";
            continue;
          }
          if (!allowed) {
            item.note = "查看项目绑定和助手授权后再试。";
            continue;
          }
          const search = await api<{ mode: string; facts: MemoryFact[] }>(
            "/api/query/facts",
            post({ query: item.question, groupId: group, limit: 10 }),
          );
          item.live = item.live && search.mode === "live";
          const hits = search.facts.filter((f) => f.group_id === group && f.episodes.includes(link.episodeUuid!));
          const points = checkPoints(
            phrases,
            [...trace.facts, ...hits],
            group,
            link.episodeUuid,
            new Date(),
            original.content,
          );
          const frozen: AcceptanceQuestion["points"] | null =
            item.baselineKey && item.caseId
              ? JSON.parse(localStorage.getItem(item.baselineKey + ":points") || "null")
              : null;
          for (const point of points) {
            const previous = frozen?.find((p) => p.phrase === point.phrase);
            if (!previous || !point.ids.length) continue;
            point.ids = point.ids.filter((id) => previous.ids.includes(id));
            if (!point.ids.length) point.note = "来源事实已变化，请复核基线";
          }
          item.points = points;
          item.expected = [...new Set(points.flatMap((p) => p.ids))];
          item.preview =
            !!points.length && points.every((p) => p.ids.some((id) => hits.some((f) => f.uuid === id)));
          item.note = points.length
            ? points
                .map(
                  (p) =>
                    p.phrase +
                    "：" +
                    (p.ids.length && !p.ids.some((id) => hits.some((f) => f.uuid === id)) ? "未进前十" : p.note),
                )
                .join("；")
            : "请填写必答要点后核对证据。";
          if (link.mode === "sample" || visibility?.mode === "sample") item.note += "（样例）";
        } catch (e) {
          item.note = e instanceof Error ? e.message : "读取失败，请重试。";
        }
      }
      setChecked(result);
      if (allowed && visibility?.mode === "live") setRun(crypto.randomUUID());
    } catch (e) {
      notify(e instanceof Error ? e.message : "验收失败");
    } finally {
      setBusy(false);
    }
  }
  const eligible = checked.filter((c) => c.live && c.saved && c.points?.length);
  const challenge = run && project && eligible.length ? clientChallenge(run, group, project.botId, eligible) : "";
  return (
    <section className="codync-batch-item">
      <h3>批次记忆验收</h3>
      <label>
        目标项目与助手
        <select
          value={projectId}
          disabled={busy}
          onChange={(e) => {
            clear();
            select(e.target.value);
          }}
        >
          <option value="">仅核对原文</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.botName || p.botId} · {p.id}
            </option>
          ))}
        </select>
      </label>
      {rows.map((row, i) => (
        <div key={i}>
          <label>
            {i + 1}. {row.name} · 检索问题
            <input
              value={questions[i]}
              disabled={busy}
              onChange={(e) => {
                changeDraft(i, "question", e.target.value);
              }}
            />
          </label>
          <label>
            必答要点（每行一个原文短语）
            <textarea
              disabled={busy}
              value={drafts[i].phrases}
              onChange={(e) => changeDraft(i, "phrases", e.target.value)}
            />
          </label>
          {checked[i]?.comparison && <p>{checked[i].comparison}</p>}
          {checked[i]?.preview &&
            checked[i].baselineKey &&
            (!checked[i].caseId || checked[i].comparison === REGRESSION_STATUS_LABEL.none) && (
              <Button disabled={busy} onClick={() => void saveBaseline(checked[i])}>
                保存本题检索基线
              </Button>
            )}
          {checked[i] && (
            <p>
              {checked[i].saved ? "原文已读回" : "原文未确认"} · {checked[i].note} · 客户端回传：
              {client[String(i + 1)] || "未验证"}
              {openReceipt && (row.receipt || row.import) && (
                <Button variant="text" onClick={() => openReceipt(row)}>
                  查看回执
                </Button>
              )}
            </p>
          )}
        </div>
      ))}
      <Button disabled={busy || questions.some((q) => !q.trim())} onClick={() => void verify()}>
        {busy ? "核对中" : "运行只读验收"}
      </Button>
      {checked.length > 0 && (
        <p role="status">
          分组 {group} · {auth} · 共 {rows.length} 条，原文读回 {checked.filter((c) => c.saved).length}，控制台命中{" "}
          {checked.filter((c) => c.preview).length}，客户端要点及引用匹配{" "}
          {Object.values(client).filter((v) => v === "要点及引用匹配").length}。
        </p>
      )}
      {challenge && (
        <>
          <label>
            复制到目标助手的新会话
            <textarea readOnly value={challenge} />
          </label>
          <label>
            粘贴该会话返回的 JSON
            <textarea
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
                setClient({});
                notify("");
              }}
            />
          </label>
          <Button
            variant="secondary"
            onClick={() => {
              try {
                setClient(matchClientEvidence(raw, run, group, project!.botId, eligible));
                notify("已逐项核对引用与原文短语，同义表达和否定语境请结合回传回答复核。");
              } catch (e) {
                notify(e instanceof Error ? e.message : "回传格式错误");
              }
            }}
          >
            核对客户端回传
          </Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
