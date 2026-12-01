import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpFrameParser, encodeMcpMessage } from "../apps/server/dist/projectMemoryMcp.js";
import {
  EPISODE_RANGE_NOTE,
  PROJECT_MEMORY_ARCHIVED_EPISODE,
  PROJECT_MEMORY_BOUND_BODY,
  PROJECT_MEMORY_BOUND_EPISODE,
  PROJECT_MEMORY_BOUND_FACT,
  PROJECT_MEMORY_BOUND_GROUP,
  PROJECT_MEMORY_BOUND_TEXT,
  PROJECT_MEMORY_EMPTY_QUERY,
  PROJECT_MEMORY_EXPIRED_FACT,
  PROJECT_MEMORY_EXPIRED_TEXT,
  PROJECT_MEMORY_NAME,
  PROJECT_MEMORY_OTHER_BODY,
  PROJECT_MEMORY_OTHER_EPISODE,
  PROJECT_MEMORY_OTHER_FACT,
  PROJECT_MEMORY_OTHER_GROUP,
  PROJECT_MEMORY_OTHER_TEXT,
  SAMPLE_MCP_TIMEOUT_QUERY,
} from "../packages/domain/dist/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "apps/server/dist/projectMemoryMcp.js");

if (!existsSync(server)) {
  console.error("还没有构建产物。先在仓库根目录运行 npm run build。");
  process.exit(1);
}

const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

await runOnce({ GRAPHITI_MEMORY_MODE: "sample" }, async (child) => {
  const outcome = await exited(child, 4000);
  check(outcome.code !== 0, "缺少 GRAPHITI_MEMORY_GROUP 时应该非零退出");
  check(outcome.stderr.includes("不会回退到默认分组"), `缺少分组时的说明不对：${outcome.stderr}`);
  check(!outcome.stderr.includes("分组 main"), "缺少分组时不应声称正在使用 main");
});

const session = startSession({
  GRAPHITI_MEMORY_GROUP: PROJECT_MEMORY_BOUND_GROUP,
  GRAPHITI_MEMORY_MODE: "sample",
});

try {
  try {
    session.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "accept", version: "0" } },
  });
  const initialized = await session.next();
  check(initialized.result?.serverInfo?.name === "graphiti-project-memory", "initialize 没有返回连接器名称");

  session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const listed = await session.call("tools/list", undefined, 2);
  const names = (listed.result?.tools ?? []).map((tool) => tool.name);
  check(
    names.join(",") === "query_project_memory,get_project_fact,trace_project_sources",
    `工具列表应为三个只读工具，实际是 ${names.join(",")}`,
  );
  check(!JSON.stringify(listed.result?.tools ?? []).includes("group_id"), "工具参数里不应出现 group_id");

  const queried = await session.call("tools/call", {
    name: "query_project_memory",
    arguments: { project: PROJECT_MEMORY_NAME, limit: 10 },
  });
  const facts = queried.result?.structuredContent?.facts ?? [];
  check(queried.result?.isError !== true, "同名项目查询不应失败");
  check(
    facts.map((item) => item.uuid).join(",") === `${PROJECT_MEMORY_BOUND_FACT},${PROJECT_MEMORY_EXPIRED_FACT}`,
    "同名项目应只返回绑定分组的当前事实和失效事实",
  );
  check(facts[1]?.temporal === "expired" && facts[1]?.invalidAt === "2020-06-01T00:00:00.000Z", "失效事实的有效期不对");
  check(facts[0]?.fact === PROJECT_MEMORY_BOUND_TEXT && facts[1]?.fact === PROJECT_MEMORY_EXPIRED_TEXT, "事实正文不对");
  check(!JSON.stringify(facts).includes(PROJECT_MEMORY_OTHER_TEXT), "同名项目泄漏了另一分组的事实");

  const foreign = await session.call("tools/call", {
    name: "get_project_fact",
    arguments: { uuid: PROJECT_MEMORY_OTHER_FACT },
  });
  check(foreign.result?.isError !== true && foreign.result?.structuredContent?.found === false, "跨分组 UUID 应返回 found: false");
  check(!JSON.stringify(foreign.result ?? {}).includes(PROJECT_MEMORY_OTHER_TEXT), "跨分组 UUID 泄漏了正文");

  const traced = await session.call("tools/call", {
    name: "trace_project_sources",
    arguments: { uuids: [PROJECT_MEMORY_BOUND_EPISODE, PROJECT_MEMORY_ARCHIVED_EPISODE, PROJECT_MEMORY_OTHER_EPISODE] },
  });
  const traceBody = traced.result?.structuredContent ?? {};
  check(traceBody.episodes?.map((item) => item.content).join("|") === PROJECT_MEMORY_BOUND_BODY, "可读来源正文不对");
  check(
    JSON.stringify(traceBody.missing) ===
      JSON.stringify([
        { uuid: PROJECT_MEMORY_ARCHIVED_EPISODE, rangeNote: EPISODE_RANGE_NOTE },
        { uuid: PROJECT_MEMORY_OTHER_EPISODE, rangeNote: EPISODE_RANGE_NOTE },
      ]),
    "不可读来源应保留 UUID 和范围说明",
  );
  check(!JSON.stringify(traceBody).includes(PROJECT_MEMORY_OTHER_BODY), "溯源泄漏了另一分组的正文");
  check(!JSON.stringify(traceBody).includes(PROJECT_MEMORY_OTHER_TEXT), "溯源泄漏了另一分组的事实");

  const timedOut = await session.call("tools/call", {
    name: "query_project_memory",
    arguments: { project: SAMPLE_MCP_TIMEOUT_QUERY },
  });
  check(timedOut.result?.isError === true, "超时应是工具失败");
  check(/timeout/i.test(timedOut.result?.structuredContent?.error ?? ""), "超时错误里没有 timeout");
  check(timedOut.result?.structuredContent?.facts === undefined, "超时不应带上 facts 空列表");

  const empty = await session.call("tools/call", {
    name: "query_project_memory",
    arguments: { project: PROJECT_MEMORY_EMPTY_QUERY },
  });
  check(
    empty.result?.isError !== true && empty.result?.structuredContent?.empty === true && empty.result?.structuredContent?.facts?.length === 0,
    "查无此事应是成功的空结果",
  );

  const overridden = await session.call("tools/call", {
    name: "query_project_memory",
    arguments: { project: PROJECT_MEMORY_NAME, group_id: PROJECT_MEMORY_OTHER_GROUP },
  });
  check(overridden.result?.isError === true, "请求里的分组参数应被拒绝");
  check((overridden.result?.structuredContent?.error ?? "").includes("不能覆盖"), "拒绝分组覆盖时的说明不对");
  check(!JSON.stringify(overridden.result ?? {}).includes(PROJECT_MEMORY_OTHER_TEXT), "分组参数泄漏了另一分组");
  } catch (error) {
    failures.push(error instanceof Error ? error.message : "验收中断");
  }
} finally {
  session.stop();
}

if (failures.length > 0) {
  console.error(failures.map((item) => `- ${item}`).join("\n"));
  process.exit(1);
}
console.log("样例验收通过：同名项目、跨分组 UUID、失效事实、不可读来源、超时、空结果、固定分组。");

function startSession(env) {
  const child = spawn(process.execPath, [server], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const parser = new McpFrameParser();
  const queue = [];
  const waiters = [];
  child.stdout.on("data", (chunk) => {
    let messages = [];
    try {
      messages = parser.push(chunk);
    } catch (error) {
      failures.push(`无法解析连接器输出：${error instanceof Error ? error.message : "失败"}`);
      return;
    }
    for (const message of messages) {
      const waiter = waiters.shift();
      if (waiter) waiter(message);
      else queue.push(message);
    }
  });
  let nextId = 2;
  return {
    send(message) {
      child.stdin.write(encodeMcpMessage(message));
    },
    next() {
      const existing = queue.shift();
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`等待响应超时。stderr：${stderr}`)), 4000);
        waiters.push((message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
    },
    async call(method, params, id = ++nextId) {
      this.send({ jsonrpc: "2.0", id, method, params });
      return this.next();
    },
    stop() {
      child.kill();
    },
  };
}

function runOnce(env, task) {
  const child = spawn(process.execPath, [server], {
    cwd: root,
    env: withoutGroup(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return task(child);
}

function withoutGroup(extra) {
  const env = { ...process.env, ...extra };
  delete env.GRAPHITI_MEMORY_GROUP;
  return env;
}

function exited(child, timeoutMs) {
  return new Promise((resolve) => {
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, stderr });
    }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}
