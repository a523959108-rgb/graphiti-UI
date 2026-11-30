import type { ActivityEpisodeTrace, ActivityFeed } from "@graphiti-ui/domain";
import { api } from "../api";

export interface ActivityResponse extends ActivityFeed {
  mode: "live" | "sample";
  windowNote: string;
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
