// @vitest-environment happy-dom
//
// Lane C (#5) — 拖拽落手之后的提交链 (useEventReschedule)。
//
// 这条链的每一环都有「静默失效」的可能, 逐环钉住:
//   ① 落手即写乐观 override —— 没有它, 松手块就弹回原位 (calendar-undo 是
//      延迟提交, 撤销窗口内服务端根本还没收到请求);
//   ② 撤销 = 请求**从未发出** (不是发出去再补一个反向请求);
//   ③ 撤销窗口 (8 秒) 到点才发 PATCH, 且周期实例恒带 recurrenceId (改这一次, 不动整系列);
//   ④ PATCH 失败还原 override —— 块必须弹回, 不能让屏幕停在一个没落库的时间上;
//   ⑤ 成功时**有意不清** override, 且 TTL 必须盖住本地回填窗口 —— PATCH 只写
//      CalDAV, 本地 calendar_event 要等 CalendarSyncWorker 下一轮 (60s) 才
//      reconcile; TTL 短于它 = 块中途弹回旧时间再跳回来。
//   ⑥ 撤销提示走全局提示 (右上角), 不依赖日历页还挂着: 离开日历后仍能 ⌘Z 撤销,
//      关窗 / 刷新时立即提交。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, act } from '@testing-library/react'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { eventUpdate, syncTrigger } = vi.hoisted(() => ({
  eventUpdate: vi.fn(),
  syncTrigger: vi.fn()
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown) => (typeof dflt === 'string' ? dflt : _k)
  })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { eventUpdate, syncTrigger } })
}))

import { useEventReschedule } from '../../src/shared/components/calendar/hooks/useEventReschedule'
import { CALENDAR_UNDO_MS } from '../../src/shared/state/calendar-undo'
import { __resetDeferredCommits, flushDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { __resetToastStore, undoLatestToast, useToastStore } from '../../src/shared/state/toast'
import {
  OVERRIDE_TTL_MS,
  useCalendarTimeOverrides,
  type CalendarTimeOverride
} from '../../src/shared/state/calendar-time-override'

const START_ISO = '2026-08-24T02:00:00.000Z'
const END_ISO = '2026-08-24T03:00:00.000Z'
const NEXT_START_ISO = '2026-08-24T02:30:00.000Z'
const NEXT_END_ISO = '2026-08-24T03:30:00.000Z'

function makeOccurrence(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 9,
    ical_uid: 'uid-resched-9',
    recurrence_id: null,
    sequence: 0,
    summary: '周会',
    occurrence_start_iso: START_ISO,
    occurrence_end_iso: END_ISO,
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    organizer: 'me@example.test',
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

const KEY = `9-${START_ISO}`

function renderReschedule(): ReturnType<
  typeof renderHook<ReturnType<typeof useEventReschedule>, void>
> {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } }
  })
  return renderHook(() => useEventReschedule(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  })
}

function overrides(): Record<string, CalendarTimeOverride> {
  return useCalendarTimeOverrides.getState().overrides
}

function toasts(): ReturnType<typeof useToastStore.getState>['items'] {
  return useToastStore.getState().items
}

beforeEach(() => {
  vi.useFakeTimers()
  eventUpdate.mockReset().mockResolvedValue({})
  syncTrigger.mockReset().mockResolvedValue({})
})

afterEach(() => {
  __resetDeferredCommits()
  __resetToastStore()
  useCalendarTimeOverrides.getState()._reset()
  vi.useRealTimers()
})

describe('useEventReschedule — 提交链', () => {
  test('落手即写 override + 推 8 秒撤销提示, 此刻还没发任何请求', () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    expect(overrides()[KEY]).toEqual({ startIso: NEXT_START_ISO, endIso: NEXT_END_ISO })
    expect(CALENDAR_UNDO_MS).toBe(8000)
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].ttlMs).toBe(CALENDAR_UNDO_MS)
    expect(toasts()[0].action?.kind).toBe('undo')
    expect(eventUpdate).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(CALENDAR_UNDO_MS - 1)
    })
    expect(eventUpdate).not.toHaveBeenCalled()
  })

  test('窗口内撤销 (⌘Z 同一路径) → 请求从未发出 + override 清掉 (块弹回)', () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    act(() => {
      expect(undoLatestToast()).toBe(true)
    })
    expect(toasts().map((item) => item.title)).toEqual(['已撤销改期，时间已恢复'])
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(eventUpdate).not.toHaveBeenCalled()
    expect(overrides()[KEY]).toBeUndefined()
  })

  test('日历页卸载后 (切到别的页面) 提示还在, 撤销照样生效', () => {
    const { result, unmount } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    unmount()
    expect(toasts()).toHaveLength(1)
    act(() => {
      expect(undoLatestToast()).toBe(true)
    })
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(eventUpdate).not.toHaveBeenCalled()
    expect(overrides()[KEY]).toBeUndefined()
  })

  test('关窗 / 刷新 (flushDeferredCommits) → 不等窗口结束, 立即发 PATCH', async () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    await act(async () => {
      flushDeferredCommits()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(eventUpdate).toHaveBeenCalledTimes(1)
  })

  test('不撤销 → 窗口到点发 PATCH (绝对时间, 非周期不带 recurrenceId)', async () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CALENDAR_UNDO_MS)
    })
    expect(eventUpdate).toHaveBeenCalledTimes(1)
    expect(eventUpdate.mock.calls[0][0]).toEqual({
      icalUid: 'uid-resched-9',
      startIso: NEXT_START_ISO,
      endIso: NEXT_END_ISO
    })
  })

  test('改期成功 → 同步一次，同步回来后今日页重新取数', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['today'] })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CALENDAR_UNDO_MS)
    })
    expect(syncTrigger).toHaveBeenCalledWith({ full: true, calendarName: '日历' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['today'] })
    invalidate.mockRestore()
  })

  test('周期实例 → 恒带 recurrenceId = 该次**原始** dtstart (改这一次)', async () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence({ is_recurrence_instance: true }), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CALENDAR_UNDO_MS)
    })
    expect(eventUpdate.mock.calls[0][0].recurrenceId).toBe(START_ISO)
  })

  test('PATCH 失败 → 清 override (块弹回真实时间)', async () => {
    eventUpdate.mockRejectedValue(new Error('E_NOT_FOUND'))
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    await act(async () => {
      vi.advanceTimersByTime(CALENDAR_UNDO_MS)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(overrides()[KEY]).toBeUndefined()
    expect(toasts().map((item) => [item.variant, item.title])).toEqual([
      ['error', '没能改期「{title}」，已恢复原时间']
    ])
  })

  test('失败后点「重试」→ 块回到新时间, 立即重发 (不再等撤销窗口)', async () => {
    eventUpdate.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'E_CALDAV' }))
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CALENDAR_UNDO_MS)
    })
    expect(overrides()[KEY]).toBeUndefined()
    await act(async () => {
      useToastStore.getState().runAction(toasts()[0].id)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(eventUpdate).toHaveBeenCalledTimes(2)
    expect(overrides()[KEY]).toMatchObject({ startIso: NEXT_START_ISO, endIso: NEXT_END_ISO })
  })

  test.each([
    ['move', '已改期「{title}」（仅这一场）'],
    ['resize', '已调整「{title}」时长（仅这一场）']
  ] as const)('周期会议的一场 (%s) → 提示写明「仅这一场」', (mode, title) => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence({ recurrence_id: START_ISO }), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode
      })
    })
    expect(toasts()[0].title).toBe(title)
  })

  test('连拖两次都没发出去 → 回到最初的时间, 不停在从没保存过的第一次', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventUpdate.mockRejectedValue(new Error('offline'))
    const { result } = renderReschedule()
    for (const hour of ['04', '05']) {
      act(() => {
        result.current(makeOccurrence(), {
          startIso: `2026-08-24T${hour}:00:00.000Z`,
          endIso: `2026-08-24T${hour}:30:00.000Z`,
          mode: 'move'
        })
      })
      act(() => {
        vi.advanceTimersByTime(1_000)
      })
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CALENDAR_UNDO_MS)
    })
    expect(eventUpdate).toHaveBeenCalledTimes(2)
    expect(overrides()[KEY]).toBeUndefined()
  })

  test('改期同步后又拖回原来的时间 → 更早那次改期的覆盖作废, 不再把块带走', () => {
    // 先前 02:30 → 02:00 的改期已经同步回来, 它的覆盖还没过期
    useCalendarTimeOverrides
      .getState()
      .set('9-2026-08-24T02:30:00+00:00', { startIso: START_ISO, endIso: END_ISO })
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    expect(Object.keys(overrides())).toEqual([KEY])
  })

  test('刚编辑过的日程再拖动, 撤销只退回编辑后的样子', () => {
    const edited = { summary: '周会（改）', startIso: START_ISO, endIso: END_ISO }
    useCalendarTimeOverrides.getState().set(KEY, edited)
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    expect(overrides()[KEY]).toMatchObject({ summary: '周会（改）', startIso: NEXT_START_ISO })
    act(() => void undoLatestToast())
    expect(overrides()[KEY]).toMatchObject(edited)
  })

  test('PATCH 成功 → override 撑过本地回填窗口 (worker 60s) 才过期', async () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    await act(async () => {
      vi.advanceTimersByTime(CALENDAR_UNDO_MS)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(overrides()[KEY]).toBeDefined()
    // 最坏情况: PATCH 落地 (窗口结束) 之后再等满一轮 CalendarSyncWorker poll (60s)
    // 本地库才是新值。TTL 短于这条线 = 中途露出旧时间。
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(overrides()[KEY]).toBeDefined()
    act(() => {
      vi.advanceTimersByTime(OVERRIDE_TTL_MS)
    })
    expect(overrides()[KEY]).toBeUndefined()
  })

  test('悬停暂停把窗口拉长 → override 的有效期从真正提交那一刻重新算', async () => {
    const { result } = renderReschedule()
    act(() => {
      result.current(makeOccurrence(), {
        startIso: NEXT_START_ISO,
        endIso: NEXT_END_ISO,
        mode: 'move'
      })
    })
    act(() => {
      useToastStore.getState().setPaused(true)
      vi.advanceTimersByTime(OVERRIDE_TTL_MS - 1000)
      useToastStore.getState().setPaused(false)
    })
    await act(async () => {
      vi.advanceTimersByTime(CALENDAR_UNDO_MS)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(eventUpdate).toHaveBeenCalledTimes(1)
    // 提交之后再等满一轮本地回填 (60s), 块仍停在新时间。
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(overrides()[KEY]).toEqual({ startIso: NEXT_START_ISO, endIso: NEXT_END_ISO })
  })
})
