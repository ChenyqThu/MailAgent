// @vitest-environment happy-dom
//
// 详情侧栏的内容：操作一行（临近开会时「加入会议」是主按钮）、时间和地点怎么写、我的回复只出现
// 一处；重复规则说人话，原文和 UID 收在「技术详情」里。用真实文案跑。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { detailState, startChat } = vi.hoisted(() => ({
  detailState: { data: null as Record<string, unknown> | null, isLoading: false },
  startChat: vi.fn()
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => detailState,
  useCalendarNames: () => ({ data: [], isLoading: false })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: async () => ({ userEmail: ME }) },
    calendar: { eventsList: async () => [], eventSourceEmail: async () => null }
  })
}))
vi.mock('@shared/state/ai-chat-panel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/shared/state/ai-chat-panel')>()),
  startChatWithPrompt: startChat
}))

import i18n from '../../src/shared/i18n'
import { EventDetailPanel } from '../../src/shared/components/calendar/EventDetailPanel'

const ME = 'me@example.test'
const BOSS = 'boss@example.test'
const ZOOM = 'https://zoom.us/j/123'
const NOW = new Date(2026, 11, 10, 10, 0).getTime()
const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString()

function occ(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 1,
    ical_uid: 'uid-1',
    recurrence_id: null,
    sequence: 0,
    summary: '架构评审会',
    occurrence_start_iso: at(120),
    occurrence_end_iso: at(180),
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    organizer: ME,
    attendees: [],
    location: '',
    url: '',
    status: 'CONFIRMED',
    response_status: 'ACCEPTED',
    source: 'caldav',
    notion_page_id: null,
    related_email_internal_id: null,
    ...over
  }
}

function renderPanel(
  first: CalendarEventOccurrence | null
): (next: CalendarEventOccurrence | null) => void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  qc.setQueryData(['settings'], { userEmail: ME })
  const ui = (o: CalendarEventOccurrence | null): React.ReactElement => (
    <QueryClientProvider client={qc}>
      <EventDetailPanel occurrence={o} onClose={() => {}} />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(first))
  return (next) => rerender(ui(next))
}

const row = (): HTMLElement => screen.getByTestId('event-detail-actions')
/** 操作那一行的按钮文字，按从左到右的顺序。 */
const actions = (): string[] =>
  within(row())
    .getAllByRole('button')
    .map((b) => b.textContent ?? '')
/** 主按钮（强调色）只给临近开会时的「加入会议」。 */
const isPrimary = (name: string): boolean =>
  screen.getByRole('button', { name }).className.includes('bg-coral')

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  await i18n.changeLanguage('zh-CN')
})
afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  startChat.mockReset()
  detailState.data = null
  await i18n.changeLanguage('zh-CN')
})

describe('操作那一行', () => {
  test('自己组织的：AI 两颗在前，编辑、删除在后', () => {
    renderPanel(occ())
    expect(actions()).toEqual(['会前准备', 'AI 跟进这场会', '编辑', '删除'])
  })

  test.each([
    ['15 分钟后开始', 15, 60],
    ['正在开', -30, 30]
  ])('%s → 「加入会议」排第一，是主按钮', (_name, from, to) => {
    renderPanel(occ({ url: ZOOM, occurrence_start_iso: at(from), occurrence_end_iso: at(to) }))
    expect(actions()[0]).toBe('加入会议')
    expect(isPrimary('加入会议')).toBe(true)
  })

  test.each([
    ['还早', { occurrence_start_iso: at(16) }],
    ['已经结束', { occurrence_start_iso: at(-60), occurrence_end_iso: at(0) }],
    ['已取消', { occurrence_start_iso: at(5), status: 'CANCELLED' }],
    ['自己已拒绝', { occurrence_start_iso: at(5), response_status: 'DECLINED', organizer: BOSS }]
  ])('%s → 「加入会议」是普通按钮', (_name, over) => {
    renderPanel(occ({ url: ZOOM, ...over }))
    expect(actions()[0]).toBe('加入会议')
    expect(isPrimary('加入会议')).toBe(false)
  })

  test('会已经开始 → 不再给「会前准备」', () => {
    renderPanel(occ({ occurrence_start_iso: at(-1) }))
    expect(actions()).not.toContain('会前准备')
    expect(actions()).toContain('AI 跟进这场会')
  })

  test('别人组织的：没有编辑和删除，只说一句由组织者修改；回复只出现一处', () => {
    renderPanel(occ({ organizer: BOSS, response_status: 'ACCEPTED' }))
    expect(actions()).toEqual(['会前准备', 'AI 跟进这场会'])
    expect(screen.getByText('只能由组织者修改')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull()
    expect(screen.getAllByText(/我的回复/)).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '接受' })).toHaveLength(1)
  })
})

describe('时间和地点', () => {
  const time = (over: Partial<CalendarEventOccurrence>): string => {
    renderPanel(occ(over))
    const text = screen.getByTestId('event-detail-body').textContent!
    return text.slice(0, text.indexOf('日历日历'))
  }

  test.each([
    [
      '当天',
      { occurrence_start_iso: at(120), occurrence_end_iso: at(150) },
      '时间12 月 10 日 周四 12:00 – 12:30'
    ],
    [
      '跨天写两头',
      { occurrence_start_iso: at(13 * 60), occurrence_end_iso: at(15 * 60) },
      '时间12 月 10 日 周四 23:00 – 12 月 11 日 周五 01:00'
    ],
    [
      '全天，不受时区影响',
      {
        is_all_day: true,
        occurrence_start_iso: '2026-12-25T00:00:00+00:00',
        occurrence_end_iso: '2026-12-26T00:00:00+00:00'
      },
      '时间12 月 25 日 周五 全天'
    ],
    [
      '不是今年才带年份',
      {
        occurrence_start_iso: new Date(2027, 0, 4, 9, 0).toISOString(),
        occurrence_end_iso: new Date(2027, 0, 4, 9, 30).toISOString()
      },
      '时间2027 年 1 月 4 日 周一 09:00 – 09:30'
    ]
  ])('%s', (_name, over, text) => {
    expect(time(over)).toBe(text)
  })

  test('地点是会议链接 → 写「Teams 会议」，网址只在技术详情里', () => {
    const url = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0'
    renderPanel(occ({ location: url }))
    const body = screen.getByTestId('event-detail-body')
    expect(body.textContent).toContain('地点Teams 会议')
    const links = body.querySelectorAll(`a[href="${url}"]`)
    expect(links).toHaveLength(1)
    const toggle = screen.getByRole('button', { name: '技术详情' })
    expect(
      document.getElementById(toggle.getAttribute('aria-controls')!)!.contains(links[0]!)
    ).toBe(true)
  })
})

describe('发给 AI 的话', () => {
  test('用本地时间和界面语言，写上组织者', async () => {
    renderPanel(occ({ organizer: BOSS }))
    fireEvent.click(screen.getByRole('button', { name: '会前准备' }))
    const zh = startChat.mock.calls[0][0] as string
    expect(zh).toContain(
      '「架构评审会」（时间：12 月 10 日 周四 12:00 – 13:00，组织者：boss@example.test）'
    )
    expect(zh).not.toMatch(/T\d\d:\d\d/)
    cleanup()
    await i18n.changeLanguage('en-US')
    renderPanel(occ({ organizer: BOSS }))
    fireEvent.click(screen.getByRole('button', { name: 'Follow up with AI' }))
    expect(startChat.mock.calls[1][0]).toBe(
      'Using the calendar meeting "架构评审会" (Thu, Dec 10 12:00 – 13:00, organized by boss@example.test) and related emails, summarize where things stand and suggest next steps.'
    )
  })

  test('全天日程写的是它自己那一天，不受时区影响', () => {
    renderPanel(
      occ({
        is_all_day: true,
        occurrence_start_iso: '2026-12-25T00:00:00+00:00',
        occurrence_end_iso: '2026-12-26T00:00:00+00:00'
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'AI 跟进这场会' }))
    expect(startChat.mock.calls[0][0]).toContain('时间：12 月 25 日 周五 全天')
  })
})

describe('重复规则和技术详情', () => {
  test.each([
    ['FREQ=WEEKLY;BYDAY=MO,WE', '每周一、三'],
    ['FREQ=HOURLY;INTERVAL=6', '自定义重复']
  ])('%s 显示成「%s」，原文只在折叠区里', (rrule, text) => {
    detailState.data = { ical_uid: 'uid-1', rrule, description: '' }
    renderPanel(occ({ is_recurrence_instance: true }))
    expect(screen.getByText(text)).toBeTruthy()
    const toggle = screen.getByRole('button', { name: '技术详情' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const region = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(region.textContent).toContain(rrule)
    expect(region.textContent).toContain('uid-1')
    expect(region.textContent).toContain('周期会议中的一场')
    const body = screen.getByTestId('event-detail-body').textContent!
    expect(body.replace(region.textContent!, '')).not.toContain(rrule)
  })
})

test('换到另一场：正文滚回顶部', () => {
  const show = renderPanel(occ())
  const body = document.querySelector<HTMLElement>('[data-testid="event-detail-body"]')!
  body.scrollTop = 240
  show(occ({ id: 2, ical_uid: 'uid-2', summary: '下一场' }))
  expect(document.querySelector<HTMLElement>('[data-testid="event-detail-body"]')!.scrollTop).toBe(
    0
  )
})

test('用鼠标点开时淡入，换到另一场直接换内容；按键打开不淡', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
  // 测试环境默认「减弱动态效果」，那样每次都不淡。
  const motion = vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  } as unknown as MediaQueryList)
  const content = (): HTMLElement => screen.getByTestId('event-detail-body').parentElement!
  const show = renderPanel(null)
  fireEvent.pointerDown(document.body)
  show(occ())
  expect(content().style.opacity).toBe('0')
  show(occ({ id: 2, ical_uid: 'uid-2' }))
  expect(content().style.opacity).toBe('')
  show(null)
  fireEvent.keyDown(document.body, { key: 'Enter' })
  show(occ())
  expect(content().style.opacity).toBe('')
  clock.mockRestore()
  motion.mockRestore()
})
