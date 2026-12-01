import { buildAddMemoryArgs, buildEpisodeQuery, buildFactQuery, buildNodeQuery } from "./args.js";
import { McpCallError } from "./errors.js";
import type { MemoryEpisode, MemoryFact, MemoryNode } from "./types.js";

const SERVICE = "11111111-1111-4111-8111-111111111111";
const CONSOLE = "22222222-2222-4222-8222-222222222222";
const RELATE = "33333333-3333-4333-8333-333333333333";
const AGENTS = "44444444-4444-4444-8444-444444444444";
const GROUP = "55555555-5555-4555-8555-555555555555";
const RETIRED = "66666666-6666-4666-8666-666666666666";

const EPISODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

export const SAMPLE_RECENT_EPISODE = EPISODE;
export const SAMPLE_OLD_EPISODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa10";
export const SAMPLE_ARCHIVED_EPISODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa99";
export const SAMPLE_LAB_GROUP = "lab";
export const SAMPLE_LAB_NODE = "77777777-7777-4777-8777-777777777771";
export const SAMPLE_LAB_PEER = "77777777-7777-4777-8777-777777777772";
export const SAMPLE_LAB_FACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9";
export const SAMPLE_MULTI_FACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb10";
export const SAMPLE_OLD_FACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb11";
export const SAMPLE_PENDING_FACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb13";

/** 检索测试专用。查询词只命中这一簇，顺序就是稳定排名。 */
export const SAMPLE_RETRIEVAL_QUERY = "检索探针";
export const SAMPLE_MCP_TIMEOUT_QUERY = "（样例）MCP 超时";
export const SAMPLE_RETRIEVAL_EPISODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa30";
export const SAMPLE_RETRIEVAL_RANK = [
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb21",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb22",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb23",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb24",
] as const;

/** 待核对专用。查询词只命中这一簇，不改变原有样例事实的相对顺序。 */
export const SAMPLE_REVIEW_QUERY = "待核对样例";
export const SAMPLE_REVIEW_RELATION = "当前负责人";
export const SAMPLE_REVIEW_DUPLICATE_RELATION = "项目代号";
export const SAMPLE_REVIEW_EPISODE_LEAD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa40";
export const SAMPLE_REVIEW_EPISODE_PEER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa41";
export const SAMPLE_REVIEW_PROJECT = "99999999-9999-4999-8999-999999999901";
export const SAMPLE_REVIEW_LIN = "99999999-9999-4999-8999-999999999911";
export const SAMPLE_REVIEW_ZHOU = "99999999-9999-4999-8999-999999999912";
export const SAMPLE_REVIEW_CHEN = "99999999-9999-4999-8999-999999999913";
export const SAMPLE_REVIEW_QING = "99999999-9999-4999-8999-999999999914";
export const SAMPLE_REVIEW_CODE = "99999999-9999-4999-8999-999999999921";
export const SAMPLE_REVIEW_CONFLICT = [
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb31",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb32",
] as const;
export const SAMPLE_REVIEW_SEPARATE = [
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb33",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb34",
] as const;
export const SAMPLE_REVIEW_DUPLICATE = [
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb35",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb36",
] as const;
/** 北京时间 2026-01-01 00:00。expired_at 更早，不能单独把这条边当成已失效。 */
export const SAMPLE_REVIEW_LEAD_VALID_AT = "2025-12-31T16:00:00.000Z";
export const SAMPLE_REVIEW_LEAD_EXPIRED_AT = "2025-06-01T02:00:00.000Z";
/** 北京时间 2026-06-01 00:00。和上一条重叠；若把上一条的 invalid_at 设成这个时刻，两段就不再重叠。 */
export const SAMPLE_REVIEW_PEER_VALID_AT = "2026-05-31T16:00:00.000Z";

/**
 * 多 Agent 项目记忆验收。查询词只命中这一簇，不改变原有样例事实的相对顺序。
 * 分组 field 和 main 各有一个名叫「同名项目」的项目，事实不是同一条。
 */
export const SAMPLE_ACCEPTANCE_ALIAS_QUERY = "验收同名项目";
export const SAMPLE_ACCEPTANCE_HANDOFF_QUERY = "验收更换负责人";
export const SAMPLE_ACCEPTANCE_OVERLAP_QUERY = "验收有效期重叠";
export const SAMPLE_ACCEPTANCE_FIELD_GROUP = "field";
export const SAMPLE_ACCEPTANCE_ALIAS_MAIN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb41";
export const SAMPLE_ACCEPTANCE_ALIAS_FIELD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb42";
export const SAMPLE_ACCEPTANCE_HANDOFF_FORMER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb43";
export const SAMPLE_ACCEPTANCE_HANDOFF_CURRENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb44";
export const SAMPLE_ACCEPTANCE_OVERLAP_LEFT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb45";
export const SAMPLE_ACCEPTANCE_OVERLAP_RIGHT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb46";
export const SAMPLE_ACCEPTANCE_PROJECT_MAIN = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
export const SAMPLE_ACCEPTANCE_PERSON_JIA = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
export const SAMPLE_ACCEPTANCE_PROJECT_FIELD = "cccccccc-cccc-4ccc-8ccc-cccccccccc03";
export const SAMPLE_ACCEPTANCE_PERSON_YI = "cccccccc-cccc-4ccc-8ccc-cccccccccc04";
export const SAMPLE_ACCEPTANCE_PROJECT_HANDOFF = "cccccccc-cccc-4ccc-8ccc-cccccccccc05";
export const SAMPLE_ACCEPTANCE_PERSON_SHEN = "cccccccc-cccc-4ccc-8ccc-cccccccccc06";
export const SAMPLE_ACCEPTANCE_PERSON_PEI = "cccccccc-cccc-4ccc-8ccc-cccccccccc07";
export const SAMPLE_ACCEPTANCE_PROJECT_OVERLAP = "cccccccc-cccc-4ccc-8ccc-cccccccccc08";
export const SAMPLE_ACCEPTANCE_PERSON_SU = "cccccccc-cccc-4ccc-8ccc-cccccccccc09";
export const SAMPLE_ACCEPTANCE_PERSON_GU = "cccccccc-cccc-4ccc-8ccc-cccccccccc0a";
export const SAMPLE_ACCEPTANCE_EPISODE_ALIAS_MAIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa50";
export const SAMPLE_ACCEPTANCE_EPISODE_ALIAS_FIELD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa51";
export const SAMPLE_ACCEPTANCE_EPISODE_HANDOFF = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa52";
export const SAMPLE_ACCEPTANCE_EPISODE_OVERLAP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa53";
/** 北京时间 2026-03-15 12:00。交接项目此时仍由沈昭负责，裴宁尚未生效。 */
export const SAMPLE_ACCEPTANCE_DURING_HANDOFF = "2026-03-15T04:00:00.000Z";
/** 北京时间 2026-08-01 12:00。沈昭已经失效，裴宁当时有效。 */
export const SAMPLE_ACCEPTANCE_AFTER_HANDOFF = "2026-08-01T04:00:00.000Z";
/** 北京时间 2026-07-01 12:00。两条预算事实的有效期在这一刻重叠。 */
export const SAMPLE_ACCEPTANCE_OVERLAP_AT = "2026-07-01T04:00:00.000Z";
/** 北京时间 2026-01-01 00:00。 */
export const SAMPLE_ACCEPTANCE_YEAR_START = "2025-12-31T16:00:00.000Z";
/** 北京时间 2026-06-01 00:00。沈昭在这一刻失效，裴宁从这一刻生效，两段相接但不重叠。 */
export const SAMPLE_ACCEPTANCE_HANDOFF_AT = "2026-05-31T16:00:00.000Z";
/** 北京时间 2026-09-01 00:00。 */
export const SAMPLE_ACCEPTANCE_OVERLAP_LEFT_END = "2026-08-31T16:00:00.000Z";
/** 北京时间 2026-12-01 00:00。 */
export const SAMPLE_ACCEPTANCE_OVERLAP_RIGHT_END = "2026-11-30T16:00:00.000Z";
/** 沈昭这条带一个更早的 expired_at，它不参与「当时能否作决策」。 */
export const SAMPLE_ACCEPTANCE_SHEN_EXPIRED_AT = "2025-06-01T02:00:00.000Z";

export const SAMPLE_CITATION_QUERY = "派单引用探针";
export const SAMPLE_CITATION_TOP_K = 4;
export const SAMPLE_CITATION_TOP_NAME = "派单占位";
export const SAMPLE_CITATION_CURRENT_NAME = "当前说明";
export const SAMPLE_CITATION_EXPIRED_NAME = "窗口状态";
export const SAMPLE_CITATION_HISTORICAL_NAME = "历史对照";
export const SAMPLE_CITATION_BURIED_NAME = "补充说明";
export const SAMPLE_CITATION_TOP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb61";
export const SAMPLE_CITATION_CURRENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb62";
export const SAMPLE_CITATION_EXPIRED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb63";
export const SAMPLE_CITATION_HISTORICAL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb64";
export const SAMPLE_CITATION_TIMEOUT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb65";
export const SAMPLE_CITATION_BURIED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb66";
export const SAMPLE_CITATION_RANK = [
  SAMPLE_CITATION_TOP,
  SAMPLE_CITATION_CURRENT,
  SAMPLE_CITATION_EXPIRED,
  SAMPLE_CITATION_HISTORICAL,
] as const;
export const SAMPLE_CITATION_EPISODE_OPEN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa60";
export const SAMPLE_CITATION_EPISODE_CLOSED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa61";
export const SAMPLE_CITATION_EPISODE_BACKGROUND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa62";
/** 北京时间 2026-04-01 00:00。 */
export const SAMPLE_CITATION_OPEN_VALID_AT = "2026-03-31T16:00:00.000Z";
/** 北京时间 2026-06-01 00:00。保存草稿之后才写上的失效时间。 */
export const SAMPLE_CITATION_EXPIRED_AT = "2026-05-31T16:00:00.000Z";
/** 北京时间 2025-01-01 00:00。 */
export const SAMPLE_CITATION_BACKGROUND_VALID_AT = "2024-12-31T16:00:00.000Z";
/** 北京时间 2026-01-01 00:00。保存时这条背景已经结束。 */
export const SAMPLE_CITATION_BACKGROUND_INVALID_AT = "2025-12-31T16:00:00.000Z";
export const SAMPLE_CITATION_TOP_TEXT = "派单引用探针甲：这条只用来占住 Top K 的第一位，草稿没有引用它。";
export const SAMPLE_CITATION_CURRENT_TEXT = "派单引用探针乙：样例任务仍通过回环控制台读取共享记忆。";
export const SAMPLE_CITATION_EXPIRED_THEN = "派单引用探针丙：样例窗口当时还开着。";
export const SAMPLE_CITATION_EXPIRED_NOW = "派单引用探针丙：样例窗口已经关闭。";
export const SAMPLE_CITATION_HISTORICAL_TEXT = "派单引用探针丁：这段说明只作历史对照，有效期在保存前已经结束。";
export const SAMPLE_CITATION_BURIED_TEXT = "派单引用探针戊：这条说明会跌出 Top K，仍可按事实 UUID 读到。";
export const SAMPLE_CITATION_TIMEOUT_TEXT = "派单引用探针：保存草稿时记下的说明。按这条 UUID 再读会超时。";
const SAMPLE_CITATION_TASK = "99999999-9999-4999-8999-999999999951";
const SAMPLE_CITATION_WINDOW = "99999999-9999-4999-8999-999999999952";

/** 供截至日期演示。生效、失效都是北京时间整点，expired_at 故意落在生效之前。 */
export const SAMPLE_DATE_WINDOW = {
  uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb12",
  nodeUuid: "88888888-8888-4888-8888-888888888888",
  episodeUuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa20",
  validAt: "2026-02-28T16:00:00.000Z",
  invalidAt: "2026-06-30T16:00:00.000Z",
  expiredAt: "2026-02-01T02:00:00.000Z",
  before: "2026-02-28",
  during: "2026-04-15",
  after: "2026-07-01",
} as const;

/** 任务准备专用。查询词只命中这一簇，接在原有样例事实之后，不改它们的相对顺序。 */
export const TASK_PREP_QUERY = "任务准备样例";
export const TASK_PREP_NORTH_GROUP = "task-north";
export const TASK_PREP_SOUTH_GROUP = "task-south";
export const TASK_PREP_NORTH_CURRENT = [
  "cccccccc-cccc-4ccc-8ccc-cccccccccc21",
  "cccccccc-cccc-4ccc-8ccc-cccccccccc22",
] as const;
/** 同一分组里多出来的当前事实，用来确认没勾选的不会进草稿。 */
export const TASK_PREP_NORTH_UNSELECTED = "cccccccc-cccc-4ccc-8ccc-cccccccccc23";
export const TASK_PREP_NORTH_HISTORY = "cccccccc-cccc-4ccc-8ccc-cccccccccc24";
export const TASK_PREP_SOUTH_CURRENT = "cccccccc-cccc-4ccc-8ccc-cccccccccc31";
export const TASK_PREP_NORTH_EPISODES = [
  "dddddddd-dddd-4ddd-8ddd-dddddddddd01",
  "dddddddd-dddd-4ddd-8ddd-dddddddddd02",
  "dddddddd-dddd-4ddd-8ddd-dddddddddd03",
  "dddddddd-dddd-4ddd-8ddd-dddddddddd04",
] as const;
export const TASK_PREP_SOUTH_EPISODE = "dddddddd-dddd-4ddd-8ddd-dddddddddd11";
/** 北京时间 2026-01-01 00:00。expired_at 更早，不能单独把这条当前事实当成已失效。 */
export const TASK_PREP_CURRENT_VALID_AT = "2025-12-31T16:00:00.000Z";
export const TASK_PREP_CURRENT_EXPIRED_AT = "2025-06-01T02:00:00.000Z";
/** 北京时间 2025-01-01 00:00 至 2025-06-01 00:00。 */
export const TASK_PREP_HISTORY_VALID_AT = "2024-12-31T16:00:00.000Z";
export const TASK_PREP_HISTORY_INVALID_AT = "2025-05-31T16:00:00.000Z";

function node(
  uuid: string,
  name: string,
  labels: string[],
  summary: string,
  groupId = "main",
): MemoryNode {
  return {
    uuid,
    name,
    labels,
    created_at: "2026-11-30T02:00:00.000Z",
    summary,
    group_id: groupId,
    attributes: {},
  };
}

function taskPrepFact(
  uuid: string,
  name: string,
  fact: string,
  groupId: string,
  validAt: string,
  invalidAt: string | null,
  expiredAt: string | null,
  episode: string,
  source: string,
  target: string,
): MemoryFact {
  return {
    uuid,
    name,
    fact,
    source_node_uuid: source,
    target_node_uuid: target,
    group_id: groupId,
    created_at: "2026-11-30T02:12:00.000Z",
    valid_at: validAt,
    invalid_at: invalidAt,
    expired_at: expiredAt,
    episodes: [episode],
    attributes: {},
  };
}

function taskPrepNodes(): MemoryNode[] {
  return [
    node("eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01", "北窗控制台", ["Entity"], "任务准备样例里的一个项目，不是真实记忆。", TASK_PREP_NORTH_GROUP),
    node("eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02", "南窗实验室", ["Entity"], "任务准备样例里的另一个项目，用来确认事实不会串组。", TASK_PREP_SOUTH_GROUP),
  ];
}

function taskPrepFacts(): MemoryFact[] {
  const north = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01";
  const south = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02";
  return [
    taskPrepFact(
      TASK_PREP_NORTH_CURRENT[0],
      "界面决定",
      "任务准备样例：北窗控制台当前决定保持暖色纸面。",
      TASK_PREP_NORTH_GROUP,
      TASK_PREP_CURRENT_VALID_AT,
      null,
      TASK_PREP_CURRENT_EXPIRED_AT,
      TASK_PREP_NORTH_EPISODES[0],
      north,
      north,
    ),
    taskPrepFact(
      TASK_PREP_NORTH_CURRENT[1],
      "读取方式",
      "任务准备样例：北窗控制台当前决定只通过已有的事实查询读取记忆。",
      TASK_PREP_NORTH_GROUP,
      "2026-02-28T16:00:00.000Z",
      null,
      null,
      TASK_PREP_NORTH_EPISODES[1],
      north,
      north,
    ),
    taskPrepFact(
      TASK_PREP_NORTH_UNSELECTED,
      "日志决定",
      "任务准备样例：北窗控制台当前决定把操作日志先脱敏再显示。",
      TASK_PREP_NORTH_GROUP,
      "2026-03-31T16:00:00.000Z",
      null,
      null,
      TASK_PREP_NORTH_EPISODES[2],
      north,
      north,
    ),
    taskPrepFact(
      TASK_PREP_NORTH_HISTORY,
      "工作目录",
      "任务准备样例：北窗控制台曾经把工作目录写成旧路径，这段决策已经结束。",
      TASK_PREP_NORTH_GROUP,
      TASK_PREP_HISTORY_VALID_AT,
      TASK_PREP_HISTORY_INVALID_AT,
      null,
      TASK_PREP_NORTH_EPISODES[3],
      north,
      north,
    ),
    taskPrepFact(
      TASK_PREP_SOUTH_CURRENT,
      "工作目录",
      "任务准备样例：南窗实验室当前决定使用另一套工作目录。",
      TASK_PREP_SOUTH_GROUP,
      "2026-03-31T16:00:00.000Z",
      null,
      null,
      TASK_PREP_SOUTH_EPISODE,
      south,
      south,
    ),
  ];
}

function taskPrepEpisodes(): MemoryEpisode[] {
  const rows: Array<[string, string, string, string]> = [
    [TASK_PREP_NORTH_EPISODES[0], "任务准备样例·暖色纸面", "北窗控制台把界面保持为暖色纸面。这是虚构说明，不会写入 Graphiti。", TASK_PREP_NORTH_GROUP],
    [TASK_PREP_NORTH_EPISODES[1], "任务准备样例·事实查询", "北窗控制台只通过已有的事实查询读取记忆。这是虚构说明。", TASK_PREP_NORTH_GROUP],
    [TASK_PREP_NORTH_EPISODES[2], "任务准备样例·日志脱敏", "北窗控制台把操作日志先脱敏再显示。这是虚构说明。", TASK_PREP_NORTH_GROUP],
    [TASK_PREP_NORTH_EPISODES[3], "任务准备样例·旧路径", "北窗控制台曾经把工作目录写成旧路径，这段已经结束。这是虚构说明。", TASK_PREP_NORTH_GROUP],
    [TASK_PREP_SOUTH_EPISODE, "任务准备样例·南窗目录", "南窗实验室使用另一套工作目录。这是虚构说明，不属于北窗。", TASK_PREP_SOUTH_GROUP],
  ];
  return rows.map(([uuid, name, content, groupId]) => ({
    uuid,
    name,
    content,
    created_at: "2026-11-30T02:12:00.000Z",
    source: "text",
    source_description: name,
    group_id: groupId,
  }));
}

function reviewSampleNodes(): MemoryNode[] {
  return [
    node(SAMPLE_REVIEW_PROJECT, "样例项目", ["Entity"], "待核对样例里的项目，不是真实记忆。"),
    node(SAMPLE_REVIEW_LIN, "林夏", ["Person"], "待核对样例里重叠任期内的一位负责人。"),
    node(SAMPLE_REVIEW_ZHOU, "周衡", ["Person"], "待核对样例里重叠任期内的另一位负责人。"),
    node(SAMPLE_REVIEW_CHEN, "陈宁", ["Person"], "待核对样例里一段已经结束、且不与他人重叠的负责人。"),
    node(SAMPLE_REVIEW_QING, "赵青", ["Person"], "紧接陈宁之后的负责人，两段有效期相接但不重叠。"),
    node(SAMPLE_REVIEW_CODE, "北窗", ["Object"], "样例项目的内部代号，被记了两次。"),
  ];
}

function reviewFact(
  uuid: string,
  name: string,
  fact: string,
  target: string,
  validAt: string,
  invalidAt: string | null,
  expiredAt: string | null,
  episode: string,
): MemoryFact {
  return {
    uuid,
    name,
    fact,
    source_node_uuid: SAMPLE_REVIEW_PROJECT,
    target_node_uuid: target,
    group_id: "main",
    created_at: validAt,
    valid_at: validAt,
    invalid_at: invalidAt,
    expired_at: expiredAt,
    episodes: [episode],
    attributes: {},
  };
}

function acceptanceSampleNodes(): MemoryNode[] {
  return [
    node(SAMPLE_ACCEPTANCE_PROJECT_MAIN, "同名项目", ["Entity"], "分组 main 里的同名项目，不是真实记忆。"),
    node(SAMPLE_ACCEPTANCE_PERSON_JIA, "甲", ["Person"], "分组 main 里同名项目的负责人。"),
    node(SAMPLE_ACCEPTANCE_PROJECT_FIELD, "同名项目", ["Entity"], "分组 field 里的同名项目，和 main 不是同一个项目。", SAMPLE_ACCEPTANCE_FIELD_GROUP),
    node(SAMPLE_ACCEPTANCE_PERSON_YI, "乙", ["Person"], "分组 field 里同名项目的负责人。", SAMPLE_ACCEPTANCE_FIELD_GROUP),
    node(SAMPLE_ACCEPTANCE_PROJECT_HANDOFF, "交接项目", ["Entity"], "验收套件里换过负责人的项目。"),
    node(SAMPLE_ACCEPTANCE_PERSON_SHEN, "沈昭", ["Person"], "交接项目在 2026-06-01 之前的负责人。"),
    node(SAMPLE_ACCEPTANCE_PERSON_PEI, "裴宁", ["Person"], "交接项目从 2026-06-01 起的负责人。"),
    node(SAMPLE_ACCEPTANCE_PROJECT_OVERLAP, "重叠项目", ["Entity"], "验收套件里两条事实有效期重叠的项目。"),
    node(SAMPLE_ACCEPTANCE_PERSON_SU, "苏晚", ["Person"], "重叠项目上半段的预算负责人。"),
    node(SAMPLE_ACCEPTANCE_PERSON_GU, "顾川", ["Person"], "重叠项目下半段的预算负责人，和苏晚有一段重叠。"),
  ];
}

function acceptanceFact(
  uuid: string,
  name: string,
  fact: string,
  source: string,
  target: string,
  groupId: string,
  validAt: string,
  invalidAt: string | null,
  expiredAt: string | null,
  episode: string,
): MemoryFact {
  return {
    uuid,
    name,
    fact,
    source_node_uuid: source,
    target_node_uuid: target,
    group_id: groupId,
    created_at: validAt,
    valid_at: validAt,
    invalid_at: invalidAt,
    expired_at: expiredAt,
    episodes: [episode],
    attributes: {},
  };
}

function acceptanceSampleFacts(): MemoryFact[] {
  return [
    acceptanceFact(
      SAMPLE_ACCEPTANCE_ALIAS_MAIN,
      "验收负责人",
      "验收同名项目：分组 main 里的项目「同名项目」由甲负责。",
      SAMPLE_ACCEPTANCE_PROJECT_MAIN,
      SAMPLE_ACCEPTANCE_PERSON_JIA,
      "main",
      SAMPLE_ACCEPTANCE_YEAR_START,
      null,
      null,
      SAMPLE_ACCEPTANCE_EPISODE_ALIAS_MAIN,
    ),
    acceptanceFact(
      SAMPLE_ACCEPTANCE_ALIAS_FIELD,
      "验收负责人",
      "验收同名项目：分组 field 里的项目「同名项目」由乙负责。",
      SAMPLE_ACCEPTANCE_PROJECT_FIELD,
      SAMPLE_ACCEPTANCE_PERSON_YI,
      SAMPLE_ACCEPTANCE_FIELD_GROUP,
      SAMPLE_ACCEPTANCE_YEAR_START,
      null,
      null,
      SAMPLE_ACCEPTANCE_EPISODE_ALIAS_FIELD,
    ),
    acceptanceFact(
      SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
      "验收负责人",
      "验收更换负责人：交接项目在北京时间 2026-06-01 之前由沈昭负责。",
      SAMPLE_ACCEPTANCE_PROJECT_HANDOFF,
      SAMPLE_ACCEPTANCE_PERSON_SHEN,
      "main",
      SAMPLE_ACCEPTANCE_YEAR_START,
      SAMPLE_ACCEPTANCE_HANDOFF_AT,
      SAMPLE_ACCEPTANCE_SHEN_EXPIRED_AT,
      SAMPLE_ACCEPTANCE_EPISODE_HANDOFF,
    ),
    acceptanceFact(
      SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
      "验收负责人",
      "验收更换负责人：交接项目从北京时间 2026-06-01 起由裴宁负责。",
      SAMPLE_ACCEPTANCE_PROJECT_HANDOFF,
      SAMPLE_ACCEPTANCE_PERSON_PEI,
      "main",
      SAMPLE_ACCEPTANCE_HANDOFF_AT,
      null,
      null,
      SAMPLE_ACCEPTANCE_EPISODE_HANDOFF,
    ),
    acceptanceFact(
      SAMPLE_ACCEPTANCE_OVERLAP_LEFT,
      "预算负责人",
      "验收有效期重叠：重叠项目的预算负责人是苏晚，到北京时间 2026-09-01 止。",
      SAMPLE_ACCEPTANCE_PROJECT_OVERLAP,
      SAMPLE_ACCEPTANCE_PERSON_SU,
      "main",
      SAMPLE_ACCEPTANCE_YEAR_START,
      SAMPLE_ACCEPTANCE_OVERLAP_LEFT_END,
      null,
      SAMPLE_ACCEPTANCE_EPISODE_OVERLAP,
    ),
    acceptanceFact(
      SAMPLE_ACCEPTANCE_OVERLAP_RIGHT,
      "预算负责人",
      "验收有效期重叠：重叠项目的预算负责人是顾川，从北京时间 2026-06-01 起，和苏晚有一段重叠。",
      SAMPLE_ACCEPTANCE_PROJECT_OVERLAP,
      SAMPLE_ACCEPTANCE_PERSON_GU,
      "main",
      SAMPLE_ACCEPTANCE_HANDOFF_AT,
      SAMPLE_ACCEPTANCE_OVERLAP_RIGHT_END,
      null,
      SAMPLE_ACCEPTANCE_EPISODE_OVERLAP,
    ),
  ];
}

function citationFact(
  uuid: string,
  name: string,
  fact: string,
  validAt: string,
  invalidAt: string | null,
  episode: string,
  expiredAt: string | null = null,
): MemoryFact {
  return {
    uuid,
    name,
    fact,
    source_node_uuid: SAMPLE_CITATION_TASK,
    target_node_uuid: SAMPLE_CITATION_WINDOW,
    group_id: "main",
    created_at: validAt,
    valid_at: validAt,
    invalid_at: invalidAt,
    expired_at: expiredAt,
    episodes: [episode],
    attributes: {},
  };
}

function citationSampleFacts(): MemoryFact[] {
  return [
    citationFact(
      SAMPLE_CITATION_TOP,
      SAMPLE_CITATION_TOP_NAME,
      SAMPLE_CITATION_TOP_TEXT,
      SAMPLE_CITATION_OPEN_VALID_AT,
      null,
      SAMPLE_CITATION_EPISODE_OPEN,
    ),
    citationFact(
      SAMPLE_CITATION_CURRENT,
      SAMPLE_CITATION_CURRENT_NAME,
      SAMPLE_CITATION_CURRENT_TEXT,
      SAMPLE_CITATION_OPEN_VALID_AT,
      null,
      SAMPLE_CITATION_EPISODE_OPEN,
    ),
    citationFact(
      SAMPLE_CITATION_EXPIRED,
      SAMPLE_CITATION_EXPIRED_NAME,
      SAMPLE_CITATION_EXPIRED_NOW,
      SAMPLE_CITATION_OPEN_VALID_AT,
      SAMPLE_CITATION_EXPIRED_AT,
      SAMPLE_CITATION_EPISODE_CLOSED,
    ),
    citationFact(
      SAMPLE_CITATION_HISTORICAL,
      SAMPLE_CITATION_HISTORICAL_NAME,
      SAMPLE_CITATION_HISTORICAL_TEXT,
      SAMPLE_CITATION_BACKGROUND_VALID_AT,
      SAMPLE_CITATION_BACKGROUND_INVALID_AT,
      SAMPLE_CITATION_EPISODE_BACKGROUND,
    ),
    citationFact(
      SAMPLE_CITATION_BURIED,
      SAMPLE_CITATION_BURIED_NAME,
      SAMPLE_CITATION_BURIED_TEXT,
      SAMPLE_CITATION_OPEN_VALID_AT,
      null,
      SAMPLE_CITATION_EPISODE_OPEN,
      SAMPLE_CITATION_OPEN_VALID_AT,
    ),
  ];
}

function reviewSampleFacts(): MemoryFact[] {
  const duplicateText = "待核对样例：样例项目的内部代号是北窗。";
  return [
    reviewFact(
      SAMPLE_REVIEW_CONFLICT[0],
      SAMPLE_REVIEW_RELATION,
      "待核对样例：样例项目的当前负责人是林夏。",
      SAMPLE_REVIEW_LIN,
      SAMPLE_REVIEW_LEAD_VALID_AT,
      null,
      SAMPLE_REVIEW_LEAD_EXPIRED_AT,
      SAMPLE_REVIEW_EPISODE_LEAD,
    ),
    reviewFact(
      SAMPLE_REVIEW_CONFLICT[1],
      SAMPLE_REVIEW_RELATION,
      "待核对样例：样例项目的当前负责人是周衡。",
      SAMPLE_REVIEW_ZHOU,
      SAMPLE_REVIEW_PEER_VALID_AT,
      null,
      null,
      SAMPLE_REVIEW_EPISODE_PEER,
    ),
    reviewFact(
      SAMPLE_REVIEW_SEPARATE[0],
      SAMPLE_REVIEW_RELATION,
      "待核对样例：陈宁只在 2025 年上半年担任样例项目负责人，6 月 1 日北京时间起这段结束。",
      SAMPLE_REVIEW_CHEN,
      "2024-12-31T16:00:00.000Z",
      "2025-05-31T16:00:00.000Z",
      null,
      SAMPLE_REVIEW_EPISODE_LEAD,
    ),
    reviewFact(
      SAMPLE_REVIEW_SEPARATE[1],
      SAMPLE_REVIEW_RELATION,
      "待核对样例：赵青从 2025 年 6 月 1 日北京时间起接手，12 月 1 日结束，和林夏、周衡的任期不重叠。",
      SAMPLE_REVIEW_QING,
      "2025-05-31T16:00:00.000Z",
      "2025-11-30T16:00:00.000Z",
      null,
      SAMPLE_REVIEW_EPISODE_PEER,
    ),
    reviewFact(
      SAMPLE_REVIEW_DUPLICATE[0],
      SAMPLE_REVIEW_DUPLICATE_RELATION,
      duplicateText,
      SAMPLE_REVIEW_CODE,
      "2026-01-31T16:00:00.000Z",
      null,
      null,
      SAMPLE_REVIEW_EPISODE_LEAD,
    ),
    reviewFact(
      SAMPLE_REVIEW_DUPLICATE[1],
      SAMPLE_REVIEW_DUPLICATE_RELATION,
      duplicateText,
      SAMPLE_REVIEW_CODE,
      "2026-01-31T16:00:00.000Z",
      null,
      null,
      SAMPLE_REVIEW_EPISODE_PEER,
    ),
  ];
}

export function createSampleSeed(now = new Date()): {
  nodes: MemoryNode[];
  facts: MemoryFact[];
  episodes: MemoryEpisode[];
} {
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const nodes = [
    node(SERVICE, "共享记忆服务", ["Entity"], "已经在本机运行的 Graphiti MCP。"),
    node(CONSOLE, "本机控制台", ["Object"], "只通过 MCP 访问共享记忆的桌面界面。"),
    node(RELATE, "Relate 数据库", ["Object"], "图谱文件。只应由现有的 MCP 进程写入。"),
    node(AGENTS, "本机 Agent", ["Entity"], "和本控制台共用同一分组的本地代理。"),
    node(GROUP, "分组 main", ["Topic"], "默认分组。"),
    node(RETIRED, "清空全图", ["Requirement"], "被明确排除的操作。"),
    node(SAMPLE_LAB_NODE, "实验室节点", ["Entity"], "非默认分组里的节点。", SAMPLE_LAB_GROUP),
    node(SAMPLE_LAB_PEER, "实验室对端", ["Object"], "和实验室节点组成一条失效边。", SAMPLE_LAB_GROUP),
    node(SAMPLE_DATE_WINDOW.nodeUuid, "样例日期窗", ["Event"], "一条有明确生效日和失效日的事实，用来演示截至日期。"),
    ...reviewSampleNodes(),
    ...acceptanceSampleNodes(),
    node(SAMPLE_CITATION_TASK, "样例派单", ["Entity"], "派单前引用检查里的虚构任务，不是真实记忆。"),
    node(SAMPLE_CITATION_WINDOW, "样例窗口", ["Event"], "派单引用探针里被引用的一段说明。"),
    ...taskPrepNodes(),
  ];
  const facts: MemoryFact[] = [
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
      name: "USES",
      fact: "本机控制台通过回环 MCP 使用共享记忆服务。",
      source_node_uuid: CONSOLE,
      target_node_uuid: SERVICE,
      group_id: "main",
      created_at: "2026-11-30T02:00:00.000Z",
      valid_at: "2026-11-30T02:00:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
      name: "STORES",
      fact: "共享记忆服务把图谱存在 Relate 数据库里。",
      source_node_uuid: SERVICE,
      target_node_uuid: RELATE,
      group_id: "main",
      created_at: "2026-11-30T02:05:00.000Z",
      valid_at: "2026-11-30T02:05:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
      name: "SHARES",
      fact: "本机 Agent 与控制台共用分组 main。",
      source_node_uuid: AGENTS,
      target_node_uuid: GROUP,
      group_id: "main",
      created_at: "2026-11-30T02:06:00.000Z",
      valid_at: "2026-11-30T02:06:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4",
      name: "USED_EMBEDDING",
      fact: "共享记忆服务曾经把向量存在占位模型里。",
      source_node_uuid: SERVICE,
      target_node_uuid: RELATE,
      group_id: "main",
      created_at: "2026-11-29T02:00:00.000Z",
      valid_at: "2026-11-29T02:00:00.000Z",
      invalid_at: "2026-11-30T02:05:00.000Z",
      expired_at: "2026-11-30T02:05:00.000Z",
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5",
      name: "OFFERED_CLEAR",
      fact: "本机控制台曾经提供清空整张图的按钮。",
      source_node_uuid: CONSOLE,
      target_node_uuid: RETIRED,
      group_id: "main",
      created_at: "2026-11-28T02:00:00.000Z",
      valid_at: "2026-11-28T02:00:00.000Z",
      invalid_at: yesterday,
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6",
      name: "TRIAL",
      fact: "这份试用说明到明年仍然成立。",
      source_node_uuid: CONSOLE,
      target_node_uuid: GROUP,
      group_id: "main",
      created_at: "2026-11-30T03:00:00.000Z",
      valid_at: "2026-11-30T03:00:00.000Z",
      invalid_at: nextYear,
      expired_at: "2026-11-30T03:00:00.000Z",
      episodes: [EPISODE],
      attributes: { fact_embedding: [0.2, 0.3], note: "样例不应带出嵌入" },
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7",
      name: "HOLDS",
      fact: "本机控制台曾经把说明记在分组 main 上。",
      source_node_uuid: CONSOLE,
      target_node_uuid: GROUP,
      group_id: "main",
      created_at: "2026-11-29T03:00:00.000Z",
      valid_at: "2026-11-29T03:00:00.000Z",
      invalid_at: "2026-11-30T03:00:00.000Z",
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb8",
      name: "HOLDS",
      fact: "本机控制台现在把说明记在分组 main 上。",
      source_node_uuid: CONSOLE,
      target_node_uuid: GROUP,
      group_id: "main",
      created_at: "2026-11-30T03:00:00.000Z",
      valid_at: "2026-11-30T03:00:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: SAMPLE_LAB_FACT,
      name: "RETIRED_IN_LAB",
      fact: "实验室分组里一条已经失效的关系。",
      source_node_uuid: SAMPLE_LAB_NODE,
      target_node_uuid: SAMPLE_LAB_PEER,
      group_id: SAMPLE_LAB_GROUP,
      created_at: "2026-11-20T02:00:00.000Z",
      valid_at: "2026-11-20T02:00:00.000Z",
      invalid_at: yesterday,
      expired_at: null,
      episodes: [],
      attributes: {},
    },
    {
      uuid: SAMPLE_OLD_FACT,
      name: "RECALLS",
      fact: "早于最近八条的片段仍关联着这条边。",
      source_node_uuid: CONSOLE,
      target_node_uuid: AGENTS,
      group_id: "main",
      created_at: "2026-11-21T02:00:00.000Z",
      valid_at: "2026-11-21T02:00:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [SAMPLE_OLD_EPISODE],
      attributes: {},
    },
    {
      uuid: SAMPLE_DATE_WINDOW.uuid,
      name: "DATE_WINDOW",
      fact: "样例日期窗：北京时间 2026-03-01 00:00 起生效，2026-07-01 00:00 起不再有效。",
      source_node_uuid: CONSOLE,
      target_node_uuid: SAMPLE_DATE_WINDOW.nodeUuid,
      group_id: "main",
      created_at: "2026-02-01T02:00:00.000Z",
      valid_at: SAMPLE_DATE_WINDOW.validAt,
      invalid_at: SAMPLE_DATE_WINDOW.invalidAt,
      expired_at: SAMPLE_DATE_WINDOW.expiredAt,
      episodes: [SAMPLE_DATE_WINDOW.episodeUuid],
      attributes: {},
    },
    {
      uuid: SAMPLE_PENDING_FACT,
      name: "PLANNED",
      fact: "本机控制台计划明年才启用这条尚未生效的说明。",
      source_node_uuid: CONSOLE,
      target_node_uuid: GROUP,
      group_id: "main",
      created_at: "2026-11-30T02:12:00.000Z",
      valid_at: nextYear,
      invalid_at: null,
      expired_at: null,
      episodes: [EPISODE],
      attributes: {},
    },
    {
      uuid: SAMPLE_MULTI_FACT,
      name: "CITES",
      fact: "这条事实有多个来源，其中一条不在可读窗口里。",
      source_node_uuid: CONSOLE,
      target_node_uuid: SERVICE,
      group_id: "main",
      created_at: "2026-11-30T02:10:00.000Z",
      valid_at: "2026-11-30T02:10:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [EPISODE, SAMPLE_OLD_EPISODE, SAMPLE_ARCHIVED_EPISODE],
      attributes: {},
    },
    ...SAMPLE_RETRIEVAL_RANK.map((uuid, index) => ({
      uuid,
      name: `PROBE_${index + 1}`,
      fact: `检索探针${["甲", "乙", "丙", "丁"][index]}，稳定排在第 ${index + 1} 位。`,
      source_node_uuid: CONSOLE,
      target_node_uuid: SERVICE,
      group_id: "main",
      created_at: `2026-11-01T02:0${index}:00.000Z`,
      valid_at: "2026-11-01T02:00:00.000Z",
      invalid_at: null,
      expired_at: null,
      episodes: [SAMPLE_RETRIEVAL_EPISODE],
      attributes: {},
    })),
    ...reviewSampleFacts(),
    ...acceptanceSampleFacts(),
    ...citationSampleFacts(),
    ...taskPrepFacts(),
  ];
  const olderEpisodes: MemoryEpisode[] = Array.from({ length: 9 }, (_, index) => {
    const day = 29 - index;
    const uuid = index === 8 ? SAMPLE_OLD_EPISODE : `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 2).padStart(12, "a")}`;
    return {
      uuid,
      name: index === 8 ? "更早的片段" : `较早片段 ${index + 1}`,
      content: index === 8 ? "这是早于最近八条的片段正文。" : `较早的样例片段 ${index + 1}`,
      created_at: `2026-11-${String(day).padStart(2, "0")}T02:00:00.000Z`,
      source: "text",
      source_description: index === 8 ? "超出最近八条" : "样例",
      group_id: "main",
    };
  });
  const episodes: MemoryEpisode[] = [
    {
      uuid: EPISODE,
      name: "控制台自检",
      content: "本机控制台通过回环 MCP 使用共享记忆服务，图谱存在 Relate 数据库里。",
      created_at: "2026-11-30T02:08:00.000Z",
      source: "text",
      source_description: "graphiti-console",
      group_id: "main",
    },
    {
      uuid: SAMPLE_DATE_WINDOW.episodeUuid,
      name: "样例日期窗",
      content: "样例日期窗从北京时间 2026-03-01 00:00 起生效，到 2026-07-01 00:00 失效。expired_at 不表示这条事实失效。",
      created_at: "2026-03-01T00:00:00.000Z",
      source: "text",
      source_description: "样例日期窗",
      group_id: "main",
    },
    {
      uuid: SAMPLE_RETRIEVAL_EPISODE,
      name: "检索探针说明",
      content: "检索探针甲到丁按写入顺序稳定排列，用来核对 Top K。这不是真实记忆。",
      created_at: "2026-10-01T02:00:00.000Z",
      source: "text",
      source_description: "graphiti-console",
      group_id: "main",
    },
    {
      uuid: SAMPLE_REVIEW_EPISODE_LEAD,
      name: "待核对样例·来源甲",
      content: "待核对样例。样例项目的当前负责人记成林夏，内部代号记成北窗。这是虚构说明，不会写入 Graphiti。",
      created_at: "2026-11-30T02:09:00.000Z",
      source: "text",
      source_description: "待核对样例·来源甲",
      group_id: "main",
    },
    {
      uuid: SAMPLE_REVIEW_EPISODE_PEER,
      name: "待核对样例·来源乙",
      content: "待核对样例。另一条来源把样例项目的当前负责人记成周衡，并把内部代号又写了一遍。这是虚构说明。",
      created_at: "2026-11-30T02:07:00.000Z",
      source: "text",
      source_description: "待核对样例·来源乙",
      group_id: "main",
    },
    {
      uuid: SAMPLE_ACCEPTANCE_EPISODE_ALIAS_MAIN,
      name: "验收同名项目·main",
      content: "验收套件。分组 main 的项目也叫「同名项目」，负责人是甲。这是虚构说明，不会写入 Graphiti。",
      created_at: "2026-11-30T02:06:00.000Z",
      source: "text",
      source_description: "验收同名项目·main",
      group_id: "main",
    },
    {
      uuid: SAMPLE_ACCEPTANCE_EPISODE_ALIAS_FIELD,
      name: "验收同名项目·field",
      content: "验收套件。分组 field 的项目也叫「同名项目」，负责人是乙。它和 main 里的同名项目不是同一条事实。",
      created_at: "2026-11-30T02:05:00.000Z",
      source: "text",
      source_description: "验收同名项目·field",
      group_id: SAMPLE_ACCEPTANCE_FIELD_GROUP,
    },
    {
      uuid: SAMPLE_ACCEPTANCE_EPISODE_HANDOFF,
      name: "验收更换负责人",
      content: "验收套件。交接项目在北京时间 2026-06-01 之前由沈昭负责，从这一刻起换成裴宁。两段相接，expired_at 不表示沈昭提前失效。",
      created_at: "2026-11-30T02:04:00.000Z",
      source: "text",
      source_description: "验收更换负责人",
      group_id: "main",
    },
    {
      uuid: SAMPLE_ACCEPTANCE_EPISODE_OVERLAP,
      name: "验收有效期重叠",
      content: "验收套件。重叠项目的预算负责人苏晚和顾川在北京时间 2026 年 6 月到 9 月同时有效。这是虚构说明。",
      created_at: "2026-11-30T02:03:00.000Z",
      source: "text",
      source_description: "验收有效期重叠",
      group_id: "main",
    },
    {
      uuid: SAMPLE_CITATION_EPISODE_OPEN,
      name: "派单引用·当时还开着",
      content: "派单引用探针。保存草稿时窗口还开着，任务记下了这条来源。这是虚构说明，不会写入 Graphiti。",
      created_at: "2026-04-01T00:00:00.000Z",
      source: "text",
      source_description: "派单引用·当时还开着",
      group_id: "main",
    },
    {
      uuid: SAMPLE_CITATION_EPISODE_CLOSED,
      name: "派单引用·窗口已关闭",
      content: "派单引用探针。窗口已经关闭，这是现在能读到的来源。这是虚构说明，不会写入 Graphiti。",
      created_at: "2026-06-01T00:00:00.000Z",
      source: "text",
      source_description: "派单引用·窗口已关闭",
      group_id: "main",
    },
    {
      uuid: SAMPLE_CITATION_EPISODE_BACKGROUND,
      name: "派单引用·历史背景",
      content: "派单引用探针。保存草稿时主动把这段留作历史背景。这是虚构说明，不会写入 Graphiti。",
      created_at: "2025-01-01T00:00:00.000Z",
      source: "text",
      source_description: "派单引用·历史背景",
      group_id: "main",
    },
    ...olderEpisodes,
    ...taskPrepEpisodes(),
  ];
  return { nodes, facts, episodes };
}

function episodeTime(episode: MemoryEpisode): number {
  const time = Date.parse(episode.created_at ?? "");
  return Number.isNaN(time) ? 0 : time;
}

function normalizeStoredGroup(groupId: string): string {
  return groupId.trim();
}

function hit(query: string, parts: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  return parts.some((part) => (part ?? "").toLowerCase().includes(needle));
}

export class SampleMemory {
  nodes: MemoryNode[];
  facts: MemoryFact[];
  episodes: MemoryEpisode[];

  constructor(now?: Date) {
    const seed = createSampleSeed(now);
    this.nodes = seed.nodes;
    this.facts = seed.facts;
    this.episodes = seed.episodes;
  }

  searchFacts(query: string, groupId: string, limit: number): MemoryFact[] {
    const args = buildFactQuery({ query, groupId, limit });
    if (args.query === SAMPLE_MCP_TIMEOUT_QUERY) {
      throw new McpCallError("The operation was aborted due to timeout");
    }
    return this.facts
      .filter((fact) => fact.group_id === args.group_ids && hit(query, [fact.fact, fact.name]))
      .slice(0, Number(args.max_facts));
  }

  searchNodes(query: string, groupId: string, limit: number): MemoryNode[] {
    const args = buildNodeQuery({ query, groupId, limit });
    return this.nodes
      .filter((node) => node.group_id === args.group_ids && hit(query, [node.name, node.summary, ...node.labels]))
      .slice(0, Number(args.max_nodes));
  }

  episodesFor(groupId: string, limit: number): MemoryEpisode[] {
    const args = buildEpisodeQuery({ groupId, limit });
    return this.episodes
      .filter((episode) => episode.group_id === args.group_ids)
      .slice()
      .sort((left, right) => episodeTime(right) - episodeTime(left))
      .slice(0, Number(args.max_episodes));
  }

  factByUuid(uuid: string, groupId: string): MemoryFact | null {
    const group = normalizeStoredGroup(groupId);
    return this.facts.find((fact) => fact.uuid === uuid && fact.group_id === group) ?? null;
  }

  /**
   * 派单前引用检查按 UUID 读事实。
   * 超时那条 UUID 不在事实列表里，这里抛出超时，避免被当成「没有这条事实」。
   */
  readCitationFact(uuid: string, groupId: string): MemoryFact | null {
    if (uuid === SAMPLE_CITATION_TIMEOUT) {
      throw new McpCallError("The operation was aborted due to timeout");
    }
    return this.factByUuid(uuid, groupId);
  }


  nodeByUuid(uuid: string, groupId: string): MemoryNode | null {
    const group = normalizeStoredGroup(groupId);
    return this.nodes.find((node) => node.uuid === uuid && node.group_id === group) ?? null;
  }

  episodeByUuid(uuid: string, groupId: string): MemoryEpisode | null {
    return this.episodesFor(groupId, 30).find((episode) => episode.uuid === uuid) ?? null;
  }

  provenance(episodeUuids: string[]): { nodes: MemoryNode[]; edges: MemoryFact[] } {
    const ids = new Set(episodeUuids);
    const edges = this.facts.filter((fact) => fact.episodes.some((id) => ids.has(id)));
    const nodeIds = new Set<string>();
    for (const edge of edges) {
      nodeIds.add(edge.source_node_uuid);
      nodeIds.add(edge.target_node_uuid);
    }
    return {
      nodes: this.nodes.filter((node) => nodeIds.has(node.uuid)),
      edges,
    };
  }

  add(input: {
    name: string;
    body: string;
    groupId: string;
    source: string;
    sourceDescription: string;
    referenceTime?: string;
    now?: Date;
  }): { message: string; episode: MemoryEpisode } {
    const args = buildAddMemoryArgs(input);
    const now = input.now ?? new Date();
    const episode: MemoryEpisode = {
      uuid: crypto.randomUUID(),
      name: String(args.name),
      content: String(args.episode_body),
      created_at: now.toISOString(),
      source: String(args.source),
      source_description: String(args.source_description),
      group_id: String(args.group_id),
    };
    const created: MemoryNode = {
      uuid: crypto.randomUUID(),
      name: episode.name,
      labels: ["Entity"],
      created_at: episode.created_at,
      summary: episode.content.slice(0, 180),
      group_id: episode.group_id,
      attributes: {},
    };
    const fact: MemoryFact = {
      uuid: crypto.randomUUID(),
      name: "REMEMBERS",
      fact: episode.content.slice(0, 240),
      source_node_uuid: created.uuid,
      target_node_uuid: SERVICE,
      group_id: episode.group_id,
      created_at: episode.created_at,
      valid_at: typeof args.reference_time === "string" ? args.reference_time : episode.created_at,
      invalid_at: null,
      expired_at: null,
      episodes: [episode.uuid],
      attributes: {},
    };
    this.episodes.unshift(episode);
    this.nodes.push(created);
    this.facts.push(fact);
    return {
      message: `Episode '${episode.name}' queued for processing in group '${episode.group_id}'`,
      episode,
    };
  }
}
