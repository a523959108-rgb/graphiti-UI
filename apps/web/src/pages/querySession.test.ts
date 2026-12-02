import { describe, expect, it } from "vitest";
import { beginQuerySearch, nextQueryBinding, queryResponseCurrent, type QueryBinding } from "./querySession";

const empty: QueryBinding = { key: "", generation: 0 };

describe("查询范围", () => {
  it("第一次读到模式只绑定范围，不作废", () => {
    const next = nextQueryBinding(empty, { mode: "sample", groupId: "main" });
    expect(next).toEqual({ key: "sample:main", generation: 0, voidResults: false });
  });

  it("模式或实际分组变化时作废已加载结果，并让旧响应不能回填", () => {
    const bound = { key: "sample:main", generation: 2 };
    const started = beginQuerySearch(bound.generation, { mode: "sample", groupId: "main" });
    expect(queryResponseCurrent(started.stamp, { generation: started.binding.generation, mode: "sample", groupId: "main" })).toBe(true);

    const live = nextQueryBinding(started.binding, { mode: "live", groupId: "main" });
    expect(live.voidResults).toBe(true);
    expect(queryResponseCurrent(started.stamp, { generation: live.generation, mode: "live", groupId: "main" })).toBe(false);

    const regrouped = nextQueryBinding(started.binding, { mode: "sample", groupId: "studio" });
    expect(regrouped.voidResults).toBe(true);
    expect(regrouped.key).toBe("sample:studio");
    expect(queryResponseCurrent(started.stamp, { generation: regrouped.generation, mode: "sample", groupId: "studio" })).toBe(false);
  });

  it("同一范围里后一次搜索作废前一次尚未返回的响应", () => {
    const first = beginQuerySearch(0, { mode: "sample", groupId: "main" });
    const second = beginQuerySearch(first.binding.generation, { mode: "sample", groupId: "main" });
    expect(queryResponseCurrent(first.stamp, { generation: second.binding.generation, mode: "sample", groupId: "main" })).toBe(false);
    expect(queryResponseCurrent(second.stamp, { generation: second.binding.generation, mode: "sample", groupId: "main" })).toBe(true);
  });

  it("模式还没读到时不接受响应", () => {
    const started = beginQuerySearch(0, { mode: "sample", groupId: "main" });
    expect(queryResponseCurrent(started.stamp, { generation: started.stamp.generation, mode: null, groupId: "main" })).toBe(false);
  });
});
