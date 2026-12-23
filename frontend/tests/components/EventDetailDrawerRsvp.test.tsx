// @vitest-environment happy-dom
//
// 回复会议邀请：点了立即生效，8 秒后才把回复发给组织者，期间可以撤销；改主意只发最后一次。
// 周期会议默认只回复这一场，可以切到整个系列。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { eventRsvp, eventDelete, settingsGet } = vi.hoisted(() => ({
  eventRsvp: vi.fn(),
  eventDelete: vi.fn(),
  settingsGet: vi.fn()
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  // 组件用 t(key, defaultString[, opts]) — identity mock 返回 defaultString,
  // 测试按默认中文文案定位 (忽略插值).
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown) => (typeof dflt === 'string' ? dflt : _k)
  })
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn()
}))

// 避开 useCalendarEvent/Names 的 useQuery 异步: detail 直接返回稳定引用.
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => ({ data: null, isLoading: false }),
  useCalendarNames: () => ({ data: [], isLoading: false })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: settingsGet },
    calendar: { eventRsvp, eventDelete, eventCreate: vi.fn(), eventUpdate: vi.fn() }
  })
}))

import { EventDetailDrawer } from '../../src/shared/components/calendar/EventDetailDrawer'
import { __resetPendingRsvps } from '../../src/shared/components/calendar/hooks/useEventRsvp'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { __resetToastStore, undoLatestToast, useToastStore } from '../../src/shared/state/toast'

function makeOccurrence(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 1,
    ical_uid: 'uid-rsvp-1',
    recurrence_id: null,
    sequence: 0,
    summary: '架构评审会',
    occurrence_start_iso: '2026-07-01T09:00:00+00:00',
    occurrence_end_iso: '2026-07-01T10:00:00+00:00',
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    // organizer ≠ userEmail → attendee 分支 (RSVP 三键可见)
    organizer: 'boss@example.test',
    attendees: [],
    location: '',
    url: '',
    status: 'CONFIRMED',
    response_status: 'NEEDS-ACTION',
    source: 'caldav',
    notion_page_id: null,
    related_email_internal_id: null,
    ...over
  }
}

function renderDrawer(
  onClose: () => void = () => {},
  occurrence: CalendarEventOccurrence = makeOccurrence()
): { container: HTMLElement } {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  })
  return render(
    <QueryClientProvider client={qc}>
      <EventDetailDrawer occurrence={occurrence} onClose={onClose} />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  eventRsvp.mockResolvedValue({})
  settingsGet.mockResolvedValue({ userEmail: 'me@example.test' })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  __resetDeferredCommits()
  __resetPendingRsvps()
  __resetToastStore()
  eventRsvp.mockReset().mockResolvedValue({})
  eventDelete.mockReset().mockResolvedValue({})
  settingsGet.mockReset().mockResolvedValue({ userEmail: 'me@example.test' })
})

const pressed = (name: string): string | null =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed')
const click = (name: string): void => void fireEvent.click(screen.getByRole('button', { name }))
const titles = (): string[] => useToastStore.getState().items.map((item) => item.title)
const wait = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

describe('EventDetailDrawer — 回复邀请', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test('点「接受」：按钮立即选中，8 秒内不发请求，到点才发', async () => {
    renderDrawer()
    click('接受')
    expect(pressed('接受')).toBe('true')
    const checked = ['接受', '暂定', '拒绝'].filter(
      (name) => screen.getByRole('button', { name }).querySelector('svg') !== null
    )
    expect(checked).toEqual(['接受'])
    expect(titles()).toEqual(['{state}「{title}」'])
    await wait(7_999)
    expect(eventRsvp).not.toHaveBeenCalled()
    await wait(1)
    expect(eventRsvp).toHaveBeenCalledTimes(1)
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({
      icalUid: 'uid-rsvp-1',
      response: 'accept',
      scope: 'series'
    })
    expect(titles()).toContain('已接受邀请，回复已发给组织者')
    expect(pressed('接受')).toBe('true')
  })

  test('8 秒内撤销（⌘Z 同一路径）：回到原来的状态，什么都没发', async () => {
    renderDrawer()
    click('拒绝')
    expect(pressed('拒绝')).toBe('true')
    act(() => void undoLatestToast())
    expect(pressed('拒绝')).toBe('false')
    expect(titles()).toEqual(['已撤销回复，没有发给组织者'])
    await wait(60_000)
    expect(eventRsvp).not.toHaveBeenCalled()
  })

  test('窗口内改口：只剩一条提示，只发最后一次', async () => {
    renderDrawer()
    click('接受')
    click('拒绝')
    expect(pressed('拒绝')).toBe('true')
    expect(pressed('接受')).toBe('false')
    expect(titles()).toHaveLength(1)
    await wait(8_000)
    expect(eventRsvp.mock.calls.map(([opts]) => opts.response)).toEqual(['decline'])
  })

  test('改口又点回原来的状态：等于撤销，不发请求', async () => {
    // 日历会把待发的回复合进传下来的行里，抽屉拿到的 response_status 已经是新值
    const accepted = makeOccurrence({ response_status: 'ACCEPTED' })
    const qc = new QueryClient()
    const ui = (occ: CalendarEventOccurrence): React.ReactElement => (
      <QueryClientProvider client={qc}>
        <EventDetailDrawer occurrence={occ} onClose={() => {}} />
      </QueryClientProvider>
    )
    const { rerender } = render(ui(accepted))
    click('拒绝')
    rerender(ui({ ...accepted, response_status: 'DECLINED' }))
    click('接受')
    expect(titles()).toEqual(['已撤销回复，没有发给组织者'])
    await wait(60_000)
    expect(eventRsvp).not.toHaveBeenCalled()
  })

  test('再点一次已经选中的状态：不重复发', async () => {
    renderDrawer(() => {}, makeOccurrence({ response_status: 'ACCEPTED' }))
    click('接受')
    expect(titles()).toEqual([])
  })

  test('发送失败：状态放回，提示说明原因，重试直接再发', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventRsvp.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'E_CALDAV' }))
    renderDrawer()
    click('接受')
    await wait(8_000)
    expect(pressed('接受')).toBe('false')
    const toast = useToastStore.getState().items[0]
    expect([toast.variant, toast.title]).toEqual(['error', '没能把回复发给组织者：{cause}'])
    act(() => useToastStore.getState().runAction(toast.id))
    await wait(0)
    expect(eventRsvp).toHaveBeenCalledTimes(2)
    expect(pressed('接受')).toBe('true')
  })

  test('失败后改点别的、又点重试：只发重试的那个，待发的作废', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventRsvp.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'E_UPSTREAM' }))
    renderDrawer()
    click('接受')
    await wait(8_000)
    const failed = useToastStore.getState().items[0]
    click('拒绝')
    act(() => useToastStore.getState().runAction(failed.id))
    await wait(20_000)
    expect(eventRsvp.mock.calls.map(([opts]) => opts.response)).toEqual(['accept', 'accept'])
    expect(pressed('接受')).toBe('true')
  })

  test('周期会议默认只回复这一场，带上它的原始起点', async () => {
    renderDrawer(() => {}, makeOccurrence({ is_recurrence_instance: true }))
    click('接受')
    expect(titles()).toEqual(['{state}「{title}」（仅这一场）'])
    await wait(8_000)
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({
      response: 'accept',
      scope: 'this',
      recurrenceId: '2026-07-01T09:00:00+00:00'
    })
  })

  test('切到「整个系列」：按整个系列回复，同一个会议待发的单场回复作废', async () => {
    renderDrawer(() => {}, makeOccurrence({ is_recurrence_instance: true }))
    click('接受')
    fireEvent.click(screen.getByRole('tab', { name: '整个系列' }))
    click('拒绝')
    expect(titles()).toEqual(['{state}「{title}」（整个系列）'])
    await wait(8_000)
    expect(eventRsvp).toHaveBeenCalledTimes(1)
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({ response: 'decline', scope: 'series' })
    expect(eventRsvp.mock.calls[0][0].recurrenceId).toBeUndefined()
  })
})

// task 07-15 问题2 — RSVP 门控三态 (canRsvpFor 单源): 空 organizer 按 owner
// 渲染 (自建事件经 Exchange 回读 organizer 为空的形态), organizer=自己 owner,
// organizer=他人才有 RSVP 三键。
describe('EventDetailDrawer — RSVP 门控 (空/自身 organizer)', () => {
  /** 标题上面写的身份。 */
  const roleText = (): string | null | undefined =>
    screen.getByRole('heading', { level: 2 }).previousElementSibling?.textContent

  test('organizer 为空 → 按 owner 渲染: 没有回复三键, 编辑/删除可用', async () => {
    renderDrawer(() => {}, makeOccurrence({ organizer: '' }))
    await screen.findByRole('heading', { level: 2 })
    expect(roleText()).toBe('组织者')
    expect(screen.queryByRole('button', { name: '接受' })).toBeNull()
    const edit = screen.getByRole('button', { name: '编辑' }) as HTMLButtonElement
    const del = screen.getByRole('button', { name: '删除' }) as HTMLButtonElement
    expect(edit.disabled).toBe(false)
    expect(del.disabled).toBe(false)
  })

  test('organizer = 自己 → owner, 无 RSVP 三键', async () => {
    renderDrawer(() => {}, makeOccurrence({ organizer: 'mailto:ME@example.test' }))
    // settings 异步返回 me@example.test 后翻 owner (未加载完的瞬时 attendee 态豁免)
    await waitFor(() => expect(screen.queryByRole('button', { name: '接受' })).toBeNull())
    expect(roleText()).toBe('组织者')
  })

  test('organizer = 他人 → attendee, RSVP 三键在 (行为不变红线)', async () => {
    renderDrawer() // 默认 fixture organizer=boss@example.test
    for (const name of ['接受', '暂定', '拒绝']) {
      expect(await screen.findByRole('button', { name })).toBeTruthy()
    }
    expect(roleText()).toBe('与会者')
  })
})
