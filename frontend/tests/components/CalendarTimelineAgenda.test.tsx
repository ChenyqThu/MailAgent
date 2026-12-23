// @vitest-environment happy-dom
//
// task 08-27 P5 — 日/周时间轴的三源聚合接线: ① 三源条目按形态渲染 (mail 定时
// → 按时长画高的卡片 / hot 源色, matter·agent 时间点 → 同一种卡片, 一行高,
// 全天 → 置顶 .m-band 色带); ② 点击分流 (mail → onSelect 上抛缓存 occurrence,
// matter / agent → 投影槽位开详情抽屉, P4d 起不再直接跳域); ③ 勾选接线 —— 三个视图都把 calendar-view
// store 的组开关与成员排除集传进 useCalendarAgenda。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

import type { AgendaEntry, CalendarEventOccurrence } from '../../src/shared/api/types'

const { agendaSpy, agendaState, eventsState, openSpy, navSpy } = vi.hoisted(() => ({
  agendaSpy: vi.fn(),
  agendaState: { data: [] as AgendaEntry[] },
  eventsState: { data: [] as CalendarEventOccurrence[] },
  openSpy: vi.fn(),
  navSpy: vi.fn()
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
      data: eventsState.data,
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn()
    }),
    // 空态分支的 CalendarViewEmpty 会查同步链路 — 走 mock 免掉 useMailApi 依赖。
    useCalendarSyncStatus: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
    useCalendarSyncTrigger: () => ({ trigger: vi.fn(), isPending: false })
  }
})

vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  useCalendarAgenda: (...args: unknown[]) => {
    agendaSpy(...args)
    return {
      data: agendaState.data,
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn()
    }
  },
  localOlsonTz: () => 'UTC'
}))

vi.mock('@shared/components/matters/navigation', () => ({
  useMatterNavigation: { getState: () => ({ open: openSpy }) }
}))

vi.mock('@shared/navigation/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/shared/navigation/registry')>()
  return { ...actual, navigateToNavEntry: navSpy }
})

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return { ...actual, useNavigate: () => vi.fn() }
})

import { DayView } from '../../src/shared/components/calendar/views/DayView'
import { MonthView } from '../../src/shared/components/calendar/views/MonthView'
import { WeekView } from '../../src/shared/components/calendar/views/WeekView'
import { CARD_MIN_HEIGHT_PX } from '../../src/shared/components/calendar/lib/dayColumns'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/key-nav'
import { HOUR_PX } from '../../src/shared/components/calendar/lib/timeGrid'
import { useAgendaDetail } from '../../src/shared/state/calendar-agenda-detail'
import {
  useCalendarView,
  DEFAULT_SOURCE_TOGGLES,
  emptyExclusions
} from '../../src/shared/state/calendar-view'

function todayAt(hour: number, minute = 0): Date {
  const d = new Date()
  d.setHours(hour, minute, 0, 0)
  return d
}

function mkOcc(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 3,
    ical_uid: 'uid-tl-3',
    recurrence_id: null,
    sequence: 0,
    summary: '普通会',
    occurrence_start_iso: todayAt(10).toISOString(),
    occurrence_end_iso: todayAt(11).toISOString(),
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: 'Work',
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

let seq = 0
function mkEntry(over: Partial<AgendaEntry>): AgendaEntry {
  seq += 1
  return {
    id: `tl-${seq}`,
    source: 'mail',
    hot: false,
    title: `条目 ${seq}`,
    startIso: todayAt(9).toISOString(),
    endIso: todayAt(10).toISOString(),
    allDay: false,
    multiDay: false,
    ...over
  }
}

afterEach(() => {
  cleanup()
  agendaSpy.mockReset()
  useAgendaDetail.getState().close()
  openSpy.mockReset()
  navSpy.mockReset()
  agendaState.data = []
  eventsState.data = []
  useCalendarView.setState({
    sources: { ...DEFAULT_SOURCE_TOGGLES },
    excluded: emptyExclusions()
  })
})

describe('WeekView 三源渲染 (P5)', () => {
  test('mail 定时块 (含 hot 源色) + matter/agent 一行高的卡片 + 全天置顶色带', () => {
    eventsState.data = [mkOcc()]
    agendaState.data = [
      mkEntry({
        title: '普通会',
        eventId: 3,
        icalUid: 'uid-tl-3',
        startIso: todayAt(10).toISOString(),
        endIso: todayAt(11).toISOString(),
        calendarName: 'Work'
      }),
      mkEntry({
        title: '重要会',
        hot: true,
        eventId: 4,
        startIso: todayAt(13).toISOString(),
        endIso: todayAt(14).toISOString()
      }),
      mkEntry({
        source: 'matter',
        title: '交付截止',
        matterId: 'MAT-9',
        startIso: todayAt(15).toISOString(),
        endIso: null
      }),
      mkEntry({
        source: 'agent',
        title: '早间巡检',
        agentId: 'agent-1',
        startIso: todayAt(8).toISOString(),
        endIso: null
      }),
      mkEntry({
        title: '全天占位',
        allDay: true,
        startIso: todayAt(0).toISOString(),
        endIso: todayAt(23).toISOString()
      })
    ]
    const { container } = render(<WeekView onSelect={vi.fn()} />)

    const blocks = container.querySelectorAll('.evt')
    // 按时间先后画，键盘 Tab 的顺序和看到的一致
    expect(Array.from(blocks).map((b) => b.getAttribute('data-src'))).toEqual([
      'agent',
      'mail',
      'hot',
      'matter'
    ])

    // 只有时刻的条目: 源色 + 标题 + 时间, top 按时刻换算, 不撑假时长
    const matterCard = container.querySelector('.evt[data-src="matter"]') as HTMLElement
    expect(matterCard.textContent).toContain('交付截止')
    expect(matterCard.textContent).toContain('15:00')
    expect(matterCard.style.top).toBe(`${15 * HOUR_PX}px`)
    expect(matterCard.style.height).toBe(`${CARD_MIN_HEIGHT_PX}px`)

    // 全天条目 → 置顶色带
    const band = container.querySelector('.m-band') as HTMLElement
    expect(band).toBeTruthy()
    expect(band.textContent).toBe('全天占位')
  })

  // P4d 起三源都先开详情抽屉: matter / agent 落 calendar-agenda-detail 的投影槽位,
  // 去源头的按钮在抽屉脚上 —— 点一格不再把人从当前视图甩走。
  test('点击分流: matter / agent → 投影槽位且不导航, mail → onSelect 缓存 occurrence', () => {
    const occ = mkOcc()
    eventsState.data = [occ]
    const onSelect = vi.fn()
    agendaState.data = [
      mkEntry({
        eventId: 3,
        icalUid: 'uid-tl-3',
        startIso: todayAt(10).toISOString(),
        endIso: todayAt(11).toISOString()
      }),
      mkEntry({
        source: 'matter',
        matterId: 'MAT-9',
        startIso: todayAt(15).toISOString(),
        endIso: null
      }),
      mkEntry({
        source: 'agent',
        agentId: 'agent-1',
        startIso: todayAt(8).toISOString(),
        endIso: null
      })
    ]
    const { container } = render(<WeekView onSelect={onSelect} />)

    fireEvent.click(container.querySelector('.evt[data-src="matter"]')!)
    expect(useAgendaDetail.getState().entry?.matterId).toBe('MAT-9')
    expect(openSpy).not.toHaveBeenCalled()
    expect(navSpy).not.toHaveBeenCalled()

    fireEvent.click(container.querySelector('.evt[data-src="agent"]')!)
    expect(useAgendaDetail.getState().entry?.agentId).toBe('agent-1')
    expect(navSpy).not.toHaveBeenCalled()

    // 投影让位: 再点原来开着的那场时 occurrence 没换, 抽屉那一层不会替它让位。
    fireEvent.click(container.querySelector('.evt[data-src="mail"]')!)
    expect(onSelect).toHaveBeenCalledTimes(1)
    // 缓存命中 → 上抛的是同一个 occurrence 对象 (drawer 拿到全量字段)
    expect(onSelect.mock.calls[0][0]).toBe(occ)
    expect(useAgendaDetail.getState().entry).toBeNull()
  })
})

describe('WeekView 一天里日程很多', () => {
  // happy-dom 不排版, 给日列一个宽度: 68px 放得下两列。
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(68)
  })
  afterEach(() => vi.restoreAllMocks())

  const meeting = (id: number, title: string, minute = 0): CalendarEventOccurrence =>
    mkOcc({
      id,
      ical_uid: `uid-${id}`,
      summary: title,
      occurrence_start_iso: todayAt(10, minute).toISOString(),
      occurrence_end_iso: todayAt(11).toISOString()
    })
  const entryOf = (occ: CalendarEventOccurrence): AgendaEntry =>
    mkEntry({
      title: occ.summary,
      eventId: occ.id,
      icalUid: occ.ical_uid,
      startIso: occ.occurrence_start_iso,
      endIso: occ.occurrence_end_iso
    })

  test('放不下的合成「+N」, 点开列出这一组全部条目, 点一条就打开它', () => {
    const occs = [meeting(1, '甲'), meeting(2, '乙', 10), meeting(3, '丙', 20)]
    eventsState.data = occs
    agendaState.data = [
      ...occs.map(entryOf),
      mkEntry({
        source: 'matter',
        title: '同刻截止',
        matterId: 'MAT-3',
        startIso: todayAt(10, 20).toISOString(),
        endIso: null
      }),
      mkEntry({ title: '下午另一场', startIso: todayAt(15).toISOString(), endIso: null })
    ]
    const onSelect = vi.fn()
    const { container, getByRole } = render(<WeekView onSelect={onSelect} />)

    expect(container.querySelectorAll('.evt')).toHaveLength(3)
    const fold = getByRole('button', { name: '还有 3 项' })
    expect(fold.textContent).toBe('+3')

    fireEvent.click(fold)
    const rows = Array.from(getByRole('dialog').querySelectorAll('.m-evt'))
    expect(rows.map((r) => r.querySelector('.m-evt-title')?.textContent)).toEqual([
      '甲',
      '乙',
      '丙',
      '同刻截止'
    ])
    fireEvent.click(rows[2])
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(occs[2])
  })

  test('选中的那条收在「+N」里: 「+N」和浮层里那一行都标出来', () => {
    const occs = [meeting(1, '甲'), meeting(2, '乙', 10), meeting(3, '丙', 20)]
    eventsState.data = occs
    agendaState.data = occs.map(entryOf)
    const { container, getByRole } = render(
      <WeekView onSelect={vi.fn()} selectedKey={occurrenceKey(occs[2])} />
    )
    const selected = container.querySelectorAll('.is-selected')
    expect(Array.from(selected).map((el) => el.textContent)).toEqual(['+2'])
    fireEvent.click(selected[0])
    expect(getByRole('dialog').querySelector('.is-selected')?.textContent).toContain('丙')
  })

  test('打开的是事项: 收着它的「+N」标出来, 邮箱日程的选中让给它', () => {
    const occs = [meeting(1, '甲'), meeting(2, '乙', 10)]
    const due = mkEntry({
      id: 'matter:MAT-3',
      source: 'matter',
      title: '同刻截止',
      matterId: 'MAT-3',
      startIso: todayAt(10, 20).toISOString(),
      endIso: null
    })
    eventsState.data = occs
    agendaState.data = [...occs.map(entryOf), due]
    const { container } = render(
      <WeekView onSelect={vi.fn()} selectedKey={occurrenceKey(occs[0])} />
    )
    const selected = (): (string | null)[] =>
      Array.from(container.querySelectorAll('.is-selected'), (el) => el.textContent)
    expect(selected()).toEqual([expect.stringContaining('甲')])
    act(() => useAgendaDetail.getState().open(due))
    expect(selected()).toEqual(['+2'])
    act(() => useAgendaDetail.getState().close())
    expect(selected()).toEqual([expect.stringContaining('甲')])
  })

  test('全天行超过三行收起, 点「还有 N 项」展开, 再收起', () => {
    const today = new Date()
    const utcDay = (offset: number): string =>
      new Date(
        Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + offset)
      ).toISOString()
    agendaState.data = Array.from({ length: 5 }, (_, i) =>
      mkEntry({ title: `全天 ${i}`, allDay: true, startIso: utcDay(0), endIso: utcDay(1) })
    )
    const { container, getByRole, queryByRole } = render(<WeekView onSelect={vi.fn()} />)
    const count = (): number => container.querySelectorAll('.m-band').length

    expect(count()).toBe(2)
    fireEvent.click(getByRole('button', { name: '还有 3 项' }))
    expect(count()).toBe(5)
    fireEvent.click(getByRole('button', { name: '收起' }))
    expect(count()).toBe(2)

    agendaState.data = agendaState.data.slice(0, 3)
    cleanup()
    const three = render(<WeekView onSelect={vi.fn()} />)
    expect(three.container.querySelectorAll('.m-band')).toHaveLength(3)
    expect(queryByRole('button', { name: /还有/ })).toBeNull()
  })
})

describe('勾选接线 — 三个视图都把 store 的组开关 + 成员排除集传进 agenda hook', () => {
  // dogfood 轮 2: 「按日历筛选」下拉与二级栏日历源树收敛成同一份 store 状态,
  // 视图不再收 selectedCalendars prop, 直接读 store (月视图曾把筛选 prop 掐掉,
  // 这里换成锁住 store 两个字段都传到位, 不再回退)。
  test.each([
    ['WeekView', () => <WeekView onSelect={vi.fn()} />],
    ['DayView', () => <DayView onSelect={vi.fn()} />],
    ['MonthView', () => <MonthView onSelect={vi.fn()} />]
  ])('%s', (_name, make) => {
    useCalendarView.setState({
      sources: { mail: true, matter: false, agent: true },
      excluded: { mail: new Set(['Team']), matter: new Set(), agent: new Set(['a-9']) }
    })
    render(make())
    expect(agendaSpy).toHaveBeenCalled()
    expect(agendaSpy.mock.calls[0][1]).toEqual({ mail: true, matter: false, agent: true })
    expect(agendaSpy.mock.calls[0][3]).toEqual({
      mail: new Set(['Team']),
      matter: new Set(),
      agent: new Set(['a-9'])
    })
  })
})
