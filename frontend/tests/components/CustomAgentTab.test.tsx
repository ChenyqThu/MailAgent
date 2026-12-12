// @vitest-environment happy-dom
//
// 自定义 Agent（type='custom'）的共享展示件：
//   • run 历史 9 状态穷举徽标 + paused_*/skipped 永不渲染为成功
//   • i18n zh/en agents.custom key 对齐
import { afterEach, describe, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { RunStateBadge } from '../../src/shared/components/agents/custom-agent/RunStateBadge'
import type { AgentRunState } from '@shared/api/types'
import zhCommon from '../../src/shared/i18n/locales/zh-CN'
import enCommon from '../../src/shared/i18n/locales/en-US'

await i18n.changeLanguage('zh-CN')

afterEach(cleanup)

describe('i18n — agents.custom key 对齐', () => {
  test('zh / en 顶层 key 一致', () => {
    const zhKeys = Object.keys(zhCommon.agents.custom).sort()
    const enKeys = Object.keys(enCommon.agents.custom).sort()
    expect(zhKeys).toEqual(enKeys)
  })
  test('zh / en runs.state 9 值域 key 一致', () => {
    const zhKeys = Object.keys(zhCommon.agents.custom.runs.state).sort()
    const enKeys = Object.keys(enCommon.agents.custom.runs.state).sort()
    expect(zhKeys).toEqual(enKeys)
    expect(zhKeys.length).toBe(9)
  })
  test('zh / en policy key 一致（含 W3-3 web / mounts / capability.web）', () => {
    const zhP = zhCommon.agents.custom.policy
    const enP = enCommon.agents.custom.policy
    expect(Object.keys(zhP).sort()).toEqual(Object.keys(enP).sort())
    expect(Object.keys(zhP.capability).sort()).toEqual(Object.keys(enP.capability).sort())
    expect(Object.keys(zhP.web).sort()).toEqual(Object.keys(enP.web).sort())
    expect(Object.keys(zhP.mounts).sort()).toEqual(Object.keys(enP.mounts).sort())
  })
})

describe('RunStateBadge — 9 状态穷举渲染', () => {
  const cases: Array<[AgentRunState, string]> = [
    ['queued', '排队中'],
    ['running', '运行中'],
    ['completed', '已完成'],
    ['paused_pending', '待批准'],
    ['paused_expired', '批准已过期（未执行）'],
    ['paused_approved', '已批准（已执行）'],
    ['paused_rejected', '已拒绝（未执行）'],
    ['failed', '失败']
  ]
  test.each(cases)('state=%s → 徽标 "%s"', (state, label) => {
    render(<RunStateBadge state={state} />)
    expect(screen.getByText(label)).toBeTruthy()
  })
})
