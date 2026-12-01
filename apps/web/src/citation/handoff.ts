import type { TaskCitationSnapshot } from "@graphiti-ui/domain";

/**
 * 任务预览页在派单前交出的事实快照。
 * 字段是保存草稿时选定的分组、事实 UUID、原文、有效期、来源 UUID，以及是否主动选为历史背景。
 * 本模块不负责把快照存进任务草稿，也不改左侧导航。
 */
export interface TaskPreviewCitationHandoff {
  citations: TaskCitationSnapshot[];
}
