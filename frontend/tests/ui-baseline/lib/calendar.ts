// 日历页专用的造数：不写进数据库（今日、事项、通讯录都会读到），只在浏览器里加到接口响应上。
import type { Page } from '@playwright/test'

import type {
  AgendaEntry,
  CalendarEventDetail,
  CalendarEventOccurrence,
  RecurringInviteItem
} from '../../../src/shared/api/types'
import { patch } from './patch'

const ME = 'me@example.com'
const HOST = 'ada.lin@example.com'
const TEAMS_URL = 'https://teams.microsoft.com/l/meetup-join/sample'

/** 2026-03 的某天某时，按页面的时区（夏令时，UTC-7）。 */
const at = (day: number, hour: number, minute = 0): string =>
  new Date(Date.UTC(2026, 2, day, hour + 7, minute)).toISOString()
/** 全天日程的起止是 UTC 零点。 */
const date = (day: number): string => new Date(Date.UTC(2026, 2, day)).toISOString()

interface Extra {
  uid: string
  title: string
  start: string
  end: string
  allDay?: boolean
  hot?: boolean
  mine?: boolean
  reply?: string
  status?: string
  location?: string
  url?: string
  rrule?: string
  people?: string[]
  description?: string
}

const CREW = ['Ada Lin', 'Ben Ortiz', 'Chloe Park', 'Dev Rao']
const EVERYONE = [
  ...CREW,
  'Emma Novak',
  'Felix Braun',
  'Grace Osei',
  'Hiro Tanaka',
  'Iris Costa',
  'Jonas Weber',
  'Kira Vance',
  'Leo Marsh',
  '王一鸣',
  '赵清'
]

const EXTRAS: Extra[] = [
  { uid: 'x-sprint', title: 'Design sprint', start: date(17), end: date(20), allDay: true },
  { uid: 'x-trip', title: 'Partner visit', start: at(19, 13), end: at(21, 12), reply: 'TENTATIVE' },
  { uid: 'x-day', title: 'Release day', start: date(20), end: date(21), allDay: true, mine: true },
  {
    uid: 'x-weekly',
    title: 'Weekly planning',
    start: at(18, 13),
    end: at(18, 13, 45),
    mine: true,
    rrule: 'FREQ=WEEKLY;BYDAY=WE',
    people: CREW,
    url: TEAMS_URL,
    description: 'Agenda:\n1. Open items\n2. Next week'
  },
  {
    uid: 'x-odd',
    title: 'Metrics review',
    start: at(19, 16),
    end: at(19, 17),
    mine: true,
    rrule: 'FREQ=MONTHLY;BYDAY=3TH;BYSETPOS=1'
  },
  {
    uid: 'x-own',
    title: 'Roadmap draft',
    start: at(18, 15),
    end: at(18, 16),
    mine: true,
    location: 'Room 5'
  },
  {
    uid: 'x-tentative',
    title: 'Vendor demo',
    start: at(19, 10, 30),
    end: at(19, 11, 30),
    reply: 'TENTATIVE',
    location: 'Room 2',
    people: EVERYONE
  },
  {
    uid: 'x-declined',
    title: 'Pricing review',
    start: at(20, 14),
    end: at(20, 15),
    reply: 'DECLINED'
  },
  {
    uid: 'x-cancelled',
    title: 'Town hall',
    start: at(20, 16),
    end: at(20, 17),
    status: 'CANCELLED'
  },
  { uid: 'x-hot', title: 'Contract call', start: at(18, 17, 30), end: at(18, 18, 30), hot: true }
]

/** 挤在一起的一周：周一到周三依次是同一时段 2、3、5 条，周四有长短混排、日程和事项同一时刻，
 *  周五是首尾相接的半小时日程，各种状态都有；周三的全天条目叠了五行。 */
const CROWD: Extra[] = [
  { uid: 'c-1', title: 'Standup', start: at(16, 9), end: at(16, 9, 30) },
  { uid: 'c-2', title: 'Data sync', start: at(16, 9, 30), end: at(16, 10) },
  { uid: 'c-3', title: 'Interview loop', start: at(16, 10), end: at(16, 11, 30), mine: true },
  { uid: 'c-4', title: 'Copy check', start: at(16, 10, 30), end: at(16, 11), reply: 'TENTATIVE' },
  { uid: 'c-5', title: 'Press brief', start: at(17, 10), end: at(17, 11), location: 'Room 5' },
  { uid: 'c-6', title: 'Partner call', start: at(17, 10, 15), end: at(17, 11), url: TEAMS_URL },
  { uid: 'c-7', title: '周报讨论', start: at(17, 10, 30), end: at(17, 11, 30) },
  { uid: 'c-8', title: 'Focus block', start: at(18, 11), end: at(18, 13), mine: true },
  { uid: 'c-9', title: 'Press brief', start: at(18, 11), end: at(18, 12), location: '三楼会议室' },
  { uid: 'c-10', title: 'Partner call', start: at(18, 11), end: at(18, 11, 30), url: TEAMS_URL },
  { uid: 'c-11', title: '预算对齐', start: at(18, 11), end: at(18, 12), hot: true },
  { uid: 'c-12', title: 'Support rota', start: at(18, 11, 30), end: at(18, 12, 30) },
  { uid: 'c-13', title: 'Focus block', start: at(19, 9), end: at(19, 13), mine: true },
  { uid: 'c-14', title: 'Standup', start: at(19, 9), end: at(19, 9, 15) },
  { uid: 'c-15', title: 'Copy check', start: at(19, 10), end: at(19, 10, 30) },
  { uid: 'c-16', title: 'Data sync', start: at(19, 11), end: at(19, 11, 30) },
  { uid: 'c-17', title: 'Interview loop', start: at(19, 14), end: at(19, 15) },
  { uid: 'c-18', title: 'Standup', start: at(20, 10), end: at(20, 10, 30), mine: true },
  { uid: 'c-19', title: '周报讨论', start: at(20, 10, 30), end: at(20, 11), url: TEAMS_URL },
  { uid: 'c-20', title: 'Copy check', start: at(20, 11), end: at(20, 11, 30), reply: 'TENTATIVE' },
  {
    uid: 'c-21',
    title: 'Partner call',
    start: at(20, 11, 30),
    end: at(20, 12),
    reply: 'NEEDS-ACTION'
  },
  { uid: 'c-22', title: 'Data sync', start: at(20, 12), end: at(20, 12, 30), reply: 'DECLINED' },
  { uid: 'c-23', title: 'Support rota', start: at(20, 12, 30), end: at(20, 13), hot: true },
  { uid: 'c-24', title: 'Design sprint', start: date(17), end: date(20), allDay: true },
  { uid: 'c-25', title: 'Partner visit', start: at(18, 13), end: at(20, 12), reply: 'TENTATIVE' },
  { uid: 'c-26', title: 'Release day', start: date(18), end: date(19), allDay: true, mine: true },
  { uid: 'c-27', title: 'Town hall', start: date(18), end: date(19), allDay: true },
  { uid: 'c-28', title: 'Vendor demo', start: date(18), end: date(20), allDay: true }
]

const person = (name: string, i: number): { email: string; name: string; response: string } => ({
  name,
  email: `${name.toLowerCase().replace(' ', '.')}@example.com`,
  response: ['ACCEPTED', 'TENTATIVE', 'DECLINED', 'NEEDS-ACTION'][i % 4]
})

const occurrence = (e: Extra, i: number): CalendarEventOccurrence => ({
  id: 9000 + i,
  ical_uid: `${e.uid}@example.com`,
  recurrence_id: null,
  sequence: 0,
  summary: e.title,
  occurrence_start_iso: e.start,
  occurrence_end_iso: e.end,
  is_recurrence_instance: Boolean(e.rrule),
  is_all_day: e.allDay ?? false,
  calendar_name: i % 3 ? 'Calendar' : 'Team',
  organizer: e.mine ? ME : HOST,
  attendees: (e.people ?? []).map(person),
  location: e.location ?? '',
  url: e.url ?? '',
  status: e.status ?? 'CONFIRMED',
  response_status: e.mine ? '' : (e.reply ?? 'ACCEPTED'),
  source: 'caldav',
  notion_page_id: null,
  related_email_internal_id: null
})

const detail = (e: Extra, i: number): CalendarEventDetail => {
  const occ = occurrence(e, i)
  return {
    ...occ,
    description: e.description ?? 'Agenda: review open items.',
    dtstart_iso: e.start,
    dtend_iso: e.end,
    rrule: e.rrule ?? '',
    exdates: [],
    rdates: [],
    ics_raw: ''
  }
}

const entry = (e: Extra, i: number): AgendaEntry => ({
  id: `mail:${e.uid}`,
  source: 'mail',
  hot: e.hot ?? false,
  title: e.title,
  startIso: e.start,
  endIso: e.end,
  allDay: e.allDay ?? false,
  multiDay: Date.parse(e.end) - Date.parse(e.start) > 86_400_000,
  eventId: 9000 + i,
  icalUid: `${e.uid}@example.com`,
  recurrenceId: null,
  calendarName: i % 3 ? 'Calendar' : 'Team'
})

const agentRun = (day: number): AgendaEntry => ({
  id: `agent:release_helper:${day}`,
  source: 'agent',
  hot: false,
  title: 'Release helper',
  startIso: at(day, 9),
  endIso: null,
  allDay: false,
  multiDay: false,
  agentId: 'release_helper'
})

const inWindow = (url: URL, start: string, end: string): boolean =>
  Date.parse(end) > Date.parse(url.searchParams.get('fromIso') ?? '') &&
  Date.parse(start) < Date.parse(url.searchParams.get('toIso') ?? '')

const EVENTS = '/api/calendar/events'
const AGENDA = '/api/calendar/agenda'

/** 给三月的日历加上各种状态的日程和 Agent 排程。在 open() 之前调。 */
export async function withBusyCalendar(page: Page): Promise<void> {
  await patch(page, EVENTS, (data: CalendarEventOccurrence[], url) => {
    data.push(
      ...EXTRAS.map(occurrence).filter((_, i) => inWindow(url, EXTRAS[i].start, EXTRAS[i].end))
    )
  })
  await patch(page, AGENDA, (data: AgendaEntry[], url) => {
    data.push(...EXTRAS.map(entry), ...[17, 18, 19, 20].map(agentRun))
    const kept = data
      .filter((e) =>
        inWindow(url, e.startIso, e.endIso ?? new Date(Date.parse(e.startIso) + 1).toISOString())
      )
      .sort((a, b) => Date.parse(a.startIso) - Date.parse(b.startIso))
    data.splice(0, data.length, ...kept)
  })
  await page.route(/\/api\/calendar\/events\/by-uid(\/source-email)?\?/, async (route) => {
    const url = new URL(route.request().url())
    const i = EXTRAS.findIndex((e) => `${e.uid}@example.com` === url.searchParams.get('uid'))
    if (i < 0 || route.request().method() !== 'GET') return route.fallback()
    const mail = url.pathname.endsWith('/source-email')
    const data = mail
      ? {
          ical_uid: `${EXTRAS[i].uid}@example.com`,
          internal_id: 1000,
          subject: 'Weekly sync notes',
          sender: HOST,
          sender_name: 'Ada Lin',
          date_received: '2026-03-16T09:00:00-07:00',
          mailbox: '收件箱',
          method: 'REQUEST',
          linked_email_count: 2
        }
      : detail(EXTRAS[i], i)
    return route.fulfill({
      json: { status: 'success', schema_version: 1, data, error: null, meta: {} }
    })
  })
}

const matterDue = (id: string, title: string, start: string): AgendaEntry => ({
  id: `matter:${id}`,
  source: 'matter',
  hot: false,
  title,
  startIso: start,
  endIso: null,
  allDay: false,
  multiDay: false,
  matterId: id
})

/** 只留挤在一起的那一周，见 CROWD。 */
export async function withCrowdedCalendar(page: Page): Promise<void> {
  const inView = (url: URL): number[] =>
    CROWD.map((_, i) => i).filter((i) => inWindow(url, CROWD[i].start, CROWD[i].end))
  await patch(page, EVENTS, (data: CalendarEventOccurrence[], url) => {
    data.splice(0, data.length, ...inView(url).map((i) => occurrence(CROWD[i], i)))
  })
  await patch(page, AGENDA, (data: AgendaEntry[], url) => {
    const kept = [
      ...inView(url).map((i) => entry(CROWD[i], i)),
      matterDue('MAT-1', 'Approve the cover image', at(19, 14)),
      { ...agentRun(19), startIso: at(19, 14) }
    ].sort((a, b) => Date.parse(a.startIso) - Date.parse(b.startIso))
    data.splice(0, data.length, ...kept)
  })
}

/** 这段时间一个日程都没有。 */
export async function withEmptyCalendar(page: Page): Promise<void> {
  for (const path of [EVENTS, AGENDA]) {
    await patch(page, path, (data: unknown[]) => void data.splice(0))
  }
}

/** 最近一次同步的结果；不调时后端没有同步记录，显示「尚未同步」。 */
export async function withSync(page: Page, lastError: string | null): Promise<void> {
  await patch(page, '/api/calendar/sync-status', (data: unknown[]) => {
    data.splice(0, data.length, {
      calendar_name: 'Calendar',
      ctag: 'sample-ctag',
      sync_token: null,
      last_full_sync_at_iso: '2026-03-18T17:00:00+00:00',
      last_incremental_sync_at_iso: '2026-03-18T17:30:00+00:00',
      last_error: lastError
    })
  })
}

/** 第一封邮件带一场会议的邀请。 */
export async function withInvite(page: Page): Promise<void> {
  await withBusyCalendar(page)
  const i = EXTRAS.findIndex((e) => e.uid === 'x-tentative')
  await page.route(/\/api\/calendar\/email-link\/1000$/, (route) =>
    route.fulfill({
      json: {
        status: 'success',
        schema_version: 1,
        data: {
          internal_id: 1000,
          ical_uid: 'x-tentative@example.com',
          method: 'REQUEST',
          recurrence_id: null,
          sequence: 0,
          is_recurring: false,
          in_calendar: true,
          event: detail(EXTRAS[i], i)
        },
        error: null,
        meta: {}
      }
    })
  )
}

/** 周期会议列表走桌面 IPC，网页接口没有；vite.config.ts 让它读这个全局变量。 */
export async function withRecurring(page: Page, items: RecurringInviteItem[]): Promise<void> {
  await page.addInitScript((rows) => {
    ;(window as unknown as { __uibRecurring: unknown }).__uibRecurring = rows
  }, items)
}

const series = (
  uid: string,
  subject: string,
  rrule: string,
  first: string,
  count: number
): RecurringInviteItem => ({
  ical_uid: uid,
  internal_id: 0,
  subject,
  organizer: HOST,
  rrule,
  notion_page_id: null,
  first_occurrence: first,
  last_occurrence: '2026-03-18T20:00:00+00:00',
  occurrence_count: count,
  date_received: null
})

export const RECURRING: RecurringInviteItem[] = [
  series('r1', 'Weekly planning', 'FREQ=WEEKLY;BYDAY=WE', '2026-01-07T20:00:00+00:00', 11),
  series('r2', '客户访谈', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', '2026-01-15T18:00:00+00:00', 5),
  series(
    'r3',
    'Metrics review',
    'FREQ=MONTHLY;BYDAY=3TH;BYSETPOS=1',
    '2026-01-15T23:00:00+00:00',
    3
  ),
  { ...series('', 'Offsite', '', '2026-02-03T17:00:00+00:00', 1), rrule: null, organizer: null }
]
