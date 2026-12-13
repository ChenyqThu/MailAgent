// 日历文案：同一个概念只有一种叫法，不出现实现术语；英文计数分单复数。

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import i18n from '../../src/shared/i18n'
import { loadLocaleDict } from '../helpers/loadLocale'

function strings(node: unknown, path = ''): Array<[string, string]> {
  if (typeof node === 'string') return [[path, node]]
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    strings(v, path ? `${path}.${k}` : k)
  )
}
const offending = (locale: 'zh-CN' | 'en-US', pattern: RegExp): Array<[string, string]> =>
  strings(loadLocaleDict(locale).calendar).filter(([, text]) => pattern.test(text))

describe('用词', () => {
  test('中文：只说「日程」「周期会议」「列表」「入会」「Agent」', () => {
    expect(offending('zh-CN', /事件|定期|智能体|Agenda|\bJoin\b|重放|投影/)).toEqual([])
  })
  test.each(['zh-CN', 'en-US'] as const)('%s：没有实现术语', (locale) => {
    const jargon =
      /CalDAV|iTIP|PARTSTAT|worker|RRULE|SQLite|davmail|ical_uid|\.ics|\breplay|projection|master event/i
    expect(offending(locale, jargon)).toEqual([])
  })
})

describe('英文计数', () => {
  beforeAll(() => i18n.changeLanguage('en-US'))
  afterAll(() => i18n.changeLanguage('zh-CN'))
  test.each([
    ['calendar.view.month.popEventCount', '1 event', '2 events'],
    ['calendar.drawer.attendeeCount', '1 attendee', '2 attendees'],
    ['calendar.drawer.sourceEmail.linkedCount', '1 linked email', '2 linked emails'],
    ['calendar.invite.conflictCount', 'Overlaps 1 event', 'Overlaps 2 events'],
    ['calendar.toolbar.calendarFilter.selected', '1 calendar', '2 calendars'],
    ['calendar.statusbar.rangeCount.thisWeek', '1 event this week', '2 events this week'],
    ['calendar.statusbar.rangeCount.month', '1 event that month', '2 events that month'],
    ['calendar.statusbar.recurringCount', '1 recurring meeting', '2 recurring meetings'],
    [
      'calendar.empty.hiddenByFilter',
      '1 event in this range is hidden by your calendar filters',
      '2 events in this range are hidden by your calendar filters'
    ]
  ])('%s', (key, one, two) => {
    expect([i18n.t(key, { n: 1 }), i18n.t(key, { n: 2 })]).toEqual([one, two])
  })
})
