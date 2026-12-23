// @vitest-environment happy-dom
//
// Lane C (#5) — 视图层接线 (Week / Day)。块内交互在 CalendarEventDrag.test.tsx,
// 这里只测视图这一层自己决定的三件事:
//   ① 组织者门控 —— 与 drawer 的编辑门控同判据 (非组织者只有 RSVP), 不给必失败
//      的拖拽手感; 判断在视图里, 漏掉就是「拖得动但一定 400」;
//   ② 拖拽把**原始** occurrence 上抛给 Layout (提交链要靠它算 recurrenceId);
//   ③ 乐观 override 期内块按新时间定位 (P5 起主数据是 agenda 条目, 块渲染
//      走缓存解析回的 occurrence — override 必须仍然生效)。
// 外加时间轴自己的两件事: 在空白处拖一段或双击弹出新建小卡片, 翻页时保持滚动位置。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { hookState } = vi.hoisted(() => ({
  hookState: {
    data: undefined as CalendarEventOccurrence[] | undefined,
    // 'same' = 列表和聚合数据一致；其余值 = 列表查询自己的结果（还没到、失败、上一窗口的）。
    events: 'same' as 'same' | CalendarEventOccurrence[] | undefined
  }
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'zh-CN' },
    t: (_k: string, dflt?: unknown, vars?: Record<string, unknown>) => {
      let s = typeof dflt === 'string' ? dflt : String(_k)
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          s = s.replaceAll(`{${k}}`, String(v))
        }
      }
      return s
    }
  })
}))

vi.mock('@shared/lib/gsap', () => ({
  DUR: { fast: 0.12, base: 0.22, slow: 0.38 },
  gsap: { from: vi.fn() },
  useGSAP: () => {}
}))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => true }))

vi.mock('@shared/components/calendar/hooks/useCalendarEvents', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/shared/components/calendar/hooks/useCalendarEvents')
    >()
  return {
    ...actual,
    useCalendarEventsInWindow: () => ({
      data: hookState.events === 'same' ? hookState.data : hookState.events,
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn()
    }),
    useCalendarSyncStatus: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
    useCalendarSyncTrigger: () => ({ trigger: vi.fn(), isPending: false })
  }
})

// P5 — 日/周主数据源: agenda 条目从 events mock 派生 (eventId+起点与缓存对齐,
// 视图内的解析链因此命中同一 occurrence, 拖拽/override 断言口径不变)。
vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  useCalendarAgenda: () => ({
    data: (hookState.data ?? []).map((o) => ({
      id: `mail:${o.ical_uid}:${o.occurrence_start_iso}`,
      source: 'mail' as const,
      hot: false,
      title: o.summary,
      startIso: o.occurrence_start_iso,
      endIso: o.occurrence_end_iso,
      allDay: o.is_all_day,
      multiDay: false,
      eventId: o.id,
      icalUid: o.ical_uid,
      recurrenceId: o.recurrence_id,
      calendarName: o.calendar_name
    })),
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn()
  }),
  localOlsonTz: () => 'UTC'
}))

// useAgendaEntryClick 链上的 useNavigate — 测试无 RouterProvider, 换 no-op。
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return { ...actual, useNavigate: () => vi.fn() }
})

// 小卡片自己的行为在 CalendarQuickCreate.test.tsx，这里只看视图交给它的那一段时间。
vi.mock('@shared/components/calendar/views/QuickCreate', () => ({
  QuickCreate: ({ range }: { range: { start: Date; end: Date; allDay: boolean } }) => (
    <output data-testid="quick-create">
      {JSON.stringify([range.start, range.end, range.allDay])}
    </output>
  )
}))

import { DayView } from '../../src/shared/components/calendar/views/DayView'
import { WeekView } from '../../src/shared/components/calendar/views/WeekView'
import { HOUR_PX } from '../../src/shared/components/calendar/lib/timeGrid'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'

const ME = 'me@example.test'

/** 今天本地 10:00 → 11:00 (视图窗口按本地日算, 固定小时避开跨午夜). */
function todayAt(hour: number, minute = 0): Date {
  const d = new Date()
  d.setHours(hour, minute, 0, 0)
  return d
}

function makeOccurrence(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 3,
    ical_uid: 'uid-wiring-3',
    recurrence_id: null,
    sequence: 0,
    summary: '接线样本',
    occurrence_start_iso: todayAt(10).toISOString(),
    occurrence_end_iso: todayAt(11).toISOString(),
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

beforeEach(() => {
  hookState.data = [makeOccurrence()]
})

afterEach(() => {
  cleanup()
  useCalendarTimeOverrides.getState()._reset()
  hookState.data = undefined
  hookState.events = 'same'
  vi.restoreAllMocks()
})

describe('WeekView 拖拽接线', () => {
  test('组织者是自己 → 块可拖, 拖动把原始 occurrence 上抛', () => {
    const onReschedule = vi.fn()
    const { container } = render(
      <WeekView onSelect={vi.fn()} onReschedule={onReschedule} userEmail={ME} />
    )
    const block = container.querySelector('.evt')!
    expect(container.querySelector('.evt-resize')).toBeTruthy()

    fireEvent.pointerDown(block, { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 112 })
    fireEvent.pointerUp(window, { clientY: 112 })

    expect(onReschedule).toHaveBeenCalledTimes(1)
    const [occ, next] = onReschedule.mock.calls[0]
    expect(occ.ical_uid).toBe('uid-wiring-3')
    expect(occ.occurrence_start_iso).toBe(todayAt(10).toISOString())
    expect(new Date(next.startIso).getTime()).toBe(todayAt(10, 15).getTime())
  })

  test('横着拖到别的列 → 改到那一天，预览显示新日期；拖出本周按边上那天算', () => {
    // 2026-07-15 周三：本周第 3 列（周一起）。
    const wed = new Date(2026, 6, 15, 10)
    hookState.data = [
      makeOccurrence({
        occurrence_start_iso: wed.toISOString(),
        occurrence_end_iso: new Date(2026, 6, 15, 11).toISOString()
      })
    ]
    const rect = (width: number): DOMRect =>
      ({ width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0 }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return rect(this.classList.contains('day-col') ? 100 : 0)
    })
    const onReschedule = vi.fn()
    const { container } = render(
      <WeekView date={wed} onSelect={vi.fn()} onReschedule={onReschedule} userEmail={ME} />
    )
    const block = container.querySelector<HTMLElement>('.evt')!

    fireEvent.pointerDown(block, { button: 0, clientX: 300, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 410, clientY: 112 })
    const preview = block.querySelector('.e-time')!
    expect(preview.querySelector('.e-day')!.textContent!.trim()).toBe('7/16 周四')
    expect(preview.textContent).toContain('10:15 – 11:15')
    expect(block.style.transform).toBe('translate(110px, 12px)')
    fireEvent.pointerUp(window)
    const next = onReschedule.mock.calls[0]![1] as { startIso: string; endIso: string }
    expect(new Date(next.startIso).getTime()).toBe(new Date(2026, 6, 16, 10, 15).getTime())
    expect(new Date(next.endIso).getTime()).toBe(new Date(2026, 6, 16, 11, 15).getTime())

    onReschedule.mockClear()
    fireEvent.pointerDown(block, { button: 0, clientX: 300, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 1300, clientY: 100 })
    fireEvent.pointerUp(window)
    const far = onReschedule.mock.calls[0]![1] as { startIso: string }
    expect(new Date(far.startIso).getTime()).toBe(new Date(2026, 6, 19, 10).getTime())
  })

  test('组织者是别人 → 无手柄且拖不动 (只能 RSVP)', () => {
    hookState.data = [makeOccurrence({ organizer: 'boss@example.test' })]
    const onReschedule = vi.fn()
    const { container } = render(
      <WeekView onSelect={vi.fn()} onReschedule={onReschedule} userEmail={ME} />
    )
    expect(container.querySelector('.evt-resize')).toBeNull()
    const block = container.querySelector('.evt')!
    fireEvent.pointerDown(block, { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 130 })
    fireEvent.pointerUp(window, { clientY: 130 })
    expect(onReschedule).not.toHaveBeenCalled()
  })

  // 拼出来的条目看不出是周期会议，改期请求会漏掉 recurrenceId，改到整个系列。
  test.each([
    ['还没到或加载失败', undefined],
    ['还是上一窗口的', [makeOccurrence({ id: 99, ical_uid: 'uid-last-week' })]]
  ])('列表数据%s → 不能拖动也不能改时长', (_name, events) => {
    hookState.events = events
    const onReschedule = vi.fn()
    const { container } = render(
      <WeekView onSelect={vi.fn()} onReschedule={onReschedule} userEmail={ME} />
    )
    expect(container.querySelector('.evt-resize')).toBeNull()
    const block = container.querySelector('.evt')!
    fireEvent.pointerDown(block, { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 130 })
    fireEvent.pointerUp(window, { clientY: 130 })
    expect(onReschedule).not.toHaveBeenCalled()
  })

  test('不传 onReschedule (只读) → 无手柄', () => {
    const { container } = render(<WeekView onSelect={vi.fn()} />)
    expect(container.querySelector('.evt-resize')).toBeNull()
  })

  test('override 生效期 → 块按新时间定位 (不弹回缓存里的旧时间)', () => {
    const key = `3-${todayAt(10).toISOString()}`
    useCalendarTimeOverrides.getState().set(key, {
      startIso: todayAt(11).toISOString(),
      endIso: todayAt(12).toISOString()
    })
    const { container } = render(
      <WeekView onSelect={vi.fn()} onReschedule={vi.fn()} userEmail={ME} />
    )
    const block = container.querySelector('.evt') as HTMLElement
    expect(block.style.top).toBe(`${11 * HOUR_PX}px`)
  })
})

describe('时间轴', () => {
  const quick = (root: Element): string | null =>
    root.querySelector('[data-testid="quick-create"]')?.textContent ?? null

  test('双击空白处 → 弹出从那个时段起一小时的小卡片; 双击日程块不弹', () => {
    const day = new Date(2026, 11, 17)
    hookState.data = [
      makeOccurrence({
        occurrence_start_iso: new Date(2026, 11, 17, 10).toISOString(),
        occurrence_end_iso: new Date(2026, 11, 17, 11).toISOString()
      })
    ]
    const { container } = render(<DayView date={day} onSelect={vi.fn()} onCreate={vi.fn()} />)
    fireEvent.doubleClick(container.querySelector('.evt')!)
    expect(quick(container)).toBeNull()
    fireEvent.doubleClick(container.querySelectorAll('.hour-cell')[14], {
      clientY: HOUR_PX / 2 + 1
    })
    expect(quick(container)).toBe(
      JSON.stringify([new Date(2026, 11, 17, 14, 30), new Date(2026, 11, 17, 15, 30), false])
    )
  })

  describe('在空白处拖出一段', () => {
    const day = new Date(2026, 11, 17)
    const renderDay = (onCreate?: () => void): HTMLElement =>
      render(<DayView date={day} onSelect={vi.fn()} onCreate={onCreate} />).container
    // happy-dom 不排版，每一格的 top 都是 0：clientY 从按下的那一格算起。
    const press = (root: Element, from: number, to: number, pointerType = 'mouse'): void => {
      const hour = Math.floor(from)
      const cell = root.querySelectorAll('.hour-cell')[hour]!
      fireEvent.pointerDown(cell, { button: 0, clientY: (from - hour) * HOUR_PX, pointerType })
      fireEvent.pointerMove(window, { clientY: (to - hour) * HOUR_PX, pointerType })
    }

    beforeEach(() => {
      hookState.data = []
    })

    test('拖动时草稿块写着起止时间，松手才弹小卡片；往上拖也行', () => {
      const root = renderDay(vi.fn())
      press(root, 15.4, 14.1)
      expect(root.querySelector('.evt-draft')!.textContent).toBe('14:00 – 15:30')
      expect(quick(root)).toBeNull()
      fireEvent.pointerUp(window)
      expect(root.querySelector('.evt-draft')).not.toBeNull()
      expect(quick(root)).toBe(
        JSON.stringify([new Date(2026, 11, 17, 14), new Date(2026, 11, 17, 15, 30), false])
      )
    })

    test('手抖几 px 不算；拖动中按 Esc 取消', () => {
      const root = renderDay(vi.fn())
      press(root, 14, 14 + 3 / HOUR_PX)
      fireEvent.pointerUp(window)
      expect(root.querySelector('.evt-draft')).toBeNull()
      press(root, 14, 15)
      fireEvent.keyDown(window, { key: 'Escape' })
      fireEvent.pointerUp(window)
      expect(root.querySelector('.evt-draft')).toBeNull()
    })

    test('触控拖动是在滚动；不能写日历时也拖不出来', () => {
      const touch = renderDay(vi.fn())
      press(touch, 14, 15, 'touch')
      expect(touch.querySelector('.evt-draft')).toBeNull()
      fireEvent.pointerUp(window)
      cleanup()
      const readOnly = renderDay()
      press(readOnly, 14, 15)
      expect(readOnly.querySelector('.evt-draft')).toBeNull()
    })
  })

  test('翻到别的一周 → 滚动位置不变; 中间隔了空的一周也一样', () => {
    const { container, rerender } = render(<WeekView onSelect={vi.fn()} />)
    const body = (): HTMLElement => container.querySelector('.wk-body')!
    body().scrollTop = 333
    fireEvent.scroll(body())
    rerender(<WeekView date={new Date(2026, 11, 17)} onSelect={vi.fn()} />)
    expect(body().scrollTop).toBe(333)
    hookState.data = undefined
    rerender(<WeekView date={new Date(2026, 11, 24)} onSelect={vi.fn()} />)
    // 空的一周网格照常画，滚动位置也不动。
    expect(body().scrollTop).toBe(333)
    hookState.data = [makeOccurrence()]
    rerender(<WeekView date={new Date()} onSelect={vi.fn()} />)
    expect(body().scrollTop).toBe(333)
  })
})

describe('DayView 拖拽接线', () => {
  test('override 生效期 → timeline 块按新时间定位与显示', () => {
    const key = `3-${todayAt(10).toISOString()}`
    useCalendarTimeOverrides.getState().set(key, {
      startIso: todayAt(11).toISOString(),
      endIso: todayAt(12).toISOString()
    })
    const { container } = render(
      <DayView onSelect={vi.fn()} onReschedule={vi.fn()} userEmail={ME} />
    )
    const block = container.querySelector('.evt') as HTMLElement
    expect(block.style.top).toBe(`${11 * HOUR_PX}px`)
    expect(block.querySelector('.e-time')?.textContent).toContain('11:00')
  })
})
