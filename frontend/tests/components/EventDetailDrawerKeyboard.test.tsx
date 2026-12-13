// @vitest-environment happy-dom
//
// 详情抽屉的键盘操作：打开后焦点在标题上，⌘E 编辑、⌫ 删除、Y / U / X 回复，关掉后焦点回到日历
// 里选中的日程；J / K 换场时不闪上一场的详情。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { detailState, eventRsvp, settingsGet } = vi.hoisted(() => ({
  detailState: { data: null as Record<string, unknown> | null, isLoading: false },
  eventRsvp: vi.fn(),
  settingsGet: vi.fn()
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown) => (typeof dflt === 'string' ? dflt : _k)
  })
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => detailState,
  useCalendarNames: () => ({ data: [], isLoading: false })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: settingsGet },
    calendar: { eventRsvp, eventDelete: vi.fn(), eventCreate: vi.fn(), eventUpdate: vi.fn() }
  })
}))

import { EventDetailDrawer } from '../../src/shared/components/calendar/EventDetailDrawer'
import { __resetPendingRsvps } from '../../src/shared/components/calendar/hooks/useEventRsvp'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { usesCommandKey } from '../../src/shared/lib/formatShortcut'
import { useComposeNewStore } from '../../src/shared/state/compose-new'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

const ME = 'me@example.test'

function makeOccurrence(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 1,
    ical_uid: 'uid-1',
    recurrence_id: null,
    sequence: 0,
    summary: '架构评审会',
    occurrence_start_iso: '2026-07-01T09:00:00+00:00',
    occurrence_end_iso: '2026-07-01T10:00:00+00:00',
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    organizer: ME,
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
  first: CalendarEventOccurrence,
  getReturnFocus?: () => HTMLElement | null
): (next: CalendarEventOccurrence | null) => void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  qc.setQueryData(['settings'], { userEmail: ME })
  const ui = (occ: CalendarEventOccurrence | null): React.ReactElement => (
    <QueryClientProvider client={qc}>
      <EventDetailDrawer occurrence={occ} onClose={() => {}} getReturnFocus={getReturnFocus} />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(first))
  return (next) => rerender(ui(next))
}

const press = (key: string): void =>
  void fireEvent.keyDown(document.activeElement ?? document.body, { key })
const pressEdit = (): void =>
  void fireEvent.keyDown(document.activeElement ?? document.body, {
    key: 'e',
    ...(usesCommandKey() ? { metaKey: true } : { ctrlKey: true })
  })
const titles = (): string[] => useToastStore.getState().items.map((item) => item.title)
const ready = (name: string): Promise<void> =>
  waitFor(() => expect(screen.getByRole('button', { name })).toHaveProperty('disabled', false))

beforeEach(() => {
  settingsGet.mockResolvedValue({ userEmail: ME })
  eventRsvp.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  __resetDeferredCommits()
  __resetPendingRsvps()
  __resetToastStore()
  useComposeNewStore.setState({ open: false })
  detailState.data = null
  detailState.isLoading = false
})

describe('组织者', () => {
  test('打开后焦点在标题上；⌘E 打开编辑，编辑期间 ⌫ 不会删掉日程', async () => {
    renderDrawer(makeOccurrence())
    await ready('编辑')
    await waitFor(() => expect(document.activeElement?.textContent).toBe('架构评审会'))
    pressEdit()
    expect(await screen.findByText('编辑日程')).toBeTruthy()
    press('Backspace')
    expect(titles()).toEqual([])
  })

  test('⌫ 删除，走同一条可撤销的路', async () => {
    renderDrawer(makeOccurrence())
    await ready('删除')
    press('Backspace')
    expect(titles()).toEqual(['已删除「{title}」'])
  })

  test('周期会议按 ⌫ 先问范围', async () => {
    renderDrawer(makeOccurrence({ is_recurrence_instance: true }))
    await ready('删除…')
    press('Backspace')
    expect(await screen.findByRole('button', { name: '删除 {date} 这一场' })).toBeTruthy()
    expect(titles()).toEqual([])
  })

  test('写新邮件的浮窗打开时，⌘E 和 ⌫ 不归日历', async () => {
    renderDrawer(makeOccurrence())
    await ready('编辑')
    act(() => useComposeNewStore.setState({ open: true }))
    pressEdit()
    press('Backspace')
    expect(screen.queryByText('编辑日程')).toBeNull()
    expect(titles()).toEqual([])
  })

  test('还看不出是不是周期会议 → 编辑置灰，⌘E 也不开', async () => {
    renderDrawer(makeOccurrence({ status: '' }))
    await ready('删除')
    expect(screen.getByRole('button', { name: '编辑' }).getAttribute('aria-disabled')).toBe('true')
    pressEdit()
    expect(screen.queryByText('编辑日程')).toBeNull()
  })
})

describe('与会者', () => {
  test.each([
    ['y', '接受'],
    ['u', '暂定'],
    ['x', '拒绝']
  ])('%s = %s；编辑和删除的键不起作用', async (key, name) => {
    renderDrawer(makeOccurrence({ organizer: 'boss@example.test' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name }).getAttribute('aria-keyshortcuts')?.toUpperCase()
      ).toBe(key.toUpperCase())
    )
    pressEdit()
    press('Backspace')
    expect(titles()).toEqual([])
    press(key)
    expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true')
    expect(titles()).toEqual(['{state}「{title}」'])
  })
})

describe('换场和关闭', () => {
  test('换到下一场：详情还是上一场的时候不显示它的描述和规则', async () => {
    detailState.data = { ical_uid: 'uid-1', rrule: 'FREQ=DAILY', description: '上一场的议程' }
    const show = renderDrawer(makeOccurrence())
    expect(await screen.findByText('上一场的议程')).toBeTruthy()
    show(makeOccurrence({ id: 2, ical_uid: 'uid-2', summary: '下一场' }))
    expect(screen.getByText('下一场')).toBeTruthy()
    expect(screen.queryByText('上一场的议程')).toBeNull()
    expect(screen.queryByText('FREQ=DAILY')).toBeNull()
  })

  test('关掉后焦点回到日历里选中的日程', async () => {
    const block = document.createElement('button')
    document.body.append(block)
    const show = renderDrawer(makeOccurrence(), () => block)
    await waitFor(() => expect(document.activeElement?.textContent).toBe('架构评审会'))
    show(null)
    await waitFor(() => expect(document.activeElement).toBe(block))
  })
})
