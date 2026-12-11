// 报告按钮叫「重新生成」还是「生成最新一期」，取决于现在运行会写进哪一期。口径以后端
// src/reports/worker.py 的 _daily_window / _period_bounds 为准。
import { describe, expect, test } from 'vitest'

import { currentIssueDate } from '../../../src/shared/components/agents/reportRuns'

const at = (iso: string): number => new Date(iso).getTime()
const cfg = (trigger_mode: 'rolling_24h' | 'natural_day', timezone = 'Asia/Shanghai') => ({
  trigger_mode,
  timezone
})

describe('currentIssueDate', () => {
  test('日报：滚动 24 小时是今天，自然日是昨天，按 Agent 的时区算', () => {
    const now = at('2026-12-09T17:00:00Z') // 上海 12-10 01:00
    expect(currentIssueDate('daily', cfg('rolling_24h'), now)).toBe('2026-12-10')
    expect(currentIssueDate('daily', cfg('natural_day'), now)).toBe('2026-12-09')
    expect(currentIssueDate('daily', cfg('rolling_24h', 'America/Los_Angeles'), now)).toBe(
      '2026-12-09'
    )
  })

  test('周报是 7 天前那天，月报是上月 1 日（跨年也对）', () => {
    const now = at('2026-01-31T04:00:00Z')
    expect(currentIssueDate('weekly', cfg('rolling_24h'), now)).toBe('2026-01-24')
    expect(currentIssueDate('monthly', cfg('rolling_24h'), now)).toBe('2025-12-01')
  })

  test('时区不认识时按本机算，不抛错', () => {
    const now = at('2026-12-10T12:00:00Z')
    expect(currentIssueDate('daily', cfg('rolling_24h', 'Mars/Base'), now)).toBe(
      currentIssueDate('daily', cfg('rolling_24h', ''), now)
    )
  })
})
