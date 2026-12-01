import { useEffect, useRef, useState } from "react";
import { Button, Feedback, SelectableList, StatusLabel, Workspace } from "../ui";
import { api } from "../api";
import {
  projectMemoryChoiceError,
  projectMemoryConfigRequest,
  projectMemoryCopyText,
  projectMemoryTestRequest,
  type ProjectMemorySetupChoice,
} from "./projectMemorySetupClient";
import { ProjectMemoryTrialPanel } from "./ProjectMemoryTrialPanel";
import "./project-memory-setup.css";

interface SetupProject {
  id: string;
  name: string;
  groupId: string;
}

interface SetupCatalog {
  projects: SetupProject[];
  mcpUrl: string;
  entryPoint: string;
  entryReady: boolean;
  steps: string[];
  note: string;
}

interface ConfigBody {
  projectId: string | null;
  projectName: string | null;
  groupId: string;
  mode: "sample" | "live";
  mcpUrl: string;
  entryPoint: string;
  entryReady: boolean;
  configText: string;
  steps: string[];
}

interface ProbeFact {
  uuid: string;
  fact: string;
  groupId: string;
  temporalLabel: string;
}

interface ProbeBody {
  outcome: "missing-build" | "unavailable" | "zero" | "success" | "error";
  title: string;
  detail: string;
  groupId: string;
  mode: "sample" | "live";
  query: string;
  tools: string[];
  facts: ProbeFact[];
  isolated: boolean;
}

export function ProjectMemorySetupPanel() {
  const [catalog, setCatalog] = useState<SetupCatalog | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [groupDraft, setGroupDraft] = useState("");
  const [mode, setMode] = useState<ProjectMemorySetupChoice["mode"]>("");
  const [config, setConfig] = useState<ConfigBody | null>(null);
  const [configKey, setConfigKey] = useState("");
  const [probe, setProbe] = useState<ProbeBody | null>(null);
  const [probeKey, setProbeKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [testing, setTesting] = useState(false);
  const jsonRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const body = await api<SetupCatalog>("/api/project-memory/setup");
        if (cancelled) return;
        setCatalog(body);
        setError(null);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "项目记忆连接器读取失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const projects = catalog?.projects ?? [];
  const selected = projects.find((project) => project.id === selectedId) ?? null;
  const choice: ProjectMemorySetupChoice = {
    projectId: selected?.id ?? "",
    groupId: groupDraft,
    mode,
  };
  const requestKey = `${choice.projectId}|${choice.projectId ? "" : choice.groupId.trim()}|${choice.mode}`;
  const shownConfig = config && configKey === requestKey ? config : null;
  const shownProbe = probe && probeKey === requestKey ? probe : null;
  const steps = shownConfig?.steps ?? catalog?.steps ?? [];
  const entryReady = shownConfig?.entryReady ?? catalog?.entryReady ?? false;
  const entryPoint = shownConfig?.entryPoint ?? catalog?.entryPoint ?? "";
  const mcpUrl = shownConfig?.mcpUrl ?? catalog?.mcpUrl ?? "";

  async function generate() {
    const blocked = projectMemoryChoiceError(choice);
    setProbe(null);
    setNotice(null);
    if (blocked) {
      setError(blocked);
      setConfig(null);
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const request = projectMemoryConfigRequest(choice);
      const body = await api<ConfigBody>(request.path, { method: "POST", body: JSON.stringify(request.body) });
      setConfig(body);
      setConfigKey(requestKey);
    } catch (caught) {
      setConfig(null);
      setError(caught instanceof Error ? caught.message : "配置生成失败");
    } finally {
      setGenerating(false);
    }
  }

  async function copyConfig() {
    if (!shownConfig?.configText) return;
    const text = projectMemoryCopyText(shownConfig.configText);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard");
      await navigator.clipboard.writeText(text);
      setNotice("已复制。到 Codync 的 Custom connector Config 里粘贴整段。");
      setError(null);
    } catch {
      setNotice("浏览器没有写入剪贴板。配置已选中，请用键盘复制。");
      jsonRef.current?.focus();
      jsonRef.current?.select();
    }
  }

  async function runTest() {
    const blocked = projectMemoryChoiceError(choice);
    setNotice(null);
    if (blocked) {
      setError(blocked);
      setProbe(null);
      return;
    }
    setTesting(true);
    setError(null);
    setProbe(null);
    try {
      const request = projectMemoryTestRequest(choice);
      const body = await api<ProbeBody>(request.path, { method: "POST", body: JSON.stringify(request.body) });
      setProbe(body);
      setProbeKey(requestKey);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "连接器测试失败");
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="page memory-setup" aria-labelledby="memory-setup-title">
      <div className="page-head">
        <h2 id="memory-setup-title">项目记忆连接器</h2>
        <p>
          给 Codync 用的只读连接器。分组写进启动配置，三个工具都不接受分组参数。选择已有项目时使用它绑定的 Graphiti 分组；不选项目时要自己填写，留空不会回退到 main。
        </p>
      </div>
      {loading ? <Feedback tone="loading" title="正在读取项目和连接器入口" /> : null}
      {error ? <Feedback tone="error" title={catalog ? "还不能继续" : "读取失败"}>{error}</Feedback> : null}
      {notice ? (
        <div className="banner banner-green" role="status">
          {notice}
        </div>
      ) : null}
      <Workspace
        split="editor"
        listLabel="已有项目"
        detailLabel="连接配置"
        listTitle="已有项目"
        detailTitle="连接配置"
        list={
          <>
            <Button variant={selected ? "text" : "secondary"} aria-pressed={!selected} onClick={() => setSelectedId(null)}>
              改为填写分组
            </Button>
            {projects.length === 0 ? (
              <Feedback tone="empty" title="还没有项目">
                可以直接填写分组。空白不会改用 main。
              </Feedback>
            ) : (
              <SelectableList
                items={projects}
                getKey={(project) => project.id}
                selectedKey={selected?.id ?? null}
                onSelect={(project) => setSelectedId(project.id)}
                label="已有项目"
                renderItem={(project) => (
                  <>
                    <span className="ui-row-title">{project.name}</span>
                    <span className="ui-row-meta">
                      <span>绑定分组</span>
                      <span className="mono">{project.groupId}</span>
                    </span>
                  </>
                )}
              />
            )}
          </>
        }
        detail={
          <form
            className="memory-setup-fields"
            onSubmit={(event) => {
              event.preventDefault();
              void generate();
            }}
          >
            <div className="memory-setup-entry">
              <StatusLabel tone={entryReady ? "success" : "warning"}>{entryReady ? "入口已构建" : "尚未构建"}</StatusLabel>
              <span className="mono">{entryPoint || "正在解析入口"}</span>
            </div>
            <dl className="ui-definition">
              <dt>回环地址</dt>
              <dd className="mono">{mcpUrl || "尚未读取"}</dd>
              {selected ? (
                <>
                  <dt>绑定分组</dt>
                  <dd className="mono">{selected.groupId}</dd>
                </>
              ) : null}
            </dl>
            {selected ? (
              <p className="hint">分组来自项目记录。要改用别的分组，先点「改为填写分组」。</p>
            ) : (
              <label>
                分组
                <input
                  value={groupDraft}
                  aria-describedby="memory-group-hint"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setGroupDraft(event.target.value)}
                />
              </label>
            )}
            {selected ? null : (
              <p id="memory-group-hint" className="hint">
                没有选择项目时必须填写。留空不会回退到 main。
              </p>
            )}
            <fieldset className="memory-setup-modes">
              <legend>模式</legend>
              <label className="memory-setup-choice">
                <input
                  type="radio"
                  name="project-memory-mode"
                  value="sample"
                  checked={mode === "sample"}
                  onChange={() => setMode("sample")}
                />
                样例
              </label>
              <label className="memory-setup-choice">
                <input
                  type="radio"
                  name="project-memory-mode"
                  value="live"
                  checked={mode === "live"}
                  onChange={() => setMode("live")}
                />
                实时
              </label>
            </fieldset>
            <p className="hint">
              样例使用内置的「同名项目」，只在 alpha-memory 和 beta-memory 有数据，不连接 Graphiti。实时使用上面的回环地址。两种模式都没有默认值。
            </p>
            <div className="button-row">
              <Button type="submit" loading={generating}>
                {generating ? "生成中" : "生成配置"}
              </Button>
              <Button type="button" variant="secondary" disabled={!shownConfig?.configText} onClick={() => void copyConfig()}>
                复制 JSON
              </Button>
              <Button type="button" variant="secondary" loading={testing} onClick={() => void runTest()}>
                {testing ? "测试中" : "测试连接器"}
              </Button>
            </div>
            {shownConfig ? (
              <p className="hint">
                将绑定分组 {shownConfig.groupId}，模式{shownConfig.mode === "sample" ? "样例" : "实时"}。
                {shownConfig.projectName ? ` 项目「${shownConfig.projectName}」。` : ""}
              </p>
            ) : config ? (
              <p className="hint">分组或模式已改，刚才的 JSON 已收回。请重新生成后再复制。</p>
            ) : null}
            <label>
              Codync Custom connector 配置
              <textarea
                ref={jsonRef}
                className="memory-setup-json"
                readOnly
                value={shownConfig?.configText ?? ""}
                aria-label="Codync Custom connector 配置"
                placeholder="生成后出现在这里，可以整段复制。"
              />
            </label>
            {steps.length > 0 ? (
              <div>
                <h3 className="ui-section-title">贴到 Codync</h3>
                <ol className="memory-setup-steps">
                  {steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </div>
            ) : null}
            <div aria-live="polite">
              {testing ? <Feedback tone="loading" title="正在测试连接器" /> : null}
              {shownProbe ? <ProbeResult probe={shownProbe} /> : null}
            </div>
          </form>
        }
      />
      <ProjectMemoryTrialPanel choice={choice} projects={projects} />
    </section>
  );
}

function ProbeResult({ probe }: { probe: ProbeBody }) {
  if (probe.outcome === "missing-build") {
    return (
      <Feedback tone="unreadable" title={probe.title}>
        {probe.detail}
      </Feedback>
    );
  }
  if (probe.outcome === "unavailable" || probe.outcome === "error") {
    return (
      <Feedback tone="error" title={probe.title}>
        {probe.detail}
      </Feedback>
    );
  }
  if (probe.outcome === "zero") {
    return (
      <Feedback tone="empty" title={probe.title}>
        {probe.detail}
      </Feedback>
    );
  }
  return (
    <div>
      <StatusLabel tone="success">{probe.title}</StatusLabel>
      <p className="hint">{probe.detail}</p>
      <p className="hint">查询「{probe.query}」。工具：{probe.tools.join("、")}。</p>
      <ul className="memory-setup-facts">
        {probe.facts.map((fact) => (
          <li key={fact.uuid} className="memory-setup-fact">
            <span className="ui-row-meta">
              <StatusLabel tone={fact.temporalLabel === "已失效" ? "danger" : "success"}>{fact.temporalLabel}</StatusLabel>
              <span className="mono">{fact.groupId}</span>
            </span>
            <p>{fact.fact}</p>
            <p className="mono">{fact.uuid}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
