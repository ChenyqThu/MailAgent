// 日历写入在本地数据追上之前的界面状态：删掉的不再显示，改过的显示新值，回复过的显示新状态。

import { describe, expect, test } from 'vitest'

import { resolveMailOccurrence } from '../../src/shared/components/calendar/lib/agendaLayout'
import { calendarErrorText } from '../../src/shared/components/calendar/lib/calendarErrorText'
import {
  findLiveOccurrence,
  occurrenceKey
} from '../../src/shared/components/calendar/lib/occurrence-key'
import {
  deleteHideId,
  displayOccurrence,
  dropDeletedEntries,
  dropDeletedOccurrences,
  overlayEntries,
  overlayOccurrences,
  pendingReplyStatus,
  seriesOverrideKey
} from '../../src/shared/components/calendar/lib/pendingWrites'
import type { AgendaEntry, CalendarEventOccurrence } from '../../src/shared/api/types'

const UID = 'uid-weekly'
const day = (d: number, hour = 9): string =>
  `2026-06-${String(d).padStart(2, '0')}T${hour}:00:00+00:00`.replace('T9', 'T09')

function occ(d: number, over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 1,
    ical_uid: UID,
    recurrence_id: null,
    sequence: 0,
    summary: '周会',
    occurrence_start_iso: day(d),
    occurrence_end_iso: day(d, 10),
    is_recurrence_instance: true,
    is_all_day: false,
    calendar_name: '日历',
    organizer: '',
    attendees: [],
    location: '3F',
    url: '',
    status: 'CONFIRMED',
    response_status: 'NEEDS-ACTION',
    source: 'caldav',
    notion_page_id: null,
    related_email_internal_id: null,
    ...over
  }
}

// agenda 端点的 ISO 写法与 events 端点不同，同一时刻也要对得上。
const z = (iso: string): string => iso.replace('+00:00', 'Z')
function entry(o: CalendarEventOccurrence): AgendaEntry {
  return {
    id: `mail:${o.id}:${o.occurrence_start_iso}`,
    source: 'mail',
    hot: false,
    title: o.summary,
    startIso: z(o.occurrence_start_iso),
    endIso: z(o.occurrence_end_iso),
    allDay: false,
    multiDay: false,
    eventId: o.id,
    icalUid: o.ical_uid,
    recurrenceId: o.recurrence_id
  }
}

// 1 日、8 日、15 日三场；8 日那场单独改到了 20 日。
const moved = occ(20, { id: 2, recurrence_id: day(8), is_recurrence_instance: false })
const rows = [occ(1), moved, occ(15)]

describe('删除中的场次不显示', () => {
  test.each([
    ['this', day(8), [day(1), day(15)]],
    ['this', day(15), [day(1), day(20)]],
    ['future', day(15), [day(1), day(20)]],
    ['future', day(8), [day(1)]],
    ['series', day(1), []]
  ] as const)('%s 从 %s 起：按原始起点判断，不看改期后的时间', (scope, origin, left) => {
    const hidden = new Set([deleteHideId(UID, scope, origin)])
    expect(dropDeletedOccurrences(rows, hidden).map((o) => o.occurrence_start_iso)).toEqual(left)
    expect(dropDeletedEntries(rows.map(entry), hidden).map((e) => e.startIso)).toEqual(left.map(z))
  })

  test('别的会议不受影响', () => {
    const hidden = new Set([deleteHideId('uid-other', 'series', day(1))])
    expect(dropDeletedOccurrences(rows, hidden)).toEqual(rows)
  })

  test('没有待处理的写入时原样返回，不换引用', () => {
    const entries = rows.map(entry)
    expect(dropDeletedOccurrences(rows, new Set())).toBe(rows)
    expect(dropDeletedEntries(entries, new Set())).toBe(entries)
    expect(overlayOccurrences(rows, {}, [])).toBe(rows)
    expect(overlayEntries(entries, {})).toBe(entries)
  })
})

describe('改过的先显示新值', () => {
  const target = occ(15)
  const overrides = {
    [occurrenceKey(target)]: {
      summary: '周会（改）',
      startIso: '2026-06-16T11:00:00.000Z',
      endIso: '2026-06-16T12:00:00.000Z'
    }
  }

  test('只换这一场，改期后仍能对回原来那一场', () => {
    const entries = overlayEntries(rows.map(entry), overrides)
    expect(entries.map((e) => e.title)).toEqual(['周会', '周会', '周会（改）'])
    expect(entries[2].startIso).toBe('2026-06-16T11:00:00.000Z')
    expect(resolveMailOccurrence(entries[2], rows)).toBe(rows[2])
  })

  test('先改期再删除：这一场照样隐藏', () => {
    const hidden = new Set([deleteHideId(UID, 'this', day(15))])
    expect(dropDeletedEntries(overlayEntries(rows.map(entry), overrides), hidden)).toHaveLength(2)
  })

  test('列表行只换标题，起止不变；抽屉里显示的起止是新的', () => {
    const [, , row] = overlayOccurrences(rows, overrides, [])
    expect([row.summary, row.occurrence_start_iso]).toEqual(['周会（改）', day(15)])
    const shown = displayOccurrence(target, overrides, [])
    expect(shown.occurrence_start_iso).toBe('2026-06-16T11:00:00.000Z')
  })

  test('改整个系列的标题：单独改过的那一场不变', () => {
    const series = { [seriesOverrideKey(UID)]: { summary: '双周会' } }
    expect(overlayOccurrences(rows, series, []).map((o) => o.summary)).toEqual([
      '双周会',
      '周会',
      '双周会'
    ])
  })
})

describe('刚点过的回复', () => {
  test('单场只影响那一场；后点的整个系列盖住它', () => {
    const once = { id: 1, uid: UID, originMs: Date.parse(day(8)), status: 'ACCEPTED' as const }
    expect(pendingReplyStatus([once], UID, day(8))).toBe('ACCEPTED')
    expect(pendingReplyStatus([once], UID, day(15))).toBeNull()
    const series = { id: 2, uid: UID, originMs: null, status: 'DECLINED' as const }
    expect(overlayOccurrences(rows, {}, [once, series]).map((o) => o.response_status)).toEqual([
      'DECLINED',
      'DECLINED',
      'DECLINED'
    ])
  })
})

describe('findLiveOccurrence', () => {
  test('同步后换了 id 和起点的例外场次，仍按原始起点找到', () => {
    expect(findLiveOccurrence(rows, occ(8))).toBe(moved)
  })

  test('非周期日程改了时间，按 UID 找到；周期会议的场次没了就是没了', () => {
    const single = occ(3, { ical_uid: 'uid-one', is_recurrence_instance: false })
    const later = { ...single, occurrence_start_iso: day(4) }
    expect(findLiveOccurrence([...rows, later], single)).toBe(later)
    expect(findLiveOccurrence([occ(1)], occ(22))).toBeNull()
  })
})

describe('calendarErrorText', () => {
  const t = ((_k: string, dflt?: string) => dflt ?? _k) as never
  test.each([
    ['E_CALDAV', '连不上 Exchange 日历，请检查网络后重试'],
    ['E_NOT_FOUND', '这场会已被组织者删除或改动，请刷新日历'],
    ['E_INVALID_ARG', '内容不完整或格式不对，请检查后再试']
  ])('%s → 原因加下一步，不带原始报错', (code, text) => {
    expect(calendarErrorText(Object.assign(new Error('PUT 500 traceback'), { code }), t)).toBe(text)
  })
})
