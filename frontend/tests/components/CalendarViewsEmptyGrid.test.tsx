// @vitest-environment happy-dom
//
// 日 / 周 / 月 / 列表视图的空态、筛选隐藏、刷新失败与表头：
// - 没有日程时网格照常画（表头、时间轴、双击新建都在），空态是网格上方的一条提示；同步失败只说原因；
// - 日程被二级栏筛选藏起来时说清楚，主按钮是「显示全部日历」；
// - 刷新失败但手里有旧数据时，旧数据留着并说明它可能过时；没有数据时失败屏带原因和「复制详情」；
// - 中文界面的周几表头是中文；
// - 月视图的胶囊和跨天色带带回复状态。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type {
  AgendaEntry,
  CalendarEventOccurrence,
  CalendarSyncStateItem
} from '../../src/shared/api/types'

const { eventsState, agendaState, syncState, refetch } = vi.hoisted(() => ({
  refetch: vi.fn(),
  eventsState: { data: [] as CalendarEventOccurrence[] | undefined },
  agendaState: {
    data: [] as AgendaEntry[] | undefined,
    isError: false,
    error: null as unknown,
    hiddenCount: 0,
    dataUpdatedAt: 0
  },
  syncState: { data: undefined as CalendarSyncStateItem[] | undefined }
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'zh-CN' },
    t: (_k: string, dflt?: unknown, vars?: Record<string, unknown>) => {
      let s = typeof dflt === 'string' ? dflt : String(_k)
      for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll(`{${k}}`, String(v))
      return s
    }
  })
}))

vi.mock('@shared/components/calendar/hooks/useCalendarEvents', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/shared/components/calendar/hooks/useCalendarEvents')
    >()
  return {
    ...actual,
    useCalendarEventsInWindow: () => ({
      data: eventsState.data,
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn()
    }),
    useCalendarSyncStatus: () => ({ data: syncState.data, isLoading: false, refetch: vi.fn() }),
    useCalendarSyncTrigger: () => ({ trigger: vi.fn(), isPending: false })
  }
})

vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  useCalendarAgenda: () => ({
    data: agendaState.data,
    isLoading: false,
    isFetching: false,
    isError: agendaState.isError,
    error: agendaState.error,
    hiddenCount: agendaState.hiddenCount,
    dataUpdatedAt: agendaState.dataUpdatedAt,
    refetch
  }),
  localOlsonTz: () => 'UTC'
}))

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return { ...actual, useNavigate: () => vi.fn() }
})

vi.mock('@shared/components/calendar/views/QuickCreate', () => ({
  QuickCreate: ({ range }: { range: { start: Date } }) => (
    <output data-testid="quick-create">{range.start.toISOString()}</output>
  )
}))

import { AgendaView } from '../../src/shared/components/calendar/views/AgendaView'
import { DayView } from '../../src/shared/components/calendar/views/DayView'
import { MonthView } from '../../src/shared/components/calendar/views/MonthView'
import { WeekView } from '../../src/shared/components/calendar/views/WeekView'
import {
  DEFAULT_SOURCE_TOGGLES,
  emptyExclusions,
  useCalendarView
} from '../../src/shared/state/calendar-view'

const healthy: CalendarSyncStateItem = {
  calendar_name: '日历',
  ctag: 'c',
  sync_token: null,
  last_full_sync_at_iso: '2026-07-13T00:00:00Z',
  last_incremental_sync_at_iso: '2026-07-13T01:00:00Z',
  last_error: null
}

const MONDAY = new Date(2026, 6, 13)

function entry(over: Partial<AgendaEntry> = {}): AgendaEntry {
  return {
    id: 'mail:uid-1',
    source: 'mail',
    hot: false,
    title: '架构周会',
    startIso: new Date(2026, 6, 14, 15).toISOString(),
    endIso: new Date(2026, 6, 14, 16).toISOString(),
    allDay: false,
    multiDay: false,
    eventId: 7,
    icalUid: 'uid-1',
    recurrenceId: null,
    ...over
  }
}

function occ(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 7,
    ical_uid: 'uid-1',
    recurrence_id: null,
    sequence: 0,
    summary: '架构周会',
    occurrence_start_iso: new Date(2026, 6, 14, 15).toISOString(),
    occurrence_end_iso: new Date(2026, 6, 14, 16).toISOString(),
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    organizer: 'boss@example.com',
    attendees: [],
    response_status: 'NEEDS-ACTION',
    status: 'CONFIRMED',
    location: '',
    url: '',
    source: 'caldav',
    ...over
  } as CalendarEventOccurrence
}

afterEach(() => {
  cleanup()
  refetch.mockReset()
  eventsState.data = []
  agendaState.data = []
  agendaState.isError = false
  agendaState.error = null
  agendaState.hiddenCount = 0
  agendaState.dataUpdatedAt = 0
  syncState.data = undefined
  window.localStorage.clear()
  useCalendarView.setState({
    sources: { ...DEFAULT_SOURCE_TOGGLES },
    excluded: emptyExclusions()
  })
})

describe('没有日程时网格照常画', () => {
  test('周视图: 表头、七列和时间轴都在，空态是一条提示，双击时段照样新建', () => {
    syncState.data = [healthy]
    const { container } = render(<WeekView date={MONDAY} onSelect={() => {}} onCreate={vi.fn()} />)
    expect(container.querySelectorAll('.wk-dayhead')).toHaveLength(7)
    expect(container.querySelectorAll('.day-col')).toHaveLength(7)
    expect(screen.getByText('这一周没有日程')).toBeTruthy()
    const cell = container.querySelectorAll('.day-col')[1]!.querySelectorAll('.hour-cell')[15]!
    fireEvent.doubleClick(cell)
    expect(screen.getByTestId('quick-create').textContent).toBe(
      new Date(2026, 6, 14, 15).toISOString()
    )
  })

  test('日视图: 「这一天没有日程」', () => {
    syncState.data = [healthy]
    const { container } = render(<DayView date={MONDAY} onSelect={() => {}} />)
    expect(container.querySelectorAll('.day-col')).toHaveLength(1)
    expect(screen.getByText('这一天没有日程')).toBeTruthy()
  })

  test('月视图: 周几表头和格子都在，「这个月没有日程」', () => {
    syncState.data = [healthy]
    const { container } = render(<MonthView date={MONDAY} onSelect={() => {}} />)
    expect(container.querySelectorAll('.m-cell').length).toBeGreaterThan(27)
    expect(screen.getByText('这个月没有日程')).toBeTruthy()
  })

  test('同步失败时网格也在，提示仍说同步失败，重试在工具栏，这里不给', () => {
    syncState.data = [{ ...healthy, last_error: 'ConnectionError: refused' }]
    const { container } = render(<WeekView date={MONDAY} onSelect={() => {}} />)
    expect(container.querySelectorAll('.day-col')).toHaveLength(7)
    expect(screen.getByText('日历同步失败')).toBeTruthy()
    expect(container.querySelector('[data-calendar-notice] button')).toBeNull()
    expect(screen.queryByText('这一周没有日程')).toBeNull()
  })
})

describe('提示出现或消失时网格起点不变 (calendar-n05)', () => {
  // happy-dom 不排版：按结构检查。提示在表头之下的浮层里，不在表头之前占一行；
  // 月视图的行模板不随提示切换。
  const firstChildHas = (root: Element, selector: string): boolean =>
    root.firstElementChild?.matches(selector) === true ||
    root.firstElementChild?.querySelector(selector) !== null

  test('周视图：空态和刷新失败都浮在表头下方，表头仍是第一行', () => {
    syncState.data = [healthy]
    agendaState.isError = true
    agendaState.dataUpdatedAt = Date.now()
    const { container } = render(<WeekView date={MONDAY} onSelect={() => {}} />)
    const week = container.querySelector('.cal-week')!
    expect(firstChildHas(week, '.wk-headrow')).toBe(true)
    const layer = screen.getByText('这一周没有日程').closest('[data-calendar-notice]')!
    expect(layer).not.toBeNull()
    expect(layer.className).toContain('absolute')
    // 本文件的 t 桩对带参数的键原样返回键名。
    expect(layer.textContent).toContain('errors.staleData')
  })

  test('月视图：行模板不随提示切换，周几表头仍是第一行', () => {
    syncState.data = [healthy]
    const { container } = render(<MonthView date={MONDAY} onSelect={() => {}} />)
    const month = container.querySelector<HTMLElement>('.cal-month')!
    expect(month.style.gridTemplateRows).toBe('')
    expect(firstChildHas(month, '.m-dow')).toBe(true)
    expect(screen.getByText('这个月没有日程').closest('[data-calendar-notice]')).not.toBeNull()
  })
})

describe('日程被筛选藏起来', () => {
  test('周视图说清楚几个被藏了，主按钮把日历全部显示出来', () => {
    syncState.data = [healthy]
    agendaState.hiddenCount = 3
    useCalendarView.setState({
      sources: { mail: false, matter: true, agent: true },
      excluded: { ...emptyExclusions(), matter: new Set(['m-1']) }
    })
    render(<WeekView date={MONDAY} onSelect={() => {}} onCreate={vi.fn()} />)
    expect(screen.getByText('这段时间的 3 个日程被筛选隐藏了')).toBeTruthy()
    expect(screen.queryByText('这一周没有日程')).toBeNull()
    expect(screen.getByRole('button', { name: '新建日程' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '显示全部日历' }))
    const { sources, excluded } = useCalendarView.getState()
    expect(sources).toEqual({ mail: true, matter: true, agent: true })
    expect(excluded.matter.size).toBe(0)
  })

  test('列表视图同样说明被筛选隐藏', () => {
    syncState.data = [healthy]
    agendaState.hiddenCount = 2
    render(<AgendaView onSelect={() => {}} />)
    expect(screen.getByText('这段时间的 2 个日程被筛选隐藏了')).toBeTruthy()
    expect(screen.getByRole('button', { name: '显示全部日历' })).toBeTruthy()
  })
})

describe('读取失败', () => {
  test('刷新失败但有旧数据: 旧日程留着，上方说明数据可能过时并给重试', () => {
    agendaState.data = [entry()]
    agendaState.isError = true
    agendaState.dataUpdatedAt = Date.now() - 120_000
    render(<WeekView date={MONDAY} onSelect={() => {}} />)
    expect(screen.getByText('架构周会')).toBeTruthy()
    expect(screen.getByText('errors.staleData')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /common\.reload/ }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test('月视图刷新失败同样提示', () => {
    agendaState.data = [entry()]
    agendaState.isError = true
    agendaState.dataUpdatedAt = Date.now()
    render(<MonthView date={MONDAY} onSelect={() => {}} />)
    expect(screen.getByText('errors.staleData')).toBeTruthy()
  })

  test('没有数据又读取失败: 失败屏带原因和「复制详情」', () => {
    agendaState.data = undefined
    agendaState.isError = true
    agendaState.error = new Error('connect ECONNREFUSED 127.0.0.1:8765')
    render(<WeekView date={MONDAY} onSelect={() => {}} />)
    expect(screen.getByText('日历数据加载失败')).toBeTruthy()
    expect(screen.getByRole('button', { name: /common\.copyDetails/ })).toBeTruthy()
  })
})

describe('表头与回复状态', () => {
  test('中文界面的周几表头是中文', () => {
    syncState.data = [healthy]
    const { container } = render(<WeekView date={MONDAY} onSelect={() => {}} />)
    const heads = [...container.querySelectorAll('.wk-dow')]
    expect(heads[0]!.textContent).toBe('周一')
    cleanup()
    const month = render(<MonthView date={MONDAY} onSelect={() => {}} />)
    expect(month.container.querySelector('.m-dow')!.textContent).toBe(
      '周一周二周三周四周五周六周日'
    )
  })

  test('月视图胶囊和跨天色带带回复状态，悬停和读屏都能读到', async () => {
    eventsState.data = [
      occ(),
      occ({
        id: 8,
        ical_uid: 'uid-2',
        summary: '团建',
        occurrence_start_iso: new Date(2026, 6, 15, 9).toISOString(),
        occurrence_end_iso: new Date(2026, 6, 17, 18).toISOString(),
        response_status: 'DECLINED'
      })
    ]
    agendaState.data = [
      entry(),
      entry({
        id: 'mail:uid-2',
        title: '团建',
        eventId: 8,
        icalUid: 'uid-2',
        startIso: new Date(2026, 6, 15, 9).toISOString(),
        endIso: new Date(2026, 6, 17, 18).toISOString(),
        multiDay: true
      })
    ]
    const { container } = render(<MonthView date={MONDAY} onSelect={() => {}} />)
    const chip = container.querySelector<HTMLElement>('.m-evt')!
    expect(chip.dataset.resp).toBe('NEEDS-ACTION')
    fireEvent.mouseEnter(chip)
    expect((await screen.findByRole('tooltip')).textContent).toContain('待回复')
    expect(chip.textContent).toContain('待回复')
    expect(chip.querySelector('.cal-resp-mark')).not.toBeNull()
    const band = container.querySelector<HTMLElement>('.m-band')!
    expect(band.dataset.resp).toBe('DECLINED')
    expect(band.getAttribute('aria-label')).toBe('团建 · 已拒绝')
  })
})
