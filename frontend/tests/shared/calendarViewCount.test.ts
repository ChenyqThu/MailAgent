// 状态栏日程数：只数当前视图这段时间里看得见的条数，按视图说是哪段时间。

import { describe, expect, test } from 'vitest'

import type { AgendaEntry } from '../../src/shared/api/types'
import { countInWindow, viewCountWindow } from '../../src/shared/components/calendar/lib/viewCount'

// 2026-12-09 是周三。
const now = new Date(2026, 11, 9, 8)

function entry(start: Date, end: Date | null, allDay = false): AgendaEntry {
  return {
    id: `x:${start.toISOString()}`,
    source: 'mail',
    hot: false,
    title: 't',
    startIso: start.toISOString(),
    endIso: end ? end.toISOString() : null,
    allDay,
    multiDay: false
  }
}

describe('viewCountWindow', () => {
  test('包含今天时说「今天 / 本周 / 本月」，翻走了说「这一天 / 这一周 / 这个月」', () => {
    expect(viewCountWindow('today', now, now)?.range).toBe('today')
    expect(viewCountWindow('today', new Date(2026, 11, 10), now)?.range).toBe('day')
    expect(viewCountWindow('week', now, now)?.range).toBe('thisWeek')
    expect(viewCountWindow('week', new Date(2026, 11, 16), now)?.range).toBe('week')
    expect(viewCountWindow('month', now, now)?.range).toBe('thisMonth')
    expect(viewCountWindow('month', new Date(2027, 0, 5), now)?.range).toBe('month')
    expect(viewCountWindow('agenda', now, now)?.range).toBe('agenda')
  })

  test('周期会议表没有时间范围', () => {
    expect(viewCountWindow('recurring', now, now)).toBeNull()
  })

  test('月视图只算这个月本身，不算格子里前后月的几天', () => {
    const win = viewCountWindow('month', now, now)!
    expect([win.from, win.to]).toEqual([new Date(2026, 11, 1), new Date(2027, 0, 1)])
  })
})

describe('countInWindow', () => {
  const week = viewCountWindow('week', now, now)!

  test('周期会议每一场各算一条；范围外的不算', () => {
    const entries = [
      entry(new Date(2026, 11, 8, 10), new Date(2026, 11, 8, 11)),
      entry(new Date(2026, 11, 9, 10), new Date(2026, 11, 9, 11)),
      entry(new Date(2026, 11, 15, 10), new Date(2026, 11, 15, 11))
    ]
    expect(countInWindow(entries, week)).toBe(2)
  })

  test('跨进这段时间的多天日程算一条；结束恰在零点的不算进下一天', () => {
    const entries = [
      entry(new Date(2026, 11, 5, 10), new Date(2026, 11, 8, 10)),
      entry(new Date(2026, 11, 6, 22), new Date(2026, 11, 7, 0)),
      // 全天日程按 UTC 日期存。
      entry(new Date(Date.UTC(2026, 11, 13)), new Date(Date.UTC(2026, 11, 14)), true),
      entry(new Date(Date.UTC(2026, 11, 14)), new Date(Date.UTC(2026, 11, 15)), true)
    ]
    expect(countInWindow(entries, week)).toBe(2)
  })

  test('事项、Agent 排程这类只有时间点的也算', () => {
    expect(countInWindow([entry(new Date(2026, 11, 10, 9), null)], week)).toBe(1)
  })
})
