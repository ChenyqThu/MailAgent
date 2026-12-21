// 「以后这类……」入口的判据 `ruleCoversCall`：电脑操作只有显式不停在提交前才出入口，其余工具
// 恒出。它是 Gateway 和后端那条判据的镜像，这里把它和 Gateway 实际交给后端的值对上。

import { describe, expect, test } from 'vitest'

import { ruleCoversCall } from '@shared/assistant/rules/decision'
import { STANDING_RULE_TOOLS } from '@shared/lib/standingRuleVocab'

import { describeInput } from '../../../../src/ai-gateway/standingRules'

const INPUTS: ReadonlyArray<[string, unknown]> = [
  ['显式 false', { goal: '提交报名表', stop_before_submit: false }],
  ['显式 true', { goal: '填好表单', stop_before_submit: true }],
  ['没传', { goal: '填好表单' }],
  ['字符串 "false"', { stop_before_submit: 'false' }],
  ['数字 0', { stop_before_submit: 0 }],
  ['null 值', { stop_before_submit: null }],
  ['驼峰写法不算', { stopBeforeSubmit: false }],
  ['输入是 null', null],
  ['输入是 undefined', undefined],
  ['输入是字符串', 'stop_before_submit=false'],
  ['输入是数组', [false]]
]

describe('ruleCoversCall', () => {
  test('电脑操作：只有 stop_before_submit 显式为 false 才管得到', () => {
    const covered = INPUTS.filter(([, input]) => ruleCoversCall('computer_use_run', input)).map(
      ([label]) => label
    )
    expect(covered).toEqual(['显式 false'])
  })

  test('其余会去问规则的工具不看这个参数', () => {
    for (const tool of STANDING_RULE_TOOLS.filter((name) => name !== 'computer_use_run')) {
      for (const [, input] of INPUTS) expect(ruleCoversCall(tool, input)).toBe(true)
    }
  })

  // 后端只在 `payload.stopBeforeSubmit is False` 时把电脑操作映射成「在网页上提交」。
  test.each(INPUTS)('和 Gateway 交给后端的值一致：%s', (_label, input) => {
    const payload = describeInput('computer_use_run', input).payload as {
      stopBeforeSubmit?: unknown
    } | null
    expect(ruleCoversCall('computer_use_run', input)).toBe(payload?.stopBeforeSubmit === false)
  })
})
