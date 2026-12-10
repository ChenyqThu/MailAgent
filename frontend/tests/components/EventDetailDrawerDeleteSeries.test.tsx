// @vitest-environment happy-dom
//
// 删除按 UID 删整个日历资源：周期会议的任意一场（含单独改过的例外场次）都会连同整个系列
// 一起删掉。按钮、悬停说明和撤销提示必须照实说「整个系列」，单次日程保持「删除」。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { eventRsvp, eventDelete, settingsGet } = vi.hoisted(() => ({
  eventRsvp: vi.fn(),
  eventDelete: vi.fn(),
  settingsGet: vi.fn()
}))

vi.mock('react-i18next', () => ({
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
  eventRsvp.mockReset().mockResolvedValue({})
  eventDelete.mockReset().mockResolvedValue({})
  settingsGet.mockReset().mockResolvedValue({ userEmail: 'me@example.test' })
})

import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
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

describe('EventDetailDrawer — 删除周期会议照实说「整个系列」', () => {
  test('单次日程：按钮写「删除」，撤销提示写「已删除「…」」', async () => {
    renderDrawer(() => {}, makeOccurrence(OWN))
    fireEvent.click(await enabledButton('删除'))
    expect(undoToast()?.title).toBe('已删除「{title}」')
    expect(undoToast()?.action?.kind).toBe('undo')
    expect(undoToast()?.ttlMs).toBe(8000)
  })

  test.each([
    ['展开出来的某一场', { is_recurrence_instance: true }],
    ['单独改过的例外场次', { recurrence_id: '2026-07-08T09:00:00+00:00' }]
  ])('%s：按钮写「删除整个系列」，撤销提示也说整个系列', async (_label, over) => {
    renderDrawer(() => {}, makeOccurrence({ ...OWN, ...over }))
    const btn = await enabledButton('删除整个系列')
    expect(btn.getAttribute('title')).toBe('删除这个周期会议的所有场次，{seconds} 秒内可撤销')
    fireEvent.click(btn)
    expect(undoToast()?.title).toBe('已删除整个系列「{title}」')
    // 撤销窗口内不发删除请求
    expect(eventDelete).not.toHaveBeenCalled()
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
  })
})
