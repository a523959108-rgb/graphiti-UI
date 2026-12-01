import { describe, expect, it } from "vitest";
import { formatBeijing } from "../format";
import {
  EMPTY_LOG_FILTERS,
  applyLogLoad,
  describeExternalLog,
  externalExportText,
  filterOperationLogs,
  logDownloadName,
  operationExportText,
  presentLogText,
  type LogEntry,
  type LogResponse,
} from "./logsView";

const FAKE_TOKEN = "sk-fakesampletoken";
const FAKE_BEARER = "cdy_mcp_fakesampletoken99";
const LOCAL_PATH = "/Users/sample/Library/Logs/mcp.log";

const ENTRIES: LogEntry[] = [
  {
    id: 1,
    at: "2026-12-01T01:00:00.000Z",
    action: "写入",
    ok: false,
    summary: `OPENAI_API_KEY=${FAKE_TOKEN}，路径 ${LOCAL_PATH}`,
  },
  {
    id: 2,
    at: "2026-12-01T02:00:00.000Z",
    action: "查询事实",
    ok: true,
    summary: "「北窗样例」2 条",
  },
  {
    id: 3,
    at: "2026-12-01T03:00:00.000Z",
    action: "启动",
    ok: false,
    summary: "未配置启动命令",
  },
  {
    id: 4,
    at: "2026-12-01T04:00:00.000Z",
    action: "查询节点",
    ok: true,
    summary: `请求 http://127.0.0.1:8765/mcp 得到 1 个。Bearer ${FAKE_BEARER}`,
  },
];

const FILE = {
  path: LOCAL_PATH,
  text: [`Bearer ${FAKE_BEARER} 虚构尾段`, `token=${FAKE_TOKEN}`, `见 ${LOCAL_PATH}`].join("\n"),
  error: null,
};

function filtered(filters: { keyword?: string; action?: string; outcome?: "all" | "ok" | "fail" }) {
  return filterOperationLogs(
    ENTRIES,
    { keyword: filters.keyword ?? "", action: filters.action ?? "", outcome: filters.outcome ?? "all" },
    formatBeijing,
  );
}

describe("日志页筛选与导出", () => {
  it("混合成败和多个动作可以组合筛选", () => {
    expect(filtered({ outcome: "ok" }).map((entry) => entry.action)).toEqual(["查询事实", "查询节点"]);
    expect(filtered({ outcome: "fail" }).map((entry) => entry.action)).toEqual(["写入", "启动"]);
    expect(filtered({ action: "查询事实", outcome: "ok" })).toHaveLength(1);
    expect(filtered({ keyword: "查询", outcome: "ok" }).map((entry) => entry.id)).toEqual([2, 4]);
    expect(filtered({ keyword: "北窗", action: "查询事实", outcome: "ok" }).map((entry) => entry.id)).toEqual([2]);
    expect(filtered({ keyword: "北窗", action: "启动", outcome: "fail" })).toEqual([]);
    expect(filtered(EMPTY_LOG_FILTERS)).toHaveLength(4);
  });

  it("零结果的导出只说明没有命中", () => {
    const rows = filtered({ keyword: "没有这句虚构摘要" });
    expect(rows).toEqual([]);
    const text = operationExportText(rows, formatBeijing);
    expect(text).toContain("范围：当前筛选的操作记录");
    expect(text).toContain("命中：0");
    expect(text).toContain("（没有命中的操作记录）");
    expect(text).not.toContain("查询事实");
    expect(text).not.toContain("未配置启动命令");
  });

  it("复制和下载使用同一段脱敏文本，伪令牌和完整路径都不在里面", () => {
    const rows = filtered({ action: "写入", outcome: "fail" });
    const copied = operationExportText(rows, formatBeijing);
    const downloaded = operationExportText(rows, formatBeijing);
    expect(downloaded).toBe(copied);
    expect(copied).toContain("命中：1");
    expect(copied).toContain("[已隐藏]");
    expect(copied).toContain("…/mcp.log");
    expect(copied).not.toContain(FAKE_TOKEN);
    expect(copied).not.toContain(FAKE_BEARER);
    expect(copied).not.toContain(LOCAL_PATH);
    expect(copied).not.toContain("/Users/sample");
    expect(copied).not.toContain("查询节点");
    expect(copied).not.toContain("虚构尾段");
    expect(logDownloadName("operations")).toBe("操作记录-当前筛选.txt");
    expect(logDownloadName("operations")).not.toContain("/");
  });

  it("成功记录里的伪令牌会被抹掉，回环地址仍保留", () => {
    const text = operationExportText(filtered({ action: "查询节点" }), formatBeijing);
    expect(text).toContain("http://127.0.0.1:8765/mcp");
    expect(text).toContain("Bearer [已隐藏]");
    expect(text).not.toContain(FAKE_BEARER);
    expect(presentLogText(`路径 ${LOCAL_PATH}`)).toBe("路径 …/mcp.log");
  });

  it("同一组筛选在新的一页记录上仍然生效", () => {
    const filters = { keyword: "", action: "写入", outcome: "fail" as const };
    const first = filterOperationLogs(ENTRIES, filters, formatBeijing).map((entry) => entry.id);
    const refreshed: LogEntry[] = [
      ...ENTRIES,
      { id: 5, at: "2026-12-01T05:00:00.000Z", action: "写入", ok: false, summary: "再次失败" },
      { id: 6, at: "2026-12-01T06:00:00.000Z", action: "写入", ok: true, summary: "这次成功" },
    ];
    const second = filterOperationLogs(refreshed, filters, formatBeijing).map((entry) => entry.id);
    expect(filters).toEqual({ keyword: "", action: "写入", outcome: "fail" });
    expect(first).toEqual([1]);
    expect(second).toEqual([1, 5]);
  });

  it("刷新失败保留已加载数据", () => {
    const current: LogResponse = { entries: ENTRIES, file: FILE };
    expect(applyLogLoad(current, { ok: false })).toBe(current);
    const next: LogResponse = { entries: ENTRIES.slice(0, 2), file: { path: "", text: "", error: null } };
    expect(applyLogLoad(current, { ok: true, data: next })).toBe(next);
    expect(applyLogLoad(null, { ok: false })).toBeNull();
  });

  it("外部日志单独导出，范围里没有完整路径和伪令牌", () => {
    const view = describeExternalLog(FILE);
    expect(view.status).toBe("ready");
    expect(view.fileName).toBe("mcp.log");
    expect(view.scopeNote).not.toContain(LOCAL_PATH);
    expect(view.body).not.toContain(FAKE_TOKEN);
    expect(view.body).not.toContain(FAKE_BEARER);
    expect(view.body).not.toContain("/Users/sample");
    expect(view.body).toContain("[已隐藏]");
    expect(view.body).toContain("…/mcp.log");

    const exported = externalExportText(FILE);
    expect(exported).toContain("范围：外部日志尾段");
    expect(exported).toContain("文件名：mcp.log");
    expect(exported).not.toContain("当前筛选的操作记录");
    expect(exported).not.toContain(LOCAL_PATH);
    expect(exported).not.toContain("/Users/sample");
    expect(exported).not.toContain(FAKE_TOKEN);
    expect(exported).not.toContain(FAKE_BEARER);
    expect(logDownloadName("external")).toBe("外部日志尾段.txt");

    const operations = operationExportText(ENTRIES, formatBeijing);
    expect(operations).not.toContain("范围：外部日志尾段");
    expect(operations).not.toContain("虚构尾段");
  });

  it("未配置和读取失败都不带出完整路径", () => {
    const missing = describeExternalLog({ path: "", text: "", error: null });
    expect(missing.status).toBe("missing");
    expect(externalExportText({ path: "", text: "", error: null })).toContain("（没有配置外部日志文件）");

    const failedPath = "C:\\Users\\sample\\AppData\\graphiti\\mcp.log";
    const failed = describeExternalLog({
      path: failedPath,
      text: "",
      error: `ENOENT: open '${failedPath}'`,
    });
    expect(failed.status).toBe("failed");
    expect(failed.fileName).toBe("mcp.log");
    expect(failed.error).not.toContain("C:\\Users\\sample");
    expect(failed.error).toContain("…/mcp.log");
    const exported = externalExportText({ path: failedPath, text: "", error: `ENOENT: open '${failedPath}'` });
    expect(exported).not.toContain("C:\\Users\\sample");
    expect(exported).not.toContain(failedPath);
  });
});
