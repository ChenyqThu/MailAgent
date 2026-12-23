// @vitest-environment happy-dom
//
// 新建日程表单从哪里打开都是同一个（openNewEvent），能带上标题、与会者、描述和地点；
// 改过内容后关掉不丢：存成草稿，提示里能「继续编辑」（不是撤销），下次打开同一个目标时可以恢复；
// 改过内容时点遮罩不关；保存成功后草稿清掉。日历写入全部打桩。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { eventCreate, eventUpdate, stableDetail } = vi.hoisted(() => ({
  eventCreate: vi.fn(),
  eventUpdate: vi.fn(),
  stableDetail: { rrule: '', description: '', attendees: [] } as Record<string, unknown>
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    i18n: { language: 'zh-CN' },
    t: (_k: string, dflt?: unknown, vars?: Record<string, unknown>) => {
      let s = typeof dflt === 'string' ? dflt : _k
      for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll(`{${k}}`, String(v))
      return s
    }
  })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { eventCreate, eventUpdate, syncTrigger: vi.fn() } })
}))
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => ({ data: stableDetail, isLoading: false }),
  useCalendarNames: () => ({ data: ['日历'], isLoading: false })
}))

import { EventFormModal } from '../../src/shared/components/calendar/EventFormModal'
import { NewEventHost } from '../../src/shared/components/calendar/NewEventHost'
import { __resetEventDrafts } from '../../src/shared/components/calendar/lib/eventFormDrafts'
import { __resetDeferredCommits, flushDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { closeNewEvent, openNewEvent, useNewEventStore } from '../../src/shared/state/new-event'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

const qc = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })

function renderHost(): void {
  render(
    <QueryClientProvider client={qc()}>
      <NewEventHost />
    </QueryClientProvider>
  )
}

const title = (): HTMLInputElement => document.querySelector<HTMLInputElement>('#ef-title')!
const type = (el: HTMLElement, value: string): void =>
  void fireEvent.change(el, { target: { value } })
const lastToast = () => useToastStore.getState().items.at(-1)
const isOpen = (): boolean => useNewEventStore.getState().request !== null

afterEach(() => {
  cleanup()
  act(() => closeNewEvent())
  __resetEventDrafts()
  __resetDeferredCommits()
  __resetToastStore()
  eventCreate.mockReset()
  eventUpdate.mockReset()
})

describe('从别处带内容新建', () => {
  test('标题、与会者、描述、地点都填进表单，用户确认后才创建', async () => {
    renderHost()
    act(() =>
      openNewEvent({
        summary: '季度复盘',
        attendees: [{ email: 'zhang@example.test', name: '张三' }],
        description: '相关邮件：「季度复盘」',
        location: '3 楼会议室'
      })
    )
    expect(title().value).toBe('季度复盘')
    expect(screen.getByText(/zhang@example.test|张三/)).toBeTruthy()
    expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(
      '相关邮件：「季度复盘」'
    )
    expect(screen.getByDisplayValue('3 楼会议室')).toBeTruthy()
    expect(eventCreate).not.toHaveBeenCalled()
    eventCreate.mockResolvedValue({})
    // 带与会者：撤销窗口结束才真正创建。
    fireEvent.click(screen.getByRole('button', { name: '创建并邀请 1 人' }))
    expect(eventCreate).not.toHaveBeenCalled()
    act(() => flushDeferredCommits())
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
    expect(eventCreate.mock.calls[0]![0]).toMatchObject({
      summary: '季度复盘',
      attendees: [{ email: 'zhang@example.test', name: '张三' }],
      description: '相关邮件：「季度复盘」',
      location: '3 楼会议室'
    })
  })
})

describe('表单已经开着', () => {
  test('再从别处新建（如 ⌘K）：不冲掉正在写的内容', () => {
    renderHost()
    act(() => openNewEvent())
    type(title(), '周会')
    act(() => openNewEvent({ summary: '评审' }))
    expect(title().value).toBe('周会')
  })
})

describe('没保存就关掉', () => {
  test('取消：收起成草稿，提示里「继续编辑」直接接着写', () => {
    renderHost()
    act(() => openNewEvent())
    type(title(), '周会')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(isOpen()).toBe(false)
    const toast = lastToast()!
    expect(toast.title).toBe('已收起未保存的日程「周会」')
    expect(toast.action?.label).toBe('继续编辑')
    expect(toast.action?.kind).toBeUndefined()
    act(() => toast.action!.onClick())
    expect(isOpen()).toBe(true)
    expect(title().value).toBe('周会')
    expect(screen.queryByText('恢复上次没保存的内容')).toBeNull()
  })

  test('下次再新建：顶部提示能恢复，也能丢弃', () => {
    renderHost()
    act(() => openNewEvent())
    type(title(), '周会')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(isOpen()).toBe(false)
    act(() => openNewEvent())
    expect(title().value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: '恢复上次没保存的内容' }))
    expect(title().value).toBe('周会')

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    act(() => openNewEvent())
    fireEvent.click(screen.getByRole('button', { name: '丢弃' }))
    expect(screen.queryByText('恢复上次没保存的内容')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    act(() => openNewEvent())
    expect(screen.queryByText('恢复上次没保存的内容')).toBeNull()
  })

  test('没改过：直接关，不留草稿也不提示', () => {
    renderHost()
    act(() => openNewEvent({ summary: '季度复盘' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(isOpen()).toBe(false)
    expect(useToastStore.getState().items).toEqual([])
  })

  test('改过内容时点遮罩不关；没改过时点遮罩照常关', () => {
    renderHost()
    act(() => openNewEvent())
    fireEvent.click(document.querySelector('[data-testid="event-form-backdrop"]')!)
    expect(isOpen()).toBe(false)
    act(() => openNewEvent())
    type(title(), '周会')
    fireEvent.click(document.querySelector('[data-testid="event-form-backdrop"]')!)
    expect(isOpen()).toBe(true)
  })

  test('保存成功后草稿清掉', async () => {
    renderHost()
    act(() => openNewEvent())
    type(title(), '周会')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    act(() => openNewEvent())
    fireEvent.click(screen.getByRole('button', { name: '恢复上次没保存的内容' }))
    eventCreate.mockResolvedValue({})
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => expect(isOpen()).toBe(false))
    act(() => openNewEvent())
    expect(screen.queryByText('恢复上次没保存的内容')).toBeNull()
  })

  test('编辑的草稿按场次分开，不出现在新建表单里', () => {
    const occ = {
      id: 1,
      ical_uid: 'uid-1',
      recurrence_id: null,
      sequence: 0,
      summary: '架构评审会',
      occurrence_start_iso: '2026-07-01T09:00:00Z',
      occurrence_end_iso: '2026-07-01T10:00:00Z',
      is_recurrence_instance: false,
      is_all_day: false,
      calendar_name: '日历',
      organizer: 'me@example.test',
      attendees: [],
      location: '',
      url: '',
      status: 'CONFIRMED',
      response_status: 'ACCEPTED',
      source: 'caldav'
    } as unknown as CalendarEventOccurrence
    const onResume = vi.fn()
    const { rerender } = render(
      <QueryClientProvider client={qc()}>
        <EventFormModal open onClose={() => {}} occurrence={occ} onResume={onResume} />
      </QueryClientProvider>
    )
    type(title(), '架构评审会（改）')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    act(() => lastToast()!.action!.onClick())
    expect(onResume).toHaveBeenCalledTimes(1)
    rerender(
      <QueryClientProvider client={qc()}>
        <EventFormModal open={false} onClose={() => {}} occurrence={occ} />
      </QueryClientProvider>
    )
    cleanup()
    renderHost()
    act(() => openNewEvent())
    expect(screen.queryByText('恢复上次没保存的内容')).toBeNull()
  })
})
