import type { SaveRetrievalCaseInput } from "./retrieval.js";
import {
  SAMPLE_ACCEPTANCE_AFTER_HANDOFF,
  SAMPLE_ACCEPTANCE_ALIAS_FIELD,
  SAMPLE_ACCEPTANCE_ALIAS_MAIN,
  SAMPLE_ACCEPTANCE_ALIAS_QUERY,
  SAMPLE_ACCEPTANCE_DURING_HANDOFF,
  SAMPLE_ACCEPTANCE_FIELD_GROUP,
  SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
  SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
  SAMPLE_ACCEPTANCE_HANDOFF_QUERY,
  SAMPLE_ACCEPTANCE_OVERLAP_AT,
  SAMPLE_ACCEPTANCE_OVERLAP_LEFT,
  SAMPLE_ACCEPTANCE_OVERLAP_QUERY,
  SAMPLE_ACCEPTANCE_OVERLAP_RIGHT,
} from "./sample.js";

export const ACCEPTANCE_SAMPLE_IDS = {
  aliasPass: "sample-acceptance-alias-pass",
  aliasFail: "sample-acceptance-alias-fail",
  handoffPass: "sample-acceptance-handoff-pass",
  handoffFail: "sample-acceptance-handoff-fail",
  overlapPass: "sample-acceptance-overlap-pass",
  overlapFail: "sample-acceptance-overlap-fail",
} as const;

/**
 * 三套可重复样例。每套一条按决策层可以通过，一条故意写错预期。
 * 编号固定，再次载入会覆盖这六条并清掉运行结果，不会动用户自己的用例。
 */
export function acceptanceSampleCases(): Array<SaveRetrievalCaseInput & { id: string }> {
  return [
    {
      id: ACCEPTANCE_SAMPLE_IDS.aliasPass,
      title: "同名项目 · main 只命中甲",
      demonstration: "pass",
      query: SAMPLE_ACCEPTANCE_ALIAS_QUERY,
      groupId: "main",
      topK: 5,
      checkedAt: SAMPLE_ACCEPTANCE_OVERLAP_AT,
      includes: [
        {
          uuid: SAMPLE_ACCEPTANCE_ALIAS_MAIN,
          fact: "验收同名项目：分组 main 里的项目「同名项目」由甲负责。",
          name: "验收负责人",
        },
      ],
      excludes: [
        {
          uuid: SAMPLE_ACCEPTANCE_ALIAS_FIELD,
          fact: "验收同名项目：分组 field 里的项目「同名项目」由乙负责。",
          name: "验收负责人",
        },
      ],
    },
    {
      id: ACCEPTANCE_SAMPLE_IDS.aliasFail,
      title: "同名项目 · 故意要求另一分组",
      demonstration: "fail",
      query: SAMPLE_ACCEPTANCE_ALIAS_QUERY,
      groupId: SAMPLE_ACCEPTANCE_FIELD_GROUP,
      topK: 5,
      checkedAt: SAMPLE_ACCEPTANCE_OVERLAP_AT,
      includes: [
        {
          uuid: SAMPLE_ACCEPTANCE_ALIAS_MAIN,
          fact: "验收同名项目：分组 main 里的项目「同名项目」由甲负责。",
          name: "验收负责人",
        },
      ],
      excludes: [
        {
          uuid: SAMPLE_ACCEPTANCE_ALIAS_FIELD,
          fact: "验收同名项目：分组 field 里的项目「同名项目」由乙负责。",
          name: "验收负责人",
        },
      ],
    },
    {
      id: ACCEPTANCE_SAMPLE_IDS.handoffPass,
      title: "更换负责人 · 3 月 15 日只有沈昭",
      demonstration: "pass",
      query: SAMPLE_ACCEPTANCE_HANDOFF_QUERY,
      groupId: "main",
      topK: 5,
      checkedAt: SAMPLE_ACCEPTANCE_DURING_HANDOFF,
      includes: [
        {
          uuid: SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
          fact: "验收更换负责人：交接项目在北京时间 2026-06-01 之前由沈昭负责。",
          name: "验收负责人",
        },
      ],
      excludes: [
        {
          uuid: SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
          fact: "验收更换负责人：交接项目从北京时间 2026-06-01 起由裴宁负责。",
          name: "验收负责人",
        },
      ],
    },
    {
      id: ACCEPTANCE_SAMPLE_IDS.handoffFail,
      title: "更换负责人 · 故意在换人后仍要求沈昭",
      demonstration: "fail",
      query: SAMPLE_ACCEPTANCE_HANDOFF_QUERY,
      groupId: "main",
      topK: 5,
      checkedAt: SAMPLE_ACCEPTANCE_AFTER_HANDOFF,
      includes: [
        {
          uuid: SAMPLE_ACCEPTANCE_HANDOFF_FORMER,
          fact: "验收更换负责人：交接项目在北京时间 2026-06-01 之前由沈昭负责。",
          name: "验收负责人",
        },
      ],
      excludes: [
        {
          uuid: SAMPLE_ACCEPTANCE_HANDOFF_CURRENT,
          fact: "验收更换负责人：交接项目从北京时间 2026-06-01 起由裴宁负责。",
          name: "验收负责人",
        },
      ],
    },
    {
      id: ACCEPTANCE_SAMPLE_IDS.overlapPass,
      title: "有效期重叠 · 7 月 1 日两条都能用",
      demonstration: "pass",
      query: SAMPLE_ACCEPTANCE_OVERLAP_QUERY,
      groupId: "main",
      topK: 5,
      checkedAt: SAMPLE_ACCEPTANCE_OVERLAP_AT,
      includes: [
        {
          uuid: SAMPLE_ACCEPTANCE_OVERLAP_LEFT,
          fact: "验收有效期重叠：重叠项目的预算负责人是苏晚，到北京时间 2026-09-01 止。",
          name: "预算负责人",
        },
        {
          uuid: SAMPLE_ACCEPTANCE_OVERLAP_RIGHT,
          fact: "验收有效期重叠：重叠项目的预算负责人是顾川，从北京时间 2026-06-01 起，和苏晚有一段重叠。",
          name: "预算负责人",
        },
      ],
      excludes: [],
    },
    {
      id: ACCEPTANCE_SAMPLE_IDS.overlapFail,
      title: "有效期重叠 · 故意排除仍有效的顾川",
      demonstration: "fail",
      query: SAMPLE_ACCEPTANCE_OVERLAP_QUERY,
      groupId: "main",
      topK: 5,
      checkedAt: SAMPLE_ACCEPTANCE_OVERLAP_AT,
      includes: [
        {
          uuid: SAMPLE_ACCEPTANCE_OVERLAP_LEFT,
          fact: "验收有效期重叠：重叠项目的预算负责人是苏晚，到北京时间 2026-09-01 止。",
          name: "预算负责人",
        },
      ],
      excludes: [
        {
          uuid: SAMPLE_ACCEPTANCE_OVERLAP_RIGHT,
          fact: "验收有效期重叠：重叠项目的预算负责人是顾川，从北京时间 2026-06-01 起，和苏晚有一段重叠。",
          name: "预算负责人",
        },
      ],
    },
  ];
}
