// 全天日程存的是 UTC 零点、结束不含当天。不管本机在哪个时区，每个视图都要把它放在存储的
// 那个日期上：单日只占一天，跨两天就是两天。定时日程仍按本地时间。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import { buildAgendaSections } from '@shared/components/calendar/lib/agendaList'
import { layoutTimelineBands } from '@shared/components/calendar/lib/agendaLayout'
import { eventDays, eventStartMs } from '@shared/components/calendar/lib/eventDays'
import { ymd } from '@shared/components/calendar/lib/format'
import { buildKeyNavSequence, matchFocusTarget } from '@shared/components/calendar/lib/key-nav'
import { addLocalDays, layoutMonthWeeks } from '@shared/components/calendar/lib/monthGrid'
import { overlayEntries } from '@shared/components/calendar/lib/pendingWrites'
import { buildNextRows } from '@shared/components/today/todaySections'

const ZONES = ['America/Los_Angeles', 'Asia/Shanghai', 'UTC'] as const

/** 周一日期。后两周各含一次美国夏令时切换（2026-03-08、2026-11-01，都是周日）。 */
const WEEKS = ['2026-06-01', '2026-03-02', '2026-10-26'] as const

const localDate = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}
const plus = (key: string, days: number): string => ymd(addLocalDays(localDate(key), days))

function allDay(id: string, first: string, days: number): AgendaEntry {
  return {
    id,
    source: 'mail',
    title: id,
    startIso: `${first}T00:00:00+00:00`,
    endIso: `${plus(first, days)}T00:00:00+00:00`,
    allDay: true,
    multiDay: days > 1,
    eventId: 1,
    icalUid: id
  } as AgendaEntry
}

function timed(id: string, start: Date, end: Date): AgendaEntry {
  return {
    id,
    source: 'mail',
    title: id,
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    allDay: false,
    multiDay: false,
    eventId: 2,
    icalUid: id
  } as AgendaEntry
}

const occOf = (e: AgendaEntry): CalendarEventOccurrence =>
  ({
    id: e.eventId,
    ical_uid: e.icalUid,
    recurrence_id: null,
    occurrence_start_iso: e.startIso,
    occurrence_end_iso: e.endIso,
    is_all_day: e.allDay
  }) as CalendarEventOccurrence

/** 月视图里某条日程出现在哪些日期：格内画出来的与色带合起来，并核对和「还有 N 项」列的一致。 */
function monthDays(entries: AgendaEntry[], monday: string, id: string): string[] {
  const out: string[] = []
  const listed: string[] = []
  for (const week of layoutMonthWeeks(entries, localDate(monday), 2)) {
    for (const day of week.days) {
      if (day.items.some((e) => e.id === id)) listed.push(day.key)
      if (day.visible.some((e) => e.id === id)) out.push(day.key)
    }
    for (const band of week.bands) {
      if (band.entry.id !== id) continue
      for (let i = 0; i < band.span; i++) out.push(week.days[band.startCol + i].key)
    }
  }
  expect(listed).toEqual(out)
  return out
}

/** 周视图 / 日视图置顶条里某条日程占哪些日期。 */
function bandDays(entries: AgendaEntry[], first: string, dayCount: number, id: string): string[] {
  return layoutTimelineBands(entries, localDate(first), dayCount)
    .bands.filter((b) => b.entry.id === id)
    .flatMap((b) => Array.from({ length: b.span }, (_, i) => plus(first, b.startCol + i)))
}

const listDays = (entries: AgendaEntry[], first: string, dayCount: number, id: string): string[] =>
  buildAgendaSections(entries, localDate(first), dayCount).flatMap((s) =>
    s.kind === 'day' && s.rows.some((r) => r.entry.id === id) ? [s.key] : []
  )

describe.each(ZONES)('全天日程的日期（%s）', (zone) => {
  beforeEach(() => {
    vi.stubEnv('TZ', zone)
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  describe.each(WEEKS)('%s 起的一周', (monday) => {
    // 周六、周日、下周一：夏令时在周日凌晨切换，单日和跨日都要经过它。
    const cases = [0, 5, 6].map((offset) => plus(monday, offset))

    test.each([1, 2, 3])('%s 天的全天日程：月、周、列表都正好占这几天', (days) => {
      for (const first of cases) {
        const entries = [allDay('a', first, days)]
        const covered = Array.from({ length: days }, (_, i) => plus(first, i))
        expect(monthDays(entries, monday, 'a')).toEqual(covered)
        expect(bandDays(entries, monday, 14, 'a')).toEqual(covered)
        expect(listDays(entries, monday, 14, 'a')).toEqual(covered)
      }
    })

    test('日视图：只在当天出现，前一天和后一天都没有', () => {
      for (const first of cases) {
        const entries = [allDay('a', first, 1)]
        expect(bandDays(entries, plus(first, -1), 1, 'a')).toEqual([])
        expect(bandDays(entries, first, 1, 'a')).toEqual([first])
        expect(bandDays(entries, plus(first, 1), 1, 'a')).toEqual([])
      }
    })

    test('定时日程仍按本地日期：晚上的归当天，跨午夜的占两天', () => {
      const sunday = localDate(plus(monday, 6))
      const at = (day: Date, h: number): Date =>
        new Date(day.getFullYear(), day.getMonth(), day.getDate(), h)
      const evening = timed('evening', at(sunday, 21), at(sunday, 22))
      const overnight = timed('overnight', at(sunday, 23), at(addLocalDays(sunday, 1), 4))
      expect(monthDays([evening], monday, 'evening')).toEqual([ymd(sunday)])
      expect(listDays([evening], monday, 14, 'evening')).toEqual([ymd(sunday)])
      expect(listDays([overnight], monday, 14, 'overnight')).toEqual([
        ymd(sunday),
        ymd(addLocalDays(sunday, 1))
      ])
    })
  })

  test('起点按本地当天 00:00 比较，换一天不会排错', () => {
    const entry = allDay('a', '2026-06-04', 1)
    expect(eventStartMs(entry.startIso, true)).toBe(new Date(2026, 5, 4).getTime())
    const { firstDay, lastDay } = eventDays(entry.startIso, entry.endIso, true)
    expect([ymd(firstDay), ymd(lastDay)]).toEqual(['2026-06-04', '2026-06-04'])
  })

  test('没有结束时间、结束只晚一小时的全天日程都只占一天', () => {
    for (const endIso of [null, '2026-06-04T00:00:00Z', '2026-06-04T01:00:00Z']) {
      const { firstDay, lastDay } = eventDays('2026-06-04T00:00:00Z', endIso, true)
      expect([ymd(firstDay), ymd(lastDay)]).toEqual(['2026-06-04', '2026-06-04'])
    }
  })

  test('j / k：当天的全天日程排在当天的会前面、前一天的会后面', () => {
    const occs = [
      timed('next-morning', new Date(2026, 5, 4, 9), new Date(2026, 5, 4, 10)),
      allDay('day', '2026-06-04', 1),
      timed('prev-evening', new Date(2026, 5, 3, 20), new Date(2026, 5, 3, 21))
    ].map(occOf)
    const order = buildKeyNavSequence('week', occs).map((o) => o.ical_uid)
    expect(order).toEqual(['prev-evening', 'day', 'next-morning'])
  })

  test('列表的 j / k：昨天的全天日程不进序列，今天的在', () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 4, 8), toFake: ['Date'] })
    const occs = [allDay('yesterday', '2026-06-03', 1), allDay('today', '2026-06-04', 1)].map(occOf)
    expect(buildKeyNavSequence('agenda', occs).map((o) => o.ical_uid)).toEqual(['today'])
  })

  test('「在日历中查看」：傍晚时明天的全天日程算还没开始', () => {
    const series = ['2026-06-03', '2026-06-05'].map((d) => ({
      ...occOf(allDay('s', d, 1)),
      recurrence_id: `${d}T00:00:00+00:00`
    }))
    const now = new Date(2026, 5, 4, 18).getTime()
    const hit = matchFocusTarget(series, { icalUid: 's', recurrenceId: null }, now)
    expect(hit?.occurrence_start_iso.slice(0, 10)).toBe('2026-06-05')
  })

  test('今日页：全天日程整天都算没结束，排在有时刻的后面，点开翻到它自己那一天', () => {
    const now = new Date(2026, 5, 4, 23).getTime()
    const rows = buildNextRows(
      {
        meetings: [
          allDay('day', '2026-06-04', 1),
          timed('over', new Date(2026, 5, 4, 6), new Date(2026, 5, 4, 7)),
          timed('late', new Date(2026, 5, 4, 23, 30), new Date(2026, 5, 4, 23, 50))
        ],
        cards: [],
        pendingDecisions: 0
      },
      now,
      { t: (key) => key, formatTime: String }
    )
    expect(rows.map((row) => row.text)).toEqual(['late', 'day'])
    const { link } = rows[1]
    expect(link.kind === 'calendar' && ymd(new Date(link.dateIso))).toBe('2026-06-04')
  })

  test('刚改过时间还没同步回来：单日全天不算跨天，两天的才算', () => {
    const entry = timed('a', new Date(2026, 5, 4, 9), new Date(2026, 5, 4, 10))
    const shown = (endDay: string): AgendaEntry =>
      overlayEntries([entry], {
        [`2-${entry.startIso}`]: {
          startIso: '2026-06-04T00:00:00Z',
          endIso: `${endDay}T00:00:00Z`,
          isAllDay: true
        } as never
      })[0]
    expect(shown('2026-06-05')).toMatchObject({ allDay: true, multiDay: false })
    expect(shown('2026-06-06')).toMatchObject({ allDay: true, multiDay: true })
  })
})
