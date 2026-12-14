// @vitest-environment happy-dom
//
// 日历页自己的接线：J / K 只在看得见的日程之间走，抽屉跟着换；切视图保留选中并翻到那一天；
// 没指定视图时用上次的；同步失败给原因和「重试」；⌘K 里登记日历命令。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence, CalendarSyncStateItem } from '../../src/shared/api/types'

const { state, navigate, trigger, drawerEnter } = vi.hoisted(() => ({
  state: {
    view: undefined as string | undefined,
    events: [] as CalendarEventOccurrence[],
    sync: [] as CalendarSyncStateItem[]
  },
  navigate: vi.fn(),
  trigger: vi.fn(),
  drawerEnter: vi.fn()
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    i18n: { language: 'zh-CN' },
    t: (_k: string, dflt?: unknown, vars?: Record<string, unknown>) => {
      let s = typeof dflt === 'string' ? dflt : String(_k)
      for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll(`{${k}}`, String(v))
      return s
    }
  })
}))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => true }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useSearch: () => ({ view: state.view }),
  useNavigate: () => navigate
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: async () => ({ userEmail: 'me@example.test' }) },
    calendar: { recurringDiscover: async () => [] }
  })
}))
vi.mock('@shared/assistant/modal/AssistantChatDock', () => ({ AssistantChatDock: () => null }))
vi.mock('@shared/assistant/modal/ChatModalFab', () => ({ ChatModalFab: () => null }))
vi.mock('@shared/components/calendar/CalendarPage', () => ({ CalendarPage: () => null }))
// 真抽屉开着时自己接 ↩（编辑）：这里同样登记，看布局层会不会抢先吃掉。
vi.mock('@shared/components/calendar/EventDetailDrawer', async () => {
  const { useKeymapShortcut } = await import('@shared/hooks/useKeymapShortcut')
  return {
    EventDetailDrawer: ({ occurrence }: { occurrence: CalendarEventOccurrence | null }) => {
      useKeymapShortcut(
        'calOpenSelected',
        () => {
          drawerEnter(occurrence?.summary)
          return true
        },
        { enabled: occurrence !== null }
      )
      return <div data-testid="drawer">{occurrence?.summary ?? ''}</div>
    }
  }
})
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../src/shared/components/calendar/hooks/useCalendarEvents')
  >()),
  useCalendarEventsInWindow: () => ({
    data: state.events,
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn()
  }),
  useCalendarNames: () => ({ data: ['工作', '家里'] }),
  useCalendarSyncStatus: () => ({ data: state.sync, isLoading: false }),
  useCalendarSyncTrigger: () => ({ trigger, isPending: false })
}))
// 跟真的一样按组开关和排除集过滤。
vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', async () => {
  const { useMemo } = await import('react')
  return {
    localOlsonTz: () => 'UTC',
    useCalendarAgenda: (
      _window: unknown,
      sources?: Record<string, boolean>,
      _enabled?: boolean,
      excluded?: Record<string, ReadonlySet<string>>
    ) => ({
      data: useMemo(
        () =>
          state.events
            .filter(
              (o) => (sources?.mail ?? true) && !excluded?.mail?.has(o.calendar_name as string)
            )
            .map((o) => ({
              id: `mail:${o.ical_uid}`,
              source: 'mail' as const,
              hot: false,
              title: o.summary,
              startIso: o.occurrence_start_iso,
              endIso: o.occurrence_end_iso,
              allDay: o.is_all_day,
              multiDay: o.is_all_day,
              eventId: o.id,
              icalUid: o.ical_uid,
              recurrenceId: o.recurrence_id,
              calendarName: o.calendar_name
            })),
        [sources, excluded]
      ),
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn()
    })
  }
})

import { CalendarLayout } from '../../src/shared/components/layout/CalendarLayout'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'
import { useCalendarFocus } from '../../src/shared/state/calendar-focus'
import { useCommandContext } from '../../src/shared/state/command-context'
import { closeNewEvent, useNewEventStore } from '../../src/shared/state/new-event'
import {
  DEFAULT_SOURCE_TOGGLES,
  emptyExclusions,
  useCalendarView
} from '../../src/shared/state/calendar-view'

// 2026-12-09 是周三。
const at = (day: number, hour: number): string => new Date(2026, 11, day, hour).toISOString()

function occ(id: number, day: number, hour: number, calendar = '工作'): CalendarEventOccurrence {
  return {
    id,
    ical_uid: `uid-${id}`,
    recurrence_id: null,
    sequence: 0,
    summary: `会 ${id}`,
    occurrence_start_iso: at(day, hour),
    occurrence_end_iso: at(day, hour + 1),
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: calendar,
    organizer: 'me@example.test',
    attendees: [],
    location: '',
    url: '',
    status: 'CONFIRMED',
    response_status: 'ACCEPTED',
    source: 'caldav',
    notion_page_id: null,
    related_email_internal_id: null
  }
}

function renderLayout(): { rerender: () => void; container: HTMLElement } {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const ui = (): React.ReactElement => (
    <QueryClientProvider client={qc}>
      <CalendarLayout />
    </QueryClientProvider>
  )
  const { rerender, container } = render(ui())
  return { rerender: () => rerender(ui()), container }
}

const press = (key: string): void => void fireEvent.keyDown(document.body, { key })
const drawer = (): string | null => screen.getByTestId('drawer').textContent
const selected = (container: HTMLElement): string | null | undefined =>
  container.querySelector('.is-selected .e-title')?.textContent

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 9, 8))
  state.view = 'week'
  state.events = [occ(1, 8, 10), occ(2, 9, 10, '家里'), occ(3, 10, 10)]
  state.sync = [
    {
      calendar_name: '工作',
      ctag: null,
      sync_token: null,
      last_full_sync_at_iso: at(9, 7),
      last_incremental_sync_at_iso: null,
      last_error: null
    }
  ]
  useCalendarView.setState({
    currentDate: new Date(),
    lastView: null,
    sources: DEFAULT_SOURCE_TOGGLES,
    excluded: emptyExclusions()
  })
})
afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  useCalendarTimeOverrides.getState()._reset()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  navigate.mockReset()
  trigger.mockReset()
  drawerEnter.mockReset()
})

describe('J / K', () => {
  test('抽屉关着只移高亮；开着时抽屉跟着换', () => {
    const { container } = renderLayout()
    press('j')
    expect(selected(container)).toBe('会 2')
    expect(drawer()).toBe('')
    press('Enter')
    expect(drawer()).toBe('会 2')
    press('j')
    expect([selected(container), drawer()]).toEqual(['会 3', '会 3'])
    press('k')
    press('k')
    expect([selected(container), drawer()]).toEqual(['会 1', '会 1'])
  })

  test('抽屉开着时 ↩ 交给抽屉（编辑），布局层不抢', () => {
    renderLayout()
    press('j')
    press('Enter')
    expect(drawer()).toBe('会 2')
    expect(drawerEnter).not.toHaveBeenCalled()
    press('Enter')
    expect(drawerEnter).toHaveBeenCalledWith('会 2')
  })

  test('关掉的日历里的会跳过；整组关掉就没有可选的', () => {
    const { container } = renderLayout()
    act(() => useCalendarView.getState().setSelectedMembers('mail', ['工作', '家里'], ['工作']))
    press('j')
    expect(selected(container)).toBe('会 3')
    act(() => useCalendarView.getState().setGroupAll('mail', false))
    press('j')
    press('Enter')
    expect(drawer()).toBe('')
  })

  test.each(['week', 'month'])('%s 视图：走到全天 / 跨天日程时，色带也标出选中', (view) => {
    state.view = view
    state.events = [{ ...occ(4, 10, 0), is_all_day: true, occurrence_end_iso: at(12, 0) }]
    const { container } = renderLayout()
    press('j')
    expect(container.querySelector('.m-band.is-selected')?.textContent).toBe('会 4')
  })

  // 切过来时日程数据还留着上一个视图的，这里画不出来，不能凭空打开一场。
  test('「周期会议」视图没有时间轴：J 和 Enter 都不起作用', () => {
    state.view = 'recurring'
    renderLayout()
    press('j')
    press('Enter')
    expect(drawer()).toBe('')
  })
})

describe('⌥ + 方向键改期', () => {
  test('选中自己组织的会：⌥↓ 推后 15 分钟、⌥→ 挪到第二天，块跟着走，可撤销', async () => {
    const { container } = renderLayout()
    // 判断是不是组织者要等设置读回来。
    await waitFor(() => expect(container.querySelector('.evt')).toBeTruthy())
    await act(async () => {})
    press('j')
    expect(selected(container)).toBe('会 2')
    fireEvent.keyDown(document.body, { key: 'ArrowDown', altKey: true })
    const key = occurrenceKey(state.events[1]!)
    expect(useCalendarTimeOverrides.getState().overrides[key]?.startIso).toBe(
      new Date(2026, 11, 9, 10, 15).toISOString()
    )
    fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true })
    expect(useCalendarTimeOverrides.getState().overrides[key]?.startIso).toBe(
      new Date(2026, 11, 10, 10, 15).toISOString()
    )
    expect(useToastStore.getState().items.at(-1)?.title).toMatch(/已改期/)
  })

  test('别人组织的会不动', async () => {
    state.events = state.events.map((o) => ({ ...o, organizer: 'boss@example.test' }))
    const { container } = renderLayout()
    await waitFor(() => expect(container.querySelector('.evt')).toBeTruthy())
    await act(async () => {})
    press('j')
    fireEvent.keyDown(document.body, { key: 'ArrowDown', altKey: true })
    expect(useCalendarTimeOverrides.getState().overrides).toEqual({})
  })
})

describe('「在日历中查看」', () => {
  test.each([
    ['America/Los_Angeles', 10],
    ['Asia/Shanghai', 8]
  ])('每天一场的全天日程：%s 定位到当天那一场，不是相邻那天', (tz, neighbour) => {
    vi.stubEnv('TZ', tz)
    vi.setSystemTime(new Date(2026, 11, 9, 7))
    state.view = 'today'
    // 日视图按本地零点取数，会带上相邻一天的场次。
    state.events = [neighbour, 9].map((day) => ({
      ...occ(day, day, 0),
      ical_uid: 'uid-daily',
      is_all_day: true,
      occurrence_start_iso: new Date(Date.UTC(2026, 11, day)).toISOString(),
      occurrence_end_iso: new Date(Date.UTC(2026, 11, day + 1)).toISOString()
    }))
    useCalendarFocus.getState().request({
      dateIso: new Date(2026, 11, 9).toISOString(),
      icalUid: 'uid-daily',
      recurrenceId: null,
      openDrawer: true
    })
    renderLayout()
    expect(drawer()).toBe('会 9')
  })
})

describe('切视图', () => {
  test('选中的会保留，新视图翻到它那一天', () => {
    renderLayout()
    press('j')
    press('j')
    press('Enter')
    press('g')
    press('d')
    expect(navigate).toHaveBeenCalledWith({ search: { view: 'today' } })
    expect(useCalendarView.getState().currentDate.getDate()).toBe(10)
    expect(drawer()).toBe('会 3')
  })

  test('翻到别的周之后再切视图，不会跳回原来那场会', () => {
    renderLayout()
    press('j')
    press('ArrowRight')
    state.events = []
    press('g')
    press('m')
    expect(useCalendarView.getState().currentDate.getDate()).toBe(16)
  })

  test('没指定视图 → 用上次的；存的值不认识 → 周视图', () => {
    state.view = 'month'
    const { rerender, container } = renderLayout()
    state.view = undefined
    rerender()
    expect(container.querySelector('.m-cell')).toBeTruthy()
    cleanup()
    useCalendarView.setState({ lastView: 'year' })
    expect(renderLayout().container.querySelector('.hour-cell')).toBeTruthy()
  })
})

test('N 从正在看的日期新建（全局的新建表单）', () => {
  useCalendarView.setState({ currentDate: new Date(2026, 11, 17) })
  renderLayout()
  press('n')
  expect(useNewEventStore.getState().request?.start).toEqual(new Date(2026, 11, 17, 9))
  act(() => closeNewEvent())
})

test('同步失败：状态栏说清原因，点「重试」立即同步', () => {
  state.sync = [{ ...state.sync[0], last_error: 'ConnectionError: refused' }]
  renderLayout()
  expect(screen.getByText('同步失败：连不上 Exchange 日历')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(trigger).toHaveBeenCalledWith({ full: true })
})

test('登录失效：状态栏的动作是「去重新登录」，打开「设置 → 账户与同步」', () => {
  state.sync = [{ ...state.sync[0], last_error: 'CalDAV 401 Unauthorized' }]
  renderLayout()
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '去重新登录' }))
  expect(navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'accounts' } })
  expect(trigger).not.toHaveBeenCalled()
})

test('筛选按钮：邮箱日历整组关掉时如实显示，菜单里能直接开回来', () => {
  useCalendarView.setState({ sources: { ...DEFAULT_SOURCE_TOGGLES, mail: false } })
  renderLayout()
  fireEvent.click(screen.getByRole('button', { name: '邮箱日历已隐藏' }))
  fireEvent.click(within(screen.getByRole('menu')).getByText('显示邮箱日历'))
  expect(useCalendarView.getState().sources.mail).toBe(true)
  expect(screen.getByRole('button', { name: '全部日历' })).toBeTruthy()
})

test('视图菜单：标出当前视图和键位，选一项就切过去', () => {
  renderLayout()
  fireEvent.click(screen.getByRole('button', { name: '周' }))
  const items = within(screen.getByRole('menu')).getAllByRole('menuitemradio')
  expect(items.map((el) => el.getAttribute('aria-checked'))).toEqual([
    'false',
    'true',
    'false',
    'false'
  ])
  expect(items[2].textContent).toMatch(/月.*G.*M/)
  fireEvent.click(items[2])
  expect(navigate).toHaveBeenCalledWith({ search: { view: 'month' } })
})

test('⌘K：登记日历命令，当前视图不列；有马上要开的会时能直接加入；弹窗盖着时撤下', () => {
  const commands = (): string[] =>
    useCommandContext.getState().registrations.flatMap((r) => r.commands.map((c) => c.label))
  renderLayout()
  // 一个「日历」组，不再分成两组同名的。
  expect(useCommandContext.getState().registrations.map((r) => r.title)).toEqual(['日历'])
  expect(commands()).toEqual([
    '新建日程',
    '跳到今天',
    '跳到日期…',
    '上一段时间',
    '下一段时间',
    '切到日视图',
    '切到月视图',
    '切到列表视图',
    '切到周期会议视图',
    '立即同步日历'
  ])
  const release = useCalendarView.getState().holdBlockingOverlay
  let undo = (): void => {}
  act(() => void (undo = release()))
  expect(commands()).toEqual([])
  act(() => undo())
  cleanup()

  state.events = [{ ...occ(9, 9, 8), url: 'https://teams.microsoft.com/l/meetup-join/abc' }]
  renderLayout()
  expect(commands()[0]).toBe('加入会议「会 9」')
})

test('⌘K：周期会议表没有时间轴，不列跳到今天、上一段、下一段', () => {
  state.view = 'recurring'
  renderLayout()
  const labels = useCommandContext
    .getState()
    .registrations.flatMap((r) => r.commands.map((c) => c.label))
  expect(labels).toEqual([
    '新建日程',
    '切到日视图',
    '切到周视图',
    '切到月视图',
    '切到列表视图',
    '立即同步日历'
  ])
})

test('⌘K：列表视图从今天起，与工具栏一样不列跳到今天、上一段、下一段', () => {
  state.view = 'agenda'
  renderLayout()
  const labels = useCommandContext
    .getState()
    .registrations.flatMap((r) => r.commands.map((c) => c.label))
  expect(labels).not.toContain('跳到今天')
  expect(labels).not.toContain('上一段时间')
  expect(labels).not.toContain('下一段时间')
})

test('列表视图没有日期可翻：T、←、→ 不改当前日期，「今天」按钮也不提示 T', () => {
  state.view = 'agenda'
  const before = new Date(2026, 11, 20)
  useCalendarView.setState({ currentDate: before })
  renderLayout()
  for (const key of ['t', 'ArrowLeft', 'ArrowRight']) press(key)
  expect(useCalendarView.getState().currentDate.getTime()).toBe(before.getTime())
  expect(screen.getByRole('button', { name: '今天' }).getAttribute('aria-keyshortcuts')).toBeNull()
})

test('周视图的「今天」按钮提示 T', () => {
  renderLayout()
  expect(screen.getByRole('button', { name: '今天' }).getAttribute('aria-keyshortcuts')).toBe('T')
})

describe('「周期会议」表', () => {
  test('收在「更多」里，选了就切过去；在那个视图时标出勾选', () => {
    renderLayout()
    const openMore = (): HTMLElement => {
      fireEvent.click(screen.getByRole('button', { name: '更多' }))
      return within(screen.getByRole('menu')).getByRole('menuitemradio', { name: /周期会议/ })
    }
    const item = openMore()
    expect(item.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(item)
    expect(navigate).toHaveBeenCalledWith({ search: { view: 'recurring' } })
    cleanup()
    state.view = 'recurring'
    renderLayout()
    expect(openMore().getAttribute('aria-checked')).toBe('true')
  })

  test('不记成「上次的视图」：下次进日历还是时间视图', () => {
    useCalendarView.setState({ lastView: 'month' })
    state.view = 'recurring'
    renderLayout()
    expect(useCalendarView.getState().lastView).toBe('month')
  })
})

test('状态栏：数量用中文说；详情点开才出现，只列三行，其余在「技术详情」里', async () => {
  renderLayout()
  expect(screen.getByText('本周 3 个日程')).toBeTruthy()
  expect(await screen.findByText('0 个周期会议')).toBeTruthy()
  expect(document.querySelector('.statusbar')!.textContent).not.toMatch(/events|recurring/)
  fireEvent.click(screen.getByRole('button', { name: '同步详情' }))
  const pop = await screen.findByRole('dialog', { name: '同步详情' })
  expect([...pop.querySelectorAll('.sb-pop-main .k')].map((el) => el.textContent)).toEqual([
    '上次同步',
    '同步范围',
    '日历'
  ])
  const toggle = within(pop).getByRole('button', { name: '技术详情' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(pop.querySelector('.sb-pop-main')!.textContent).not.toMatch(/ctag|DavMail|schema/)
})

describe('状态栏日程数：数的是当前视图这段时间里看得见的', () => {
  test('翻到下一周：说「这一周」，只数那一周的', () => {
    state.events = [occ(1, 8, 10), occ(2, 15, 10), occ(3, 16, 10)]
    renderLayout()
    expect(screen.getByText('本周 1 个日程')).toBeTruthy()
    press('ArrowRight')
    expect(screen.getByText('这一周 2 个日程')).toBeTruthy()
  })

  test('月视图说「本月」；关掉的日历里的不算', () => {
    state.view = 'month'
    state.events = [occ(1, 8, 10), occ(2, 20, 10, '家里'), occ(3, 31, 10)]
    renderLayout()
    expect(screen.getByText('本月 3 个日程')).toBeTruthy()
    act(() => useCalendarView.getState().setSelectedMembers('mail', ['工作', '家里'], ['工作']))
    expect(screen.getByText('本月 2 个日程')).toBeTruthy()
  })

  test('列表视图与工具栏同一说法「未来 14 天」，不算今天以前的', () => {
    state.view = 'agenda'
    state.events = [occ(1, 8, 10), occ(2, 9, 10), occ(3, 22, 10), occ(4, 23, 10)]
    renderLayout()
    expect(screen.getByText('未来 14 天 2 个日程')).toBeTruthy()
  })

  test('周期会议表不显示日程数', () => {
    state.view = 'recurring'
    renderLayout()
    expect(document.querySelector('.statusbar')!.textContent).not.toMatch(/个日程/)
  })
})

test('同步失败的原文不进状态栏，只在「技术详情」里给「复制详情」', async () => {
  state.sync = [{ ...state.sync[0], last_error: 'ConnectionError: refused' }]
  renderLayout()
  fireEvent.click(screen.getByRole('button', { name: '同步详情' }))
  const pop = await screen.findByRole('dialog', { name: '同步详情' })
  fireEvent.click(within(pop).getByRole('button', { name: '技术详情' }))
  expect(pop.textContent).not.toMatch(/ConnectionError/)
  expect(within(pop).getByRole('button', { name: /复制详情|common\.copyDetails/ })).toBeTruthy()
})

describe('跳到某一天', () => {
  const pickDay = (label: string): void =>
    void fireEvent.click(
      within(screen.getByRole('group', { name: 'matters.datePicker.grid' })).getByRole('button', {
        name: label
      })
    )

  test('点期间标题打开日期选择；选中哪天就跳到那天，视图不变；Esc 关掉', async () => {
    state.view = 'month'
    useCalendarView.setState({ currentDate: new Date(2026, 11, 15) })
    renderLayout()
    fireEvent.click(screen.getByRole('button', { name: '2026 年 12 月' }))
    pickDay(new Date(2026, 11, 24).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }))
    expect(useCalendarView.getState().currentDate.getDate()).toBe(24)
    expect(navigate).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('group', { name: 'matters.datePicker.grid' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '2026 年 12 月' }))
    expect(screen.getByRole('group', { name: 'matters.datePicker.grid' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'matters.datePicker.grid' })).toBeNull())
  })

  test('⌘K「跳到日期…」打开同一个日期选择；列表视图里不提供', () => {
    state.view = 'week'
    renderLayout()
    const command = (): { enabled?: boolean; run: () => unknown } | undefined =>
      useCommandContext
        .getState()
        .registrations.flatMap((r) => r.commands)
        .find((c) => c.label === '跳到日期…')
    act(() => void command()!.run())
    expect(screen.getByRole('group', { name: 'matters.datePicker.grid' })).toBeTruthy()
    cleanup()
    state.view = 'agenda'
    renderLayout()
    expect(command()).toBeUndefined()
  })
})
