// @vitest-environment happy-dom
//
// 删除日程：单次日程点了就删；周期会议的任意一场（含单独改过的例外场次）先问范围，按钮、
// 提示和请求都要跟选的范围一致。撤销窗口内不发请求，失败时放回并能重试。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { eventRsvp, eventDelete, settingsGet, syncTrigger } = vi.hoisted(() => ({
  syncTrigger: vi.fn(),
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
    calendar: { eventRsvp, eventDelete, syncTrigger, eventCreate: vi.fn(), eventUpdate: vi.fn() }
  })
}))

import { EventDetailDrawer } from '../../src/shared/components/calendar/EventDetailDrawer'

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
): { container: HTMLElement; unmount: () => void } {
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

afterEach(() => {
  cleanup()
  syncTrigger.mockReset().mockResolvedValue({})
  eventRsvp.mockReset().mockResolvedValue({})
  eventDelete.mockReset().mockResolvedValue({})
  settingsGet.mockReset().mockResolvedValue({ userEmail: 'me@example.test' })
})

import { __resetDeferredCommits, useDeferredHidden } from '../../src/shared/lib/deferredCommit'
import { CALENDAR_HIDE_SCOPE } from '../../src/shared/components/calendar/lib/pendingWrites'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

beforeEach(() => {
  settingsGet.mockResolvedValue({ userEmail: 'me@example.test' })
})
afterEach(() => {
  __resetDeferredCommits()
  __resetToastStore()
})

const undoToast = (): ReturnType<typeof useToastStore.getState>['items'][number] | undefined =>
  useToastStore.getState().items[0]

// organizer = 自己 → owner 分支（编辑 / 删除可用）
const OWN = { organizer: 'me@example.test' }

/** 用户邮箱到达前抽屉先按参会人渲染（编辑 / 删除禁用），等组织者视图出来再取按钮。 */
async function enabledButton(name: string): Promise<HTMLElement> {
  await waitFor(() =>
    expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(false)
  )
  return screen.getByRole('button', { name })
}

const ORIGIN = '2026-07-08T09:00:00+00:00'

/** 日历视图现在要藏起来的条目。 */
const hiddenIds = (): string[] => [
  ...renderHook(() => useDeferredHidden(CALENDAR_HIDE_SCOPE)).result.current
]

describe('EventDetailDrawer — 删除日程', () => {
  test('单次日程：按钮写「删除」，不问范围，撤销提示写「已删除「…」」', async () => {
    renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    expect(undoToast()?.title).toBe('已删除「{title}」')
    expect(undoToast()?.action?.kind).toBe('undo')
    expect(undoToast()?.ttlMs).toBe(8000)
    // 日历上立即消失，不等 8 秒
    expect(hiddenIds()).toHaveLength(1)
  })

  test.each([
    ['删除 {date} 这一场', '已删除「{title}」中的这一场', 'this', ORIGIN],
    ['删除这一场及以后', '已删除「{title}」这一场及以后的场次', 'future', ORIGIN],
    ['删除整个系列', '已删除整个系列「{title}」', 'series', undefined]
  ])('周期会议选「%s」：提示和请求都按这个范围', async (label, toastTitle, scope, recurrenceId) => {
    const onClose = vi.fn()
    // 单独改过时间的一场：请求里要带原始起点，不是现在的时间
    renderDrawer(onClose, makeOccurrence({ ...OWN, recurrence_id: ORIGIN }))
    fireEvent.click(await enabledButton('删除…'))
    expect(undoToast()).toBeUndefined()
    fireEvent.click(await screen.findByRole('button', { name: label }))
    expect(undoToast()?.title).toBe(toastTitle)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(hiddenIds()).toHaveLength(1)
    expect(eventDelete).not.toHaveBeenCalled()
    useToastStore.getState().dismiss(undoToast()!.id)
    await waitFor(() => expect(eventDelete).toHaveBeenCalledTimes(1))
    expect(eventDelete.mock.calls[0][0]).toEqual({
      icalUid: 'uid-rsvp-1',
      scope,
      ...(recurrenceId ? { recurrenceId } : {})
    })
  })

  test('RRULE 展开的一场：原始起点就是它自己的开始时间', async () => {
    renderDrawer(() => {}, makeOccurrence({ ...OWN, is_recurrence_instance: true }))
    fireEvent.click(await enabledButton('删除…'))
    fireEvent.click(await screen.findByRole('button', { name: '删除 {date} 这一场' }))
    useToastStore.getState().dismiss(undoToast()!.id)
    await waitFor(() =>
      expect(eventDelete).toHaveBeenCalledWith({
        icalUid: 'uid-rsvp-1',
        scope: 'this',
        recurrenceId: '2026-07-01T09:00:00+00:00'
      })
    )
  })

  test('范围对话框按 Esc：只关对话框，抽屉不动，什么都没删', async () => {
    const onClose = vi.fn()
    renderDrawer(onClose, makeOccurrence({ ...OWN, is_recurrence_instance: true }))
    fireEvent.click(await enabledButton('删除…'))
    fireEvent.keyDown(await screen.findByRole('button', { name: '删除 {date} 这一场' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('button', { name: '删除 {date} 这一场' })).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(undoToast()).toBeUndefined()
  })

  test('删除失败：放回日历，说明原因，点「重试」直接再发一次', async () => {
    eventDelete.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'E_CALDAV' }))
    renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    useToastStore.getState().dismiss(undoToast()!.id)
    await waitFor(() => expect(undoToast()?.variant).toBe('error'))
    expect(undoToast()?.title).toBe('没能删除「{title}」：{cause}')
    expect(hiddenIds()).toEqual([])
    useToastStore.getState().runAction(undoToast()!.id)
    await waitFor(() => expect(eventDelete).toHaveBeenCalledTimes(2))
  })

  test('服务端已经没有这场会：当作删成，触发一次同步，不报错', async () => {
    eventDelete.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'E_NOT_FOUND' }))
    renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    useToastStore.getState().dismiss(undoToast()!.id)
    await waitFor(() =>
      expect(syncTrigger).toHaveBeenCalledWith({ full: true, calendarName: '日历' })
    )
    expect(useToastStore.getState().items.filter((i) => i.variant === 'error')).toEqual([])
  })

  test('删成之后今日页也重新取数，页首不再提这场会', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    useToastStore.getState().dismiss(undoToast()!.id)
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['today'] }))
    invalidate.mockRestore()
  })

  test('关掉撤销提示（×）= 接受删除，立即发请求；抽屉已卸载也照样提交', async () => {
    const { unmount } = renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    unmount()
    expect(eventDelete).not.toHaveBeenCalled()
    useToastStore.getState().dismiss(undoToast()!.id)
    await waitFor(() => expect(eventDelete).toHaveBeenCalledWith({ icalUid: 'uid-rsvp-1' }))
  })

  test('撤销 → 删除请求从未发出，并提示「已撤销删除」', async () => {
    renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    useToastStore.getState().runAction(undoToast()!.id)
    expect(useToastStore.getState().items.map((item) => item.title)).toEqual(['已撤销删除'])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(eventDelete).not.toHaveBeenCalled()
    expect(hiddenIds()).toEqual([])
  })
})
