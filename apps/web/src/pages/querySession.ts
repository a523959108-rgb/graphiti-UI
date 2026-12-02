export type QueryConnectionMode = "sample" | "live";

export interface QueryScope {
  mode: QueryConnectionMode | null;
  /** 查询框里实际生效的分组。空白时由调用方先收成设置里的分组。 */
  groupId: string;
}

export interface QueryBinding {
  key: string;
  generation: number;
}

export interface QueryResponseStamp {
  generation: number;
  mode: QueryConnectionMode;
  groupId: string;
}

export function queryScopeKey(scope: { mode: QueryConnectionMode; groupId: string }): string {
  return `${scope.mode}:${scope.groupId}`;
}

/**
 * 模式或实际分组一变，就作废已经加载的结果。
 * 第一次读到模式只记下范围，不清空，因为这时还没有结果。
 * 查询原文不在这里：它留在页面内存，不写 localStorage、sessionStorage 或地址栏。
 */
export function nextQueryBinding(
  bound: QueryBinding,
  scope: QueryScope,
): QueryBinding & { voidResults: boolean } {
  if (scope.mode == null) return { ...bound, voidResults: false };
  const key = queryScopeKey({ mode: scope.mode, groupId: scope.groupId });
  if (bound.key === key) return { key, generation: bound.generation, voidResults: false };
  if (bound.key === "") return { key, generation: bound.generation, voidResults: false };
  return { key, generation: bound.generation + 1, voidResults: true };
}

/** 每次搜索换一代。旧响应只有代际、模式和实际分组都对得上才可以回填。 */
export function beginQuerySearch(
  currentGeneration: number,
  scope: { mode: QueryConnectionMode; groupId: string },
): { binding: QueryBinding; stamp: QueryResponseStamp } {
  const generation = currentGeneration + 1;
  return {
    binding: { key: queryScopeKey(scope), generation },
    stamp: { generation, mode: scope.mode, groupId: scope.groupId },
  };
}

export function queryResponseCurrent(
  stamp: QueryResponseStamp,
  current: { generation: number; mode: QueryConnectionMode | null; groupId: string },
): boolean {
  return stamp.generation === current.generation && stamp.mode === current.mode && stamp.groupId === current.groupId;
}
