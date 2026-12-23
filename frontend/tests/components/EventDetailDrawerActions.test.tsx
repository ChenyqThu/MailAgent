// @vitest-environment happy-dom
//
// 详情抽屉底部的操作按「现在最想做什么」排：马上要开的会先给「加入会议」，等你回复的先给回复
// 按钮，AI 两颗放最后一排；重复规则说人话，原文和 UID 收在「技术详情」里。用真实文案跑。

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
import { EventDetailDrawer } from '../../src/shared/components/calendar/EventDetailDrawer'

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

function renderDrawer(first: CalendarEventOccurrence): (next: CalendarEventOccurrence) => void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  qc.setQueryData(['settings'], { userEmail: ME })
  const ui = (o: CalendarEventOccurrence): React.ReactElement => (
    <QueryClientProvider client={qc}>
      <EventDetailDrawer occurrence={o} onClose={() => {}} />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(first))
  return (next) => rerender(ui(next))
}

const foot = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-testid="event-detail-foot"]')!
/** 底部按钮的文字，按从上到下的顺序。 */
const actions = (): string[] =>
  within(foot())
    .getAllByRole('button')
    .map((b) => b.textContent ?? '')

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

describe('底部操作的顺序', () => {
  test('平常：编辑 / 删除在前，AI 两颗在后', () => {
    renderDrawer(occ())
    expect(actions()).toEqual(['编辑', '删除', 'AI 跟进这场会', '会前准备', '技术详情'])
  })

  test.each([
    ['15 分钟后开始', 15, 60],
    ['正在开', -30, 30]
  ])('%s → 「加入会议」排第一，正文里不再重复一颗', (_name, from, to) => {
    renderDrawer(occ({ url: ZOOM, occurrence_start_iso: at(from), occurrence_end_iso: at(to) }))
    expect(actions()[0]).toBe('加入会议')
    expect(screen.getAllByRole('button', { name: '加入会议' })).toHaveLength(1)
  })

  test.each([
    ['还早', { occurrence_start_iso: at(16) }],
    ['已经结束', { occurrence_start_iso: at(-60), occurrence_end_iso: at(0) }],
    ['已取消', { occurrence_start_iso: at(5), status: 'CANCELLED' }],
    ['自己已拒绝', { occurrence_start_iso: at(5), response_status: 'DECLINED', organizer: BOSS }]
  ])('%s → 「加入会议」留在会议链接那一行', (_name, over) => {
    renderDrawer(occ({ url: ZOOM, ...over }))
    expect(actions()).not.toContain('加入会议')
    expect(screen.getAllByRole('button', { name: '加入会议' })).toHaveLength(1)
  })

  test('等你回复 → 回复按钮在 AI 按钮前面', () => {
    renderDrawer(occ({ organizer: BOSS, response_status: 'NEEDS-ACTION' }))
    expect(actions().slice(0, 3)).toEqual(['接受', '暂定', '拒绝'])
  })

  test('会已经开始 → 不再给「会前准备」', () => {
    renderDrawer(occ({ occurrence_start_iso: at(-1) }))
    expect(actions()).not.toContain('会前准备')
    expect(actions()).toContain('AI 跟进这场会')
  })
})

describe('发给 AI 的话', () => {
  test('用本地时间和界面语言，写上组织者', async () => {
    renderDrawer(occ({ organizer: BOSS }))
    fireEvent.click(screen.getByRole('button', { name: '会前准备' }))
    const zh = startChat.mock.calls[0][0] as string
    expect(zh).toContain(
      '「架构评审会」（时间：2026-12-10  12:00 → 13:00，组织者：boss@example.test）'
    )
    expect(zh).not.toMatch(/T\d\d:\d\d/)
    cleanup()
    await i18n.changeLanguage('en-US')
    renderDrawer(occ({ organizer: BOSS }))
    fireEvent.click(screen.getByRole('button', { name: 'Follow up with AI' }))
    expect(startChat.mock.calls[1][0]).toBe(
      'Using the calendar meeting "架构评审会" (2026-12-10  12:00 → 13:00, organized by boss@example.test) and related emails, summarize where things stand and suggest next steps.'
    )
  })

  test('全天日程写的是它自己那一天，不受时区影响', () => {
    renderDrawer(
      occ({
        is_all_day: true,
        occurrence_start_iso: '2026-12-25T00:00:00+00:00',
        occurrence_end_iso: '2026-12-26T00:00:00+00:00'
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'AI 跟进这场会' }))
    expect(startChat.mock.calls[0][0]).toContain('时间：2026-12-25 全天')
  })
})

describe('重复规则和技术详情', () => {
  test.each([
    ['FREQ=WEEKLY;BYDAY=MO,WE', '每周一、三'],
    ['FREQ=HOURLY;INTERVAL=6', '自定义重复']
  ])('%s 显示成「%s」，原文只在折叠区里', (rrule, text) => {
    detailState.data = { ical_uid: 'uid-1', rrule, description: '' }
    renderDrawer(occ({ is_recurrence_instance: true }))
    expect(screen.getByText(text)).toBeTruthy()
    const toggle = screen.getByRole('button', { name: '技术详情' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const region = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(region.textContent).toContain(rrule)
    expect(region.textContent).toContain('uid-1')
    expect(region.textContent).toContain('周期会议中的一场')
    expect(document.querySelector('[data-testid="event-detail-body"]')!.textContent).not.toContain(
      rrule
    )
  })
})

test('换到另一场：正文滚回顶部', () => {
  const show = renderDrawer(occ())
  const body = document.querySelector<HTMLElement>('[data-testid="event-detail-body"]')!
  body.scrollTop = 240
  show(occ({ id: 2, ical_uid: 'uid-2', summary: '下一场' }))
  expect(document.querySelector<HTMLElement>('[data-testid="event-detail-body"]')!.scrollTop).toBe(
    0
  )
})

test('连着快速换场：内容直接显示，不停在淡入的半路', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
  // 测试环境默认「减弱动态效果」，那样每次都不淡。
  const motion = vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  } as unknown as MediaQueryList)
  const show = renderDrawer(occ())
  const content = document.querySelector<HTMLElement>(
    '[data-testid="event-detail-body"]'
  )!.parentElement!
  clock.mockReturnValue(2000)
  show(occ({ id: 2, ical_uid: 'uid-2' }))
  expect(content.style.opacity).toBe('0')
  clock.mockReturnValue(2100)
  show(occ({ id: 3, ical_uid: 'uid-3' }))
  expect(content.style.opacity).toBe('1')
  clock.mockRestore()
  motion.mockRestore()
})
