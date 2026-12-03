import { AgentAccess } from "./agentAccess.js";
import { LibraryImports } from "./libraryImport.js";
import path from "node:path";
import { existsSync } from "node:fs";
import { SampleMemory, redact, taskPrepDraftToSnapshot } from "@graphiti-ui/domain";
import { createApp } from "./app.js";
import { bindDispatchSample, CodyncCaller } from "./codyncClient.js";
import { CodyncStore } from "./codyncStore.js";
import { HandoffStore } from "./handoffStore.js";
import { DispatchStore, loadSampleThreads, saveSampleThreads } from "./dispatchStore.js";
import { MemoryReviewStore } from "./memoryReviewStore.js";
import { TaskPrepStore } from "./taskPrepStore.js";
import { ReceiptStore } from "./receiptStore.js";
import { RetrievalStore } from "./retrievalStore.js";
import { SourceAliasStore } from "./sourceAliasStore.js";
import { fetchTransport, McpClient } from "./mcpClient.js";
import { probeListener } from "./probe.js";
import { ProcessControl } from "./processControl.js";
import { LogBuffer } from "./logBuffer.js";
import { readLogTail } from "./logFile.js";
import { SettingsStore } from "./settingsStore.js";
import { assertLoopbackUrl } from "@graphiti-ui/domain";

export async function fetchHealth(url: string): Promise<{ ok: boolean; detail: string }> {
  try {
    assertLoopbackUrl(url);
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" });
    const raw = (await response.text()).slice(0, 64 * 1024);
    const detail = redact(raw).slice(0, 300);
    return { ok: response.ok, detail: detail || `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, detail: redact(error instanceof Error ? error.message : "请求失败") };
  }
}

export async function createRuntime(dataFile?: string | null) {
  const file =
    dataFile === undefined
      ? path.join(process.env.GRAPHITI_UI_DATA ?? path.join(process.cwd(), "data"), "settings.json")
      : dataFile;
  const settings = new SettingsStore(file);
  await settings.load();
  const receipts = new ReceiptStore(file ? path.join(path.dirname(file), "receipts.json") : null);
  await receipts.load();
  const retrievalTests = new RetrievalStore(file ? path.join(path.dirname(file), "retrieval-tests.json") : null);
  await retrievalTests.load();
  const sourceAliases = new SourceAliasStore(file ? path.join(path.dirname(file), "source-aliases.json") : null);
  await sourceAliases.load();
  const memoryReviews = new MemoryReviewStore(file ? path.join(path.dirname(file), "memory-reviews.json") : null);
  await memoryReviews.load();
  const dataDir = file ? path.dirname(file) : null;
  const agents = dataDir ? new AgentAccess(path.resolve(dataDir, "agent-access")) : undefined;
  if (agents) await agents.load();
  const codyncImports = new CodyncStore(dataDir ? path.join(dataDir, "codync-imports.json") : null);
  await codyncImports.load();
  const now = () => new Date();
  const handoffs = new HandoffStore(dataDir ? path.join(dataDir, "agent-handoffs.json") : null);
  await handoffs.load();
  const taskPrep = new TaskPrepStore(dataDir ? path.join(dataDir, "task-prep.json") : null, now);
  await taskPrep.load();
  const dispatch = new DispatchStore(dataDir ? path.join(dataDir, "dispatch-runs.json") : null, now);
  await dispatch.load();
  const sampleThreads = dataDir ? path.join(dataDir, "codync-sample-threads.json") : null;
  const sampleBoard = await loadSampleThreads(sampleThreads);
  bindDispatchSample(sampleBoard, () => saveSampleThreads(sampleThreads, sampleBoard));
  const logs = new LogBuffer();
  const mcp = new McpClient(fetchTransport(fetch), () => settings.current.mcpUrl);
  const app = createApp({
    agents,
    libraries: dataDir ? new LibraryImports(dataDir) : undefined,
    settings,
    logs,
    mcp,
    probe: probeListener,
    fetchHealth,
    processes: new ProcessControl(),
    sample: new SampleMemory(),
    receipts,
    retrievalTests,
    sourceAliases,
    memoryReviews,
    codync: codyncCaller(settings),
    codyncImports,
    handoffs,
    taskPrep,
    dispatch,
    codyncFor: () => codyncCaller(settings),
    readTaskDrafts: async () => {
      const drafts = taskPrep.book.listDrafts().map(taskPrepDraftToSnapshot);
      return drafts.length > 0 ? { drafts, gap: null } : { drafts: null, gap: null };
    },
    now,
    readLogFile: readLogTail,
    staticRoot: existingDirectory(process.env.GRAPHITI_UI_STATIC),
  });
  return { app, async bindAgents(host: string, port: number) {
    if (agents) await agents.bind("http://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + port + "/api/agent-mcp");
  } };
}

/** 样例模式走共用样例，不启动子进程。其他模式用 stdio，令牌只留在 CODYNC_MCP_TOKEN。 */
function codyncCaller(settings: SettingsStore): CodyncCaller {
  const sample = new CodyncCaller({ transport: "sample" });
  const stdio = new CodyncCaller();
  const current = () => (settings.current.mode === "sample" ? sample : stdio);
  return {
    get transport() {
      return current().transport;
    },
    probe() {
      return current().probe();
    },
    listDone(cursor?: string) {
      return current().listDone(cursor);
    },
    read(botId: string, taskId: string) {
      return current().read(botId, taskId);
    },
    capabilities() {
      return current().capabilities();
    },
    launch(args: Record<string, unknown>) {
      return current().launch(args);
    },
    wait(botId: string, taskId: string, timeoutSecs?: number) {
      return current().wait(botId, taskId, timeoutSecs);
    },
  };
}

function existingDirectory(value: string | undefined): string | null {
  if (!value) return null;
  return existsSync(value) ? value : null;
}
