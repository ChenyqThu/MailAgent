// 运行变体：正常、中途要问我、有一步卡住、出错。
// 前三个直接用 fixtures 里的脚本；「出错」没有现成脚本，这里基于正常脚本派生：
// 前四步照旧，第 4 步打开看板时工具连续失败，随后整步失败停下。

import {
  RUN_REVIEW_PREP,
  RUN_REVIEW_PREP_ASK,
  RUN_REVIEW_PREP_STUCK,
  type RunEvent,
  type RunScript
} from '../../../fixtures'

export type RunVariantId = 'normal' | 'ask' | 'stuck' | 'error'

export interface RunVariant {
  id: RunVariantId
  label: string
  /** 场景里这个变体的一句说明 */
  hint: string
  script: RunScript
  /** 'error'：脚本末尾的 step-blocked 表示运行失败（而不是受阻） */
  failure?: 'error'
}

/** 前四步照旧（含第 4 步开始），之后接失败的尾巴。 */
const SHARED_HEAD: RunEvent[] = RUN_REVIEW_PREP.events.filter((e) => e.at <= 4800)

/**
 * 两次工具调用都只用了 150 到 200 ms 就失败：脚本里写的是真实耗时，
 * 引擎保证每个工具行至少停留 400 ms，所以界面上不会一闪而过。
 */
const ERROR_TAIL: RunEvent[] = [
  {
    at: 4900,
    type: 'tool-start',
    step: 's4',
    call: 'c10',
    tool: 'Browser Use',
    action: '打开「门店网络升级 · 周报看板」'
  },
  { at: 5050, type: 'tool-end', step: 's4', call: 'c10', ms: 150, result: '返回 401，内网登录已过期' },
  { at: 5700, type: 'step-work', step: 's4', work: '正在重新登录看板' },
  {
    at: 5800,
    type: 'tool-start',
    step: 's4',
    call: 'c11',
    tool: 'Browser Use',
    action: '重新登录周报看板'
  },
  { at: 6000, type: 'tool-end', step: 's4', call: 'c11', ms: 200, result: '登录页没有响应' },
  {
    at: 6900,
    type: 'step-blocked',
    step: 's4',
    reason: '失败：看板需要重新登录，这一步没能完成'
  }
]

export const RUN_REVIEW_PREP_ERROR: RunScript = {
  id: 'run-review-prep-error',
  title: RUN_REVIEW_PREP.title,
  matterId: RUN_REVIEW_PREP.matterId,
  steps: RUN_REVIEW_PREP.steps,
  events: [...SHARED_HEAD, ...ERROR_TAIL]
}

export const RUN_VARIANTS: readonly RunVariant[] = [
  {
    id: 'normal',
    label: '正常',
    hint: '五步跑完，前三步并行；完成后清单收起成摘要，产出卡片依次出现。',
    script: RUN_REVIEW_PREP
  },
  {
    id: 'ask',
    label: '中途要问我',
    hint: '第 4 步停在强调色圆点，运行停住；点「去回答」，再点「已回答」后继续。',
    script: RUN_REVIEW_PREP_ASK
  },
  {
    id: 'stuck',
    label: '有一步卡住',
    hint: '第 4 步读不到数据：先是「这一步比预期久」，环停转变虚线，再变成受阻。',
    script: RUN_REVIEW_PREP_STUCK
  },
  {
    id: 'error',
    label: '出错',
    hint: '第 4 步的工具连续失败，运行停下，标记和步骤都变成失败色。',
    script: RUN_REVIEW_PREP_ERROR,
    failure: 'error'
  }
]

export function runVariant(id: RunVariantId): RunVariant {
  return RUN_VARIANTS.find((v) => v.id === id) ?? RUN_VARIANTS[0]!
}
