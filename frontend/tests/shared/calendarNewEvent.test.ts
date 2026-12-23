// @vitest-environment happy-dom

// 日历的几处小判断：新建日程先填什么时间、同步失败怎么说原因、现在该加入哪场会。

import { describe, expect, test } from 'vitest'
import type { TFunction } from 'i18next'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'
import { calendarSyncErrorText } from '../../src/shared/components/calendar/lib/calendarErrorText'
import { nextJoinableMeeting } from '../../src/shared/components/calendar/lib/meeting-link'
import {
  createOptsOf,
  newEventValues
} from '../../src/shared/components/calendar/lib/eventFormValues'
import {
  newEventAcrossDays,
  newEventAtOffset,
  newEventBetween,
  newEventDefaults,
  newEventOnDay
} from '../../src/shared/components/calendar/lib/newEventDefaults'
import { HOUR_PX } from '../../src/shared/components/calendar/lib/timeGrid'

const NOW = new Date(2026, 11, 10, 14, 20)
const NEXT_WEEK = new Date(2026, 11, 17, 18, 45)

describe('新建日程的默认时间', () => {
  test('日 / 周视图：正在看今天取下一个半点，看别的日子取那天 9:00', () => {
    expect(newEventDefaults('week', NOW, NOW)).toEqual({
      start: new Date(2026, 11, 10, 14, 30),
      allDay: false
    })
    expect(newEventDefaults('today', NEXT_WEEK, NOW)).toEqual({
      start: new Date(2026, 11, 17, 9),
      allDay: false
    })
  })

  test('月视图：正在看的那天，全天', () => {
    expect(newEventDefaults('month', NEXT_WEEK, NOW)).toEqual({
      start: new Date(2026, 11, 17, 9),
      allDay: true
    })
  })

  test('列表视图跟时间轴无关，从现在算', () => {
    expect(newEventDefaults('agenda', NEXT_WEEK, NOW).start).toEqual(new Date(2026, 11, 10, 14, 30))
  })

  test('深夜双击今天的月格：全天日期仍是今天，不会滑到明天', () => {
    const late = new Date(2026, 11, 10, 23, 50)
    expect(newEventOnDay(late, late).start.getDate()).toBe(10)
  })

  test('双击时间轴：落在所在的 15 分钟格子，越界收回当天', () => {
    const day = new Date(2026, 11, 17)
    expect(newEventAtOffset(day, 10 * HOUR_PX + HOUR_PX * 0.4)).toEqual({
      start: new Date(2026, 11, 17, 10, 15),
      end: new Date(2026, 11, 17, 11, 15),
      allDay: false
    })
    expect(newEventAtOffset(day, 25 * HOUR_PX)).toEqual({
      start: new Date(2026, 11, 17, 23, 45),
      end: new Date(2026, 11, 18),
      allDay: false
    })
  })

  test('在时间轴上拖一段：按下和松手的两格都算，往上往下一样，不出当天', () => {
    const day = new Date(2026, 11, 17)
    const range = {
      start: new Date(2026, 11, 17, 14),
      end: new Date(2026, 11, 17, 15, 30),
      allDay: false
    }
    expect(newEventBetween(day, 14.05 * HOUR_PX, 15.4 * HOUR_PX)).toEqual(range)
    expect(newEventBetween(day, 15.4 * HOUR_PX, 14.05 * HOUR_PX)).toEqual(range)
    expect(newEventBetween(day, 23.5 * HOUR_PX, 30 * HOUR_PX).end).toEqual(new Date(2026, 11, 18))
  })

  test('月视图里拖过几天：全天，从较早那天到较晚那天', () => {
    const [from, to] = [new Date(2026, 11, 17), new Date(2026, 11, 21)]
    expect(newEventAcrossDays(to, from, NOW)).toEqual(newEventAcrossDays(from, to, NOW))
    const range = newEventAcrossDays(from, to, NOW)
    expect(range.allDay).toBe(true)
    // 结束日在 iCalendar 里不含当天。
    expect(createOptsOf(newEventValues({ ...range, summary: '团建' }))).toMatchObject({
      summary: '团建',
      startIso: '2026-12-17T00:00:00Z',
      endIso: '2026-12-22T00:00:00Z',
      isAllDay: true
    })
  })

  test('带着起止打开表单：终点照用；只给起点就是一小时', () => {
    const start = new Date(2026, 11, 17, 14)
    expect(newEventValues({ start, end: new Date(2026, 11, 17, 15, 30) })).toMatchObject({
      startLocal: '2026-12-17T14:00',
      endLocal: '2026-12-17T15:30',
      startDate: '2026-12-17',
      endDate: '2026-12-17',
      isAllDay: false
    })
    expect(newEventValues({ start }).endLocal).toBe('2026-12-17T15:00')
  })
})

describe('同步失败的原因', () => {
  const t = ((_k: string, dflt: string) => dflt) as unknown as TFunction
  test.each([
    ['AuthorizationError: 401 Unauthorized', '邮箱登录已失效'],
    ['invalid_grant: AADSTS700003', '邮箱登录已失效'],
    ['ReadTimeout: Read timed out.', '太久没有响应'],
    ['ConnectionError: [Errno 61] Connection refused', '连不上 Exchange'],
    ['ReportError: sync-token rejected', '意外的结果']
  ])('%s → %s', (raw, text) => {
    const shown = calendarSyncErrorText(raw, t)
    expect(shown).toContain(text)
    expect(shown).not.toMatch(/CalDAV|Error/)
  })
})

describe('现在该加入哪场会', () => {
  const meeting = (startMin: number, over: Partial<CalendarEventOccurrence> = {}) =>
    ({
      id: startMin,
      occurrence_start_iso: new Date(NOW.getTime() + startMin * 60_000).toISOString(),
      occurrence_end_iso: new Date(NOW.getTime() + (startMin + 30) * 60_000).toISOString(),
      is_all_day: false,
      status: 'CONFIRMED',
      response_status: 'ACCEPTED',
      location: '',
      url: 'https://teams.microsoft.com/l/meetup-join/abc',
      ...over
    }) as CalendarEventOccurrence
  const pick = (occs: CalendarEventOccurrence[]): number | undefined =>
    nextJoinableMeeting(occs, NOW.getTime())?.occ.id

  test('取离开始时间最近的一场，前后 15 分钟以外的不算', () => {
    expect(pick([meeting(12), meeting(-5), meeting(16), meeting(-40)])).toBe(-5)
    expect(pick([meeting(16)])).toBeUndefined()
  })

  test('已取消、已拒绝、全天、已结束、没有会议链接的都跳过', () => {
    expect(
      pick([
        meeting(1, { status: 'CANCELLED' }),
        meeting(2, { response_status: 'DECLINED' }),
        meeting(3, { is_all_day: true }),
        meeting(-10, { occurrence_end_iso: NOW.toISOString() }),
        meeting(4, { url: '', location: '3 号会议室' }),
        meeting(9)
      ])
    ).toBe(9)
  })
})
