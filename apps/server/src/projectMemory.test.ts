import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  EPISODE_RANGE_NOTE,
  McpCallError,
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
  createProjectMemorySample,
  type MemoryFact,
} from "@graphiti-ui/domain";
import { createProjectMemoryService } from "./projectMemory.js";
import { dispatchProjectMemory, encodeMcpMessage, McpFrameParser, startProjectMemoryMcp } from "./projectMemoryMcp.js";

const NOW = new Date("2026-12-01T03:00:00.000Z");

function fact(partial: Pick<MemoryFact, "uuid" | "fact" | "group_id" | "episodes"> & Partial<MemoryFact>): MemoryFact {
  return {
    name: "项目说明",
    source_node_uuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
    target_node_uuid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3",
    created_at: "2020-01-02T00:00:00.000Z",
    valid_at: "2020-01-02T00:00:00.000Z",
    invalid_at: null,
    expired_at: null,
    attributes: { fact_embedding: [0.2, 0.3] },
    ...partial,
  };
}

function sampleService() {
  const calls: string[] = [];
  const service = createProjectMemoryService({
    groupId: PROJECT_MEMORY_BOUND_GROUP,
    mode: "sample",
    sample: createProjectMemorySample(NOW),
    callTool: async (name) => {
      calls.push(name);
      throw new Error("样例模式不应调用 MCP");
    },
    now: () => NOW,
  });
  return { service, calls };
}

describe("按项目查询只读连接器", () => {
  it("同名项目只返回绑定分组，并带上失效事实的有效期和来源 UUID", async () => {
    const { service, calls } = sampleService();
    const result = await service.query(PROJECT_MEMORY_NAME, 10);
    expect(calls).toEqual([]);
    expect(result.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(result.empty).toBe(false);
    expect(result.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_EXPIRED_FACT]);
    expect(result.facts.map((item) => item.fact)).toEqual([PROJECT_MEMORY_BOUND_TEXT, PROJECT_MEMORY_EXPIRED_TEXT]);
    expect(JSON.stringify(result)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    const expired = result.facts[1];
    expect(expired?.temporal).toBe("expired");
    expect(expired?.temporalLabel).toBe("已失效");
    expect(expired?.validAt).toBe("2020-01-01T00:00:00.000Z");
    expect(expired?.invalidAt).toBe("2020-06-01T00:00:00.000Z");
    expect(expired?.sourceUuids).toEqual([PROJECT_MEMORY_BOUND_EPISODE]);
    expect(result.facts[0]?.sourceUuids).toEqual([PROJECT_MEMORY_BOUND_EPISODE, PROJECT_MEMORY_ARCHIVED_EPISODE]);
  });

  it("按 UUID 读取其他分组的事实时不返回正文", async () => {
    const { service } = sampleService();
    const missed = await service.getFact(PROJECT_MEMORY_OTHER_FACT);
    expect(missed).toEqual({ ok: true, groupId: PROJECT_MEMORY_BOUND_GROUP, found: false, uuid: PROJECT_MEMORY_OTHER_FACT, fact: null });
    expect(JSON.stringify(missed)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    const found = await service.getFact(PROJECT_MEMORY_BOUND_FACT);
    expect(found.found).toBe(true);
    expect(found.fact?.groupId).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(found.fact?.fact).toBe(PROJECT_MEMORY_BOUND_TEXT);
  });

  it("读不到来源正文时保留 UUID 和范围说明，并丢掉其他分组的事实", async () => {
    const { service } = sampleService();
    const traced = await service.trace([
      PROJECT_MEMORY_BOUND_EPISODE,
      PROJECT_MEMORY_ARCHIVED_EPISODE,
      PROJECT_MEMORY_OTHER_EPISODE,
    ]);
    expect(traced.episodes.map((episode) => episode.content)).toEqual([PROJECT_MEMORY_BOUND_BODY]);
    expect(traced.missing).toEqual([
      { uuid: PROJECT_MEMORY_ARCHIVED_EPISODE, rangeNote: EPISODE_RANGE_NOTE },
      { uuid: PROJECT_MEMORY_OTHER_EPISODE, rangeNote: EPISODE_RANGE_NOTE },
    ]);
    expect(traced.rangeNote).toContain("30");
    expect(JSON.stringify(traced)).not.toContain(PROJECT_MEMORY_OTHER_BODY);
    expect(JSON.stringify(traced)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    expect(traced.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_EXPIRED_FACT]);
    expect(traced.facts.every((item) => item.groupId === PROJECT_MEMORY_BOUND_GROUP)).toBe(true);
  });

  it("超时是失败，查无此事是成功的空结果", async () => {
    const { service } = sampleService();
    await expect(service.query(SAMPLE_MCP_TIMEOUT_QUERY, 10)).rejects.toThrow(/timeout/i);
    const empty = await service.query(PROJECT_MEMORY_EMPTY_QUERY, 10);
    expect(empty).toEqual({ ok: true, groupId: PROJECT_MEMORY_BOUND_GROUP, empty: true, facts: [] });
  });
});

describe("实时返回仍按绑定分组核实", () => {
  it("上游把其他分组和空分组一起返回时只留下绑定分组", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const bound = fact({
      uuid: PROJECT_MEMORY_BOUND_FACT,
      fact: PROJECT_MEMORY_BOUND_TEXT,
      group_id: PROJECT_MEMORY_BOUND_GROUP,
      episodes: [PROJECT_MEMORY_BOUND_EPISODE],
    });
    const other = fact({
      uuid: PROJECT_MEMORY_OTHER_FACT,
      fact: PROJECT_MEMORY_OTHER_TEXT,
      group_id: PROJECT_MEMORY_OTHER_GROUP,
      episodes: [PROJECT_MEMORY_OTHER_EPISODE],
    });
    const unmarked = fact({
      uuid: "cccccccc-cccc-4ccc-8ccc-ccccccccccc9",
      fact: "没有分组标记的事实，不能当成绑定分组。",
      group_id: "",
      episodes: [],
    });
    const service = createProjectMemoryService({
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "live",
      sample: createProjectMemorySample(NOW),
      now: () => NOW,
      callTool: async (name, args) => {
        calls.push({ name, args });
        if (name === "search_memory_facts") return { facts: [bound, other, unmarked] };
        if (name === "get_entity_edge") return { ...other, uuid: args.uuid };
        if (name === "get_episodes") {
          throw new McpCallError("The operation was aborted due to timeout");
        }
        throw new McpCallError("The operation was aborted due to timeout");
      },
    });

    const queried = await service.query(PROJECT_MEMORY_NAME, 10);
    expect(calls[0]?.args.group_ids).toBe(PROJECT_MEMORY_BOUND_GROUP);
    expect(queried.facts.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT]);
    expect(JSON.stringify(queried)).not.toContain("没有分组标记");
    expect(JSON.stringify(queried)).not.toContain("fact_embedding");

    const lookedUp = await service.getFact(PROJECT_MEMORY_BOUND_FACT);
    expect(calls[1]?.args).toEqual({ uuid: PROJECT_MEMORY_BOUND_FACT, group_id: PROJECT_MEMORY_BOUND_GROUP });
    expect(lookedUp.found).toBe(false);
    expect(lookedUp.fact).toBeNull();
    expect(JSON.stringify(lookedUp)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    await expect(service.trace([PROJECT_MEMORY_BOUND_EPISODE])).rejects.toThrow(/timeout/i);
  });

  it("片段溯源超时不会伪装成可读范围之外", async () => {
    const service = createProjectMemoryService({
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "live",
      sample: createProjectMemorySample(NOW),
      now: () => NOW,
      callTool: async (name) => {
        if (name === "get_episodes") return { episodes: [] };
        throw new McpCallError("The operation was aborted due to timeout");
      },
    });
    await expect(service.trace([PROJECT_MEMORY_ARCHIVED_EPISODE])).rejects.toThrow(/timeout/i);
  });
});

describe("MCP 只读工具", () => {
  it("接受 Codex 的换行格式，在分段输入后以相同格式回复", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    startProjectMemoryMcp(input, output, sampleService().service);
    const response = new Promise<string>((resolve) => output.once("data", (chunk: Buffer) => resolve(chunk.toString())));
    input.write('{"jsonrpc":"2.0","id":1,');
    input.end('"method":"initialize","params":{}}\n');
    const line = await response;
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toMatchObject({ id: 1, result: { serverInfo: { name: "graphiti-project-memory" } } });
  });

  it("列出三个工具，并把分组覆盖、超时和空结果区分开", async () => {
    const { service } = sampleService();
    const session = openSession(service);
    const initialized = await session.next();
    expect(initialized).toMatchObject({
      id: 1,
      result: { serverInfo: { name: "graphiti-project-memory" }, protocolVersion: "2025-03-26" },
    });

    session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    session.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listed = await session.next();
    const tools = (listed as { result: { tools: Array<{ name: string; inputSchema: { properties: object } }> } }).result.tools;
    expect(tools.map((tool) => tool.name)).toEqual(["query_project_memory", "get_project_fact", "trace_project_sources"]);
    expect(JSON.stringify(tools)).not.toContain("group_id");

    const queried = await session.call("query_project_memory", { project: PROJECT_MEMORY_NAME, limit: 10 });
    expect(queried.isError).toBe(false);
    expect(queried.body.facts?.map((item) => item.uuid)).toEqual([PROJECT_MEMORY_BOUND_FACT, PROJECT_MEMORY_EXPIRED_FACT]);

    const foreign = await session.call("get_project_fact", { uuid: PROJECT_MEMORY_OTHER_FACT });
    expect(foreign.isError).toBe(false);
    expect(foreign.body.found).toBe(false);
    expect(JSON.stringify(foreign.body)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    const traced = await session.call("trace_project_sources", {
      uuids: [PROJECT_MEMORY_ARCHIVED_EPISODE],
    });
    expect(traced.isError).toBe(false);
    expect(traced.body.episodes).toEqual([]);
    expect(traced.body.missing).toEqual([{ uuid: PROJECT_MEMORY_ARCHIVED_EPISODE, rangeNote: EPISODE_RANGE_NOTE }]);
    expect(JSON.stringify(traced.body)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);

    const timedOut = await session.call("query_project_memory", { project: SAMPLE_MCP_TIMEOUT_QUERY });
    expect(timedOut.isError).toBe(true);
    expect(timedOut.body.ok).toBe(false);
    expect(timedOut.body.error).toMatch(/timeout/i);
    expect(timedOut.body.facts).toBeUndefined();

    const empty = await session.call("query_project_memory", { project: PROJECT_MEMORY_EMPTY_QUERY });
    expect(empty.isError).toBe(false);
    expect(empty.body).toEqual({ ok: true, groupId: PROJECT_MEMORY_BOUND_GROUP, empty: true, facts: [] });

    const overridden = await session.call("query_project_memory", {
      project: PROJECT_MEMORY_NAME,
      group_id: PROJECT_MEMORY_OTHER_GROUP,
    });
    expect(overridden.isError).toBe(true);
    expect(overridden.body.error).toContain(PROJECT_MEMORY_BOUND_GROUP);
    expect(overridden.body.error).toContain("不能覆盖");
    expect(JSON.stringify(overridden.body)).not.toContain(PROJECT_MEMORY_BOUND_TEXT);
    expect(JSON.stringify(overridden.body)).not.toContain(PROJECT_MEMORY_OTHER_TEXT);
    session.close();
  });

  it("直接派发时也不接受嵌套的分组参数", async () => {
    const calls: string[] = [];
    const service = createProjectMemoryService({
      groupId: PROJECT_MEMORY_BOUND_GROUP,
      mode: "live",
      sample: createProjectMemorySample(NOW),
      now: () => NOW,
      callTool: async (name) => {
        calls.push(name);
        return { facts: [] };
      },
    });
    const response = await dispatchProjectMemory(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "get_project_fact", arguments: { uuid: PROJECT_MEMORY_BOUND_FACT, filter: { groupId: "main" } } },
      },
      service,
    );
    expect(calls).toEqual([]);
    const result = (response as { result: { isError: boolean; structuredContent: { error: string } } }).result;
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toContain("不能覆盖");
  });
});

interface ToolBody {
  ok?: boolean;
  error?: string;
  empty?: boolean;
  found?: boolean;
  groupId?: string;
  facts?: Array<{ uuid: string }>;
  episodes?: unknown[];
  missing?: Array<{ uuid: string; rangeNote: string }>;
}

function openSession(service: ReturnType<typeof sampleService>["service"]) {
  const input = new PassThrough();
  const output = new PassThrough();
  const parser = new McpFrameParser();
  const queue: unknown[] = [];
  let pending: ((message: unknown) => void) | null = null;
  output.on("data", (chunk: Buffer) => {
    for (const message of parser.push(chunk)) {
      if (pending) {
        const resolve = pending;
        pending = null;
        resolve(message);
      } else queue.push(message);
    }
  });
  startProjectMemoryMcp(input, output, service);
  let id = 2;
  const session = {
    send(message: unknown) {
      input.write(encodeMcpMessage(message));
    },
    next(): Promise<Record<string, unknown>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("等待 MCP 响应超时")), 2000);
        const finish = (message: unknown) => {
          clearTimeout(timer);
          resolve(message as Record<string, unknown>);
        };
        const existing = queue.shift();
        if (existing) {
          finish(existing);
          return;
        }
        pending = finish;
      });
    },
    async call(name: string, args: Record<string, unknown>) {
      id += 1;
      session.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      const response = await session.next();
      const result = response.result as {
        isError?: boolean;
        structuredContent: ToolBody;
      };
      return { isError: Boolean(result.isError), body: result.structuredContent };
    },
    close() {
      input.end();
    },
  };
  session.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } },
  });
  return session;
}
