// @vitest-environment happy-dom
//
// 编辑周期会议选「整个系列」时，不能把这一场的日期时间当成系列起点提交（后端会把
// 主事件 DTSTART 换成它，之前的场次全部消失）；单独改过的那一场（例外行）保存时
// 也要先问范围，不能直接改写整个系列。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

// 2026-06-01 与 2026-06-15 都是周一；时区由 vitest.config 固定为 America/Los_Angeles。
const { eventUpdate, masterDetail, exceptionDetail, stableNames } = vi.hoisted(() => ({
  eventUpdate: vi.fn(),
  // 引用必须跨 render 稳定，原因见 EventFormModal.test.tsx。
  masterDetail: {
    ical_uid: 'uid-weekly',
    recurrence_id: null,
    rrule: 'FREQ=WEEKLY;BYDAY=MO',
    description: '',
    attendees: [],
    is_all_day: false,
    dtstart_iso: new Date(2026, 5, 1, 9, 0).toISOString(),
    dtend_iso: new Date(2026, 5, 1, 10, 0).toISOString()
  } as Record<string, unknown>,
  exceptionDetail: {
    ical_uid: 'uid-weekly',
    recurrence_id: new Date(2026, 5, 15, 9, 0).toISOString(),
    rrule: '',
    description: '',
    attendees: [],
    is_all_day: false,
    dtstart_iso: new Date(2026, 5, 15, 11, 0).toISOString(),
    dtend_iso: new Date(2026, 5, 15, 12, 0).toISOString()
  } as Record<string, unknown>,
  stableNames: ['日历'] as string[]
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown) => (typeof dflt === 'string' ? dflt : _k)
  })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { eventUpdate, eventCreate: vi.fn(), syncTrigger: vi.fn() } })
}))

// 带 recurrenceId 查的是例外行自己的详情，不带查的是主事件。
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: (opts: { recurrenceId?: string | null } | null) => ({
    data: opts ? (opts.recurrenceId ? exceptionDetail : masterDetail) : undefined,
    isLoading: false
  }),
  useCalendarNames: () => ({ data: stableNames, isLoading: false })
}))

import { EventFormModal } from '../../src/shared/components/calendar/EventFormModal'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'
import { seriesOverrideKey } from '../../src/shared/components/calendar/lib/pendingWrites'
import { __resetDeferredCommits, flushDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

function renderModal(
  occurrence: CalendarEventOccurrence,
  props: Partial<React.ComponentProps<typeof EventFormModal>> = {}
): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={qc}>
      <EventFormModal open onClose={() => {}} occurrence={occurrence} {...props} />
    </QueryClientProvider>
  )
}

/** 周会第 3 场（RRULE 展开出来的那一场）。 */
function instance(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 7,
    ical_uid: 'uid-weekly',
    recurrence_id: null,
    sequence: 0,
    summary: '周会',
    occurrence_start_iso: new Date(2026, 5, 15, 9, 0).toISOString(),
    occurrence_end_iso: new Date(2026, 5, 15, 10, 0).toISOString(),
    is_recurrence_instance: true,
    is_all_day: false,
    calendar_name: '日历',
    organizer: 'me@example.com',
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

/** 同一场被单独改到 11:00 后落库的例外行：有 recurrence_id，没有 rrule。 */
function exceptionRow(): CalendarEventOccurrence {
  return instance({
    id: 8,
    is_recurrence_instance: false,
    recurrence_id: new Date(2026, 5, 15, 9, 0).toISOString(),
    occurrence_start_iso: new Date(2026, 5, 15, 11, 0).toISOString(),
    occurrence_end_iso: new Date(2026, 5, 15, 12, 0).toISOString()
  })
}

function setTitle(value: string): void {
  fireEvent.change(screen.getByPlaceholderText('日程标题'), { target: { value } })
}

function setTimes(start: string, end: string): void {
  fireEvent.change(screen.getByLabelText('开始时间'), { target: { value: start } })
  fireEvent.change(screen.getByLabelText('结束时间'), { target: { value: end } })
}

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  useCalendarTimeOverrides.getState()._reset()
  eventUpdate.mockReset().mockResolvedValue({})
})

describe('周期会议编辑「整个系列」', () => {
  test('只改标题：不提交这一场的起止时间，系列起点保持不变', async () => {
    renderModal(instance())
    setTitle('周会（改）')
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: /整个系列/ }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts.summary).toBe('周会（改）')
    expect(opts.recurrenceId).toBeUndefined()
    expect(opts.startIso).toBeUndefined()
    expect(opts.endIso).toBeUndefined()
    expect(opts.isAllDay).toBeUndefined()
  })

  test('改了时刻：新时刻套到主事件自己的日期上', async () => {
    renderModal(instance())
    setTimes('2026-06-15T10:30', '2026-06-15T11:45')
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: /整个系列/ }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(Date.parse(opts.startIso)).toBe(new Date(2026, 5, 1, 10, 30).getTime())
    expect(Date.parse(opts.endIso)).toBe(new Date(2026, 5, 1, 11, 45).getTime())
    expect(opts.isAllDay).toBe(false)
  })

  test('改了日期：「整个系列」不可选并说明原因，「仅这一场」照常可用', async () => {
    renderModal(instance())
    setTimes('2026-06-16T09:00', '2026-06-16T10:00')
    fireEvent.click(screen.getByText('保存'))
    const all = await screen.findByRole('button', { name: /整个系列/ })
    expect(all).toHaveProperty('disabled', true)
    expect(screen.getByText(/改了日期/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '只改 {date} 这一场' }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].recurrenceId).toBe(instance().occurrence_start_iso)
  })
})

describe('单独改过的那一场（例外行）', () => {
  test('保存时先问范围，「仅这一场」带上它的 recurrence_id', async () => {
    renderModal(exceptionRow())
    setTitle('周会（这一场改地点）')
    fireEvent.click(screen.getByText('保存'))
    expect(await screen.findByText('此修改应用到：')).toBeTruthy()
    expect(eventUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '只改 {date} 这一场' }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].recurrenceId).toBe(exceptionRow().recurrence_id)
  })

  test('选「整个系列」：改主事件，不带这一场的时间', async () => {
    renderModal(exceptionRow())
    setTitle('周会（改）')
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: /整个系列/ }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts.recurrenceId).toBeUndefined()
    expect(opts.startIso).toBeUndefined()
    expect(opts.endIso).toBeUndefined()
  })
})

describe('保存之后、同步回来之前', () => {
  const overrides = (): ReturnType<typeof useCalendarTimeOverrides.getState>['overrides'] =>
    useCalendarTimeOverrides.getState().overrides

  test('仅这一场：日历先按新标题和新时间显示这一场', async () => {
    const onReplaced = vi.fn()
    renderModal(instance(), { onReplaced })
    setTitle('周会（改）')
    setTimes('2026-06-15T10:30', '2026-06-15T11:45')
    fireEvent.click(screen.getByText('保存'))
    expect(overrides()).toEqual({})
    fireEvent.click(await screen.findByRole('button', { name: '只改 {date} 这一场' }))
    await waitFor(() =>
      expect(overrides()[occurrenceKey(instance())]).toMatchObject({
        summary: '周会（改）',
        startIso: new Date(2026, 5, 15, 10, 30).toISOString(),
        endIso: new Date(2026, 5, 15, 11, 45).toISOString(),
        isAllDay: false
      })
    )
    expect(onReplaced).not.toHaveBeenCalled()
  })

  test('整个系列只改标题：整个系列先按新标题显示，时间不动', async () => {
    const onReplaced = vi.fn()
    renderModal(instance(), { onReplaced })
    setTitle('周会（改）')
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: /整个系列/ }))
    await waitFor(() =>
      expect(overrides()).toEqual({ [seriesOverrideKey('uid-weekly')]: { summary: '周会（改）' } })
    )
    expect(onReplaced).not.toHaveBeenCalled()
  })

  test('这一场及以后：拆成新系列，侧栏改跟新系列的第一场', async () => {
    eventUpdate.mockResolvedValue({ action: 'series_split', new_ical_uid: 'uid-new' })
    const onReplaced = vi.fn()
    renderModal(instance(), { onReplaced })
    setTimes('2026-06-15T10:30', '2026-06-15T11:45')
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: '改这一场及以后' }))
    await waitFor(() => expect(onReplaced).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].splitFuture).toBe(true)
    expect(onReplaced.mock.calls[0][0]).toMatchObject({
      ical_uid: 'uid-new',
      recurrence_id: null,
      occurrence_start_iso: new Date(2026, 5, 15, 10, 30).toISOString()
    })
  })

  test('刚改过、数据还没追上时再编辑：预填新值，请求仍指向原来那一场', async () => {
    const shown = instance({
      occurrence_start_iso: new Date(2026, 5, 15, 10, 30).toISOString(),
      occurrence_end_iso: new Date(2026, 5, 15, 11, 45).toISOString()
    })
    renderModal(instance(), { shown })
    expect(screen.getByLabelText('开始时间')).toHaveProperty('value', '2026-06-15T10:30')
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: '只改 {date} 这一场' }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].recurrenceId).toBe(instance().occurrence_start_iso)
  })
})

describe('改了与会者', () => {
  function addAttendee(): void {
    const input = screen.getByLabelText('与会者')
    fireEvent.change(input, { target: { value: 'bob@x.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }

  test('范围选择写明单场保存不了与会者，默认焦点在「改整个系列」', async () => {
    renderModal(instance())
    addAttendee()
    fireEvent.click(screen.getByText('保存'))
    expect(
      await screen.findByText(
        '只改这一场或这一场及以后时，{what}的修改不会保存：它们只能用于整个系列。'
      )
    ).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '改整个系列' }))
    )
  })

  test('仍选「只改这一场」：请求不带与会者，提示照实说没保存', async () => {
    renderModal(instance())
    addAttendee()
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: '只改 {date} 这一场' }))
    // 改过与会者 = 会通知人：先进撤销窗口。
    expect(eventUpdate).not.toHaveBeenCalled()
    expect(useToastStore.getState().items[0]?.title).toBe(
      '「{title}」的修改 {seconds} 秒后保存，{what}的修改不会保存'
    )
    flushDeferredCommits()
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0]).not.toHaveProperty('attendees')
  })

  test('没改与会者和重复规则：没有这句说明，默认焦点在「只改这一场」', async () => {
    renderModal(instance())
    setTitle('周会（改）')
    fireEvent.click(screen.getByText('保存'))
    const only = await screen.findByRole('button', { name: '只改 {date} 这一场' })
    await waitFor(() => expect(document.activeElement).toBe(only))
    expect(screen.queryByText(/只能用于整个系列/)).toBeNull()
  })

  test('刚打开就点保存：表单稍后的「焦点放到标题」不抢走范围选择里的焦点', async () => {
    vi.useFakeTimers()
    try {
      renderModal(instance())
      setTitle('周会（改）')
      fireEvent.click(screen.getByText('保存'))
      const only = screen.getByRole('button', { name: '只改 {date} 这一场' })
      only.focus()
      act(() => void vi.advanceTimersByTime(100))
      expect(document.activeElement).toBe(only)
    } finally {
      vi.useRealTimers()
    }
  })
})
