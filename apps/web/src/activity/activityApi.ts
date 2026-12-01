import type { ActivityEpisodeTrace, ActivityFeed, ActivityItem, CodyncImportRecord } from "@graphiti-ui/domain";
import { api } from "../api";

/** 活动项上可选的 Codync 导入记录。来源匹配仍由接口完成，这里只接收。 */
export interface ActivityItemView extends ActivityItem {
  codync?: CodyncImportRecord | null;
}

export interface ActivityResponse extends Omit<ActivityFeed, "items"> {
  mode: "live" | "sample";
  windowNote: string;
  items: ActivityItemView[];
}

export interface ActivityTraceResponse extends ActivityEpisodeTrace {
  mode: "live" | "sample";
}

export function fetchActivity(body: { groupId: string; sourceId?: string; limit?: number }): Promise<ActivityResponse> {
  return api<ActivityResponse>("/api/activity", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function fetchActivityTrace(body: { groupId: string; episodeUuid: string }): Promise<ActivityTraceResponse> {
  return api<ActivityTraceResponse>("/api/activity/trace", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
