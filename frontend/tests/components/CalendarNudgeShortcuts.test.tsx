// @vitest-environment happy-dom
//
// 键盘改期：选中的日程 ⌥↑ / ⌥↓ 挪 15 分钟，⌥← / ⌥→ 挪一天，走和拖动同一个改期入口
// （撤销、周期会议只改这一场都在那里）。按住不放不连发；写邮件的浮窗开着、焦点在输入框里时
// 不归日历。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, renderHook } from '@testing-library/react'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'
import { useNudgeShortcuts } from '../../src/shared/components/calendar/hooks/useNudgeShortcuts'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { useComposeNewStore } from '../../src/shared/state/compose-new'

function occ(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 3,
    ical_uid: 'uid-3',
    recurrence_id: null,
    sequence: 0,
    summary: '周会',
    occurrence_start_iso: new Date(2026, 6, 15, 10).toISOString(),
    occurrence_end_iso: new Date(2026, 6, 15, 11).toISOString(),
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

const press = (key: string, extra: Record<string, unknown> = {}): void =>
  void fireEvent.keyDown(document.body, { key, altKey: true, ...extra })
const local = (iso: string): number[] => {
  const d = new Date(iso)
  return [d.getDate(), d.getHours(), d.getMinutes()]
}

afterEach(() => {
  cleanup()
  useCalendarTimeOverrides.getState()._reset()
  useComposeNewStore.setState({ open: false })
})

describe('⌥ + 方向键改期', () => {
  test.each([
    ['ArrowDown', [15, 10, 15], [15, 11, 15]],
    ['ArrowUp', [15, 9, 45], [15, 10, 45]],
    ['ArrowRight', [16, 10, 0], [16, 11, 0]],
    ['ArrowLeft', [14, 10, 0], [14, 11, 0]]
  ])('%s', (key, start, end) => {
    const target = occ()
    const onReschedule = vi.fn()
    renderHook(() => useNudgeShortcuts(() => target, onReschedule))
    press(key)
    expect(onReschedule).toHaveBeenCalledTimes(1)
    const [passed, next] = onReschedule.mock.calls[0]!
    expect(passed).toBe(target)
    expect(local(next.startIso)).toEqual(start)
    expect(local(next.endIso)).toEqual(end)
    expect(next.mode).toBe('move')
  })

  test('刚挪过一次还没同步回来：从挪过之后的时间接着挪', () => {
    const target = occ()
    useCalendarTimeOverrides.getState().set(occurrenceKey(target), {
      startIso: new Date(2026, 6, 15, 10, 15).toISOString(),
      endIso: new Date(2026, 6, 15, 11, 15).toISOString()
    })
    const onReschedule = vi.fn()
    renderHook(() => useNudgeShortcuts(() => target, onReschedule))
    press('ArrowDown')
    expect(local(onReschedule.mock.calls[0]![1].startIso)).toEqual([15, 10, 30])
  })

  test('没有可改的日程、全天日程、按住连发、写邮件浮窗开着：都不动', () => {
    const onReschedule = vi.fn()
    let target: CalendarEventOccurrence | null = null
    renderHook(() => useNudgeShortcuts(() => target, onReschedule))
    press('ArrowDown')
    target = occ({ is_all_day: true })
    press('ArrowDown')
    target = occ()
    press('ArrowDown', { repeat: true })
    useComposeNewStore.setState({ open: true })
    press('ArrowDown')
    expect(onReschedule).not.toHaveBeenCalled()
  })

  test('焦点在输入框里时 ⌥← 留给输入框', () => {
    const onReschedule = vi.fn()
    renderHook(() => useNudgeShortcuts(() => occ(), onReschedule))
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'ArrowLeft', altKey: true })
    input.remove()
    expect(onReschedule).not.toHaveBeenCalled()
  })

  test('只读（不能改期）时不注册', () => {
    renderHook(() => useNudgeShortcuts(() => occ(), undefined))
    const evt = new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, cancelable: true })
    document.body.dispatchEvent(evt)
    expect(evt.defaultPrevented).toBe(false)
  })
})
