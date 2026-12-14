// @vitest-environment happy-dom
//
// Phase 4·#4 + #2 — EventFormModal 交互链组件测试 (testing-library + happy-dom).
// 聚焦数据安全 L3: 编辑事件改与会者的 dirty 行为 (保留/清空/替换) — 验证
// 用户交互 → attendeesDirty → 提交组装 opts 的完整连线 (resolveAttendeesUpdate
// 纯逻辑已在 tests/shared/attendees.test.ts 单测; 这里测组件把交互接到它的连线).
// 外加 create 基本路径 + 全天 toggle 触摸链.
//
// 用非周期 edit 事件 (detail.rrule='') → isRecurring=false → 提交不弹 scope dialog,
// 直接走"改整系列"分支, 聚焦测 attendees 三态.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

// hoisted spies (vi.mock factory 在 hoist 后引用).
const { eventCreate, eventUpdate, syncTrigger, stableDetail, masterDetail, stableNames } = vi.hoisted(() => ({
  syncTrigger: vi.fn(),
  eventCreate: vi.fn(),
  eventUpdate: vi.fn(),
  // 稳定引用: useCalendarEvent 返回的 data (= EventFormModal 的 detail) 必须跨
  // render 引用不变. 否则 detail effect (deps 含 detail) 每次 render 都触发
  // setRruleState → re-render → detail 又新 → 无限循环 → vitest hang.
  // (生产里 react-query 在 staleTime 内 data 引用稳定, 故仅测试 mock 需注意.)
  stableDetail: { rrule: '', description: '', attendees: [] } as Record<string, unknown>,
  /** 打开的是单独改过的那一场（例外行）时，按主事件查到的详情；没设 rrule 就跟 stableDetail 一样。 */
  masterDetail: { ical_uid: 'uid-edit-1', recurrence_id: null, rrule: '' } as Record<string, unknown>,
  stableNames: ['日历'] as string[]
}))

vi.mock('react-i18next', () => ({
  // EventFormModal 用 t(key, defaultString) / t(key, defaultString, opts);
  // identity mock 返回 defaultString (忽略插值, 测试只按默认中文文案定位).
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown) => (typeof dflt === 'string' ? dflt : _k)
  })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { eventCreate, eventUpdate, syncTrigger } })
}))

// 避开 useCalendarEvent/Names 的 useQuery 异步: 直接返回非周期 detail.
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: (q: { recurrenceId: string | null } | null) => ({
    data: q !== null && q.recurrenceId === null && masterDetail.rrule !== '' ? masterDetail : stableDetail,
    isLoading: false
  }),
  useCalendarNames: () => ({ data: stableNames, isLoading: false })
}))

import { EventFormModal } from '../../src/shared/components/calendar/EventFormModal'
import { RESCHEDULE_PENDING_SCOPE } from '../../src/shared/components/calendar/hooks/useEventReschedule'
import {
  __resetEventDrafts,
  eventDraftKey,
  peekEventDraft
} from '../../src/shared/components/calendar/lib/eventFormDrafts'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'
import {
  __resetDeferredCommits,
  deferCommit,
  flushDeferredCommits
} from '../../src/shared/lib/deferredCommit'
import { useCalendarView } from '../../src/shared/state/calendar-view'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

function renderModal(
  occurrence: CalendarEventOccurrence | null,
  onClose: () => void = () => {},
  extra: { defaultStart?: Date; defaultAllDay?: boolean } = {}
): void {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  })
  render(
    <QueryClientProvider client={qc}>
      <EventFormModal open onClose={onClose} occurrence={occurrence} {...extra} />
    </QueryClientProvider>
  )
}

function makeOccurrence(
  over: Partial<CalendarEventOccurrence> = {}
): CalendarEventOccurrence {
  return {
    id: 1,
    ical_uid: 'uid-edit-1',
    recurrence_id: null,
    sequence: 0,
    summary: '周会',
    occurrence_start_iso: '2026-06-01T09:00:00+00:00',
    occurrence_end_iso: '2026-06-01T10:00:00+00:00',
    is_recurrence_instance: false,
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

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetEventDrafts()
  __resetToastStore()
  useCalendarTimeOverrides.getState()._reset()
  syncTrigger.mockReset().mockResolvedValue({})
  eventCreate.mockReset().mockResolvedValue({})
  eventUpdate.mockReset().mockResolvedValue({})
  // 阶段1·1.4 测试会改 description; 保持引用稳定只重置字段
  stableDetail.description = ''
})

describe('EventFormModal — create 触摸链', () => {
  test('填标题 + 创建 → eventCreate 收到 summary', async () => {
    renderModal(null)
    fireEvent.change(screen.getByPlaceholderText('日程标题'), {
      target: { value: '测试会议' }
    })
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
    expect(eventCreate.mock.calls[0][0].summary).toBe('测试会议')
  })

  test('全天 toggle → eventCreate isAllDay=true (Phase 4·#2)', async () => {
    renderModal(null)
    fireEvent.change(screen.getByPlaceholderText('日程标题'), {
      target: { value: '假期' }
    })
    fireEvent.click(screen.getByRole('checkbox')) // 全天 toggle (唯一 checkbox)
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
    expect(eventCreate.mock.calls[0][0].isAllDay).toBe(true)
  })
})

describe('EventFormModal — edit 与会者 dirty (Phase 4·#4 数据安全)', () => {
  test('不碰与会者 → eventUpdate 不带 attendees / clearAttendees (保留)', async () => {
    renderModal(makeOccurrence({ attendees: [{ email: 'alice@x.com', name: 'Alice' }] }))
    fireEvent.click(screen.getByText('保存'))
    expect(eventUpdate).not.toHaveBeenCalled()
    flushDeferredCommits()
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts).not.toHaveProperty('attendees')
    expect(opts).not.toHaveProperty('clearAttendees')
  })

  test('删光与会者 chip → eventUpdate clearAttendees=true (清空)', async () => {
    renderModal(makeOccurrence({ attendees: [{ email: 'alice@x.com', name: 'Alice' }] }))
    fireEvent.click(screen.getByLabelText('移除 {email}')) // × 删唯一 chip
    fireEvent.click(screen.getByText('保存'))
    flushDeferredCommits()
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts.clearAttendees).toBe(true)
    expect(opts).not.toHaveProperty('attendees')
  })

  test('加与会者 chip → eventUpdate attendees 替换 (含新 chip)', async () => {
    renderModal(makeOccurrence({ attendees: [] }))
    const input = screen.getByLabelText('与会者')
    fireEvent.change(input, { target: { value: 'bob@x.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(screen.getByText('保存'))
    flushDeferredCommits()
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts.attendees).toEqual([{ email: 'bob@x.com' }])
    expect(opts).not.toHaveProperty('clearAttendees')
  })
})

describe('EventFormModal — 有与会者的会议：保存先进撤销窗口', () => {
  test('关表单、先按新标题显示；撤销 = 请求从没发出，内容留成草稿', async () => {
    const onClose = vi.fn()
    const occ = makeOccurrence({ attendees: [{ email: 'alice@x.com', name: 'Alice' }] })
    renderModal(occ, onClose)
    fireEvent.change(screen.getByPlaceholderText('日程标题'), { target: { value: '周会（改）' } })
    fireEvent.click(screen.getByText('保存'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(eventUpdate).not.toHaveBeenCalled()
    expect(useToastStore.getState().items[0]?.title).toBe(
      '「{title}」的修改 {seconds} 秒后保存并通知与会者'
    )
    expect(useToastStore.getState().items[0]?.detail).toBe('撤销则不会发出')
    expect(useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]?.summary).toBe(
      '周会（改）'
    )
    const undo = useToastStore.getState().items[0]?.action
    expect(undo).toBeTruthy()
    undo!.onClick()
    flushDeferredCommits()
    await Promise.resolve()
    expect(eventUpdate).not.toHaveBeenCalled()
    expect(useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]).toBeUndefined()
    expect(peekEventDraft(eventDraftKey(occ))?.summary).toBe('周会（改）')
  })

  test('加了与会者、改了描述：撤销窗口里按新名单和新描述显示，再打开编辑也是新描述', async () => {
    const occ = makeOccurrence({
      attendees: [{ email: 'alice@x.com', name: 'Alice', response: 'ACCEPTED' }]
    })
    renderModal(occ)
    const input = screen.getByLabelText('与会者')
    fireEvent.change(input, { target: { value: 'bob@x.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: '新议程' } })
    fireEvent.click(screen.getByText('保存'))
    expect(eventUpdate).not.toHaveBeenCalled()
    const ov = useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]
    expect(ov?.description).toBe('新议程')
    expect(ov?.attendees).toEqual([
      { email: 'alice@x.com', name: 'Alice', response: 'ACCEPTED' },
      { email: 'bob@x.com', name: null }
    ])
    cleanup()
    renderModal(occ)
    await waitFor(() =>
      expect((screen.getByLabelText('描述') as HTMLTextAreaElement).value).toBe('新议程')
    )
  })

  test('没有与会者的日程照旧直接保存', async () => {
    renderModal(makeOccurrence())
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
  })
})

describe('EventFormModal — 表单表达不了的重复规则', () => {
  afterEach(() => {
    stableDetail.rrule = ''
  })

  test('只读显示，不预填成简化规则；不解锁就不提交 rrule', async () => {
    stableDetail.rrule = 'FREQ=MONTHLY;BYDAY=2TU'
    renderModal(makeOccurrence())
    expect(await screen.findByText(/（这里不能修改）/)).toBeTruthy()
    expect(screen.queryByLabelText('重复间隔')).toBeNull()
    fireEvent.click(screen.getByText('保存'))
    fireEvent.click(await screen.findByRole('button', { name: /整个系列/ }))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0]).not.toHaveProperty('rrule')
  })

  test('从单独改过的那一场打开：按主事件的规则锁住，不预填成「不重复」', async () => {
    masterDetail.rrule = 'FREQ=MONTHLY;BYDAY=2TU'
    try {
      renderModal(makeOccurrence({ recurrence_id: '20260601T090000Z' }))
      expect(await screen.findByText(/（这里不能修改）/)).toBeTruthy()
      expect(screen.queryByLabelText('重复间隔')).toBeNull()
    } finally {
      masterDetail.rrule = ''
    }
  })

  test('点「改成简单规则」才出现控件，并说明会替换原规则', async () => {
    stableDetail.rrule = 'FREQ=MONTHLY;BYDAY=2TU'
    renderModal(makeOccurrence())
    fireEvent.click(await screen.findByRole('button', { name: '改成简单规则' }))
    expect(screen.getByText('保存后会替换原来的重复规则。')).toBeTruthy()
    expect(screen.queryByText(/（这里不能修改）/)).toBeNull()
  })

  test('表单表达得了的规则照常可编辑', async () => {
    stableDetail.rrule = 'FREQ=WEEKLY;BYDAY=MO'
    renderModal(makeOccurrence())
    await waitFor(() => expect(screen.getByTestId('rrule-summary')).toBeTruthy())
    expect(screen.queryByText(/（这里不能修改）/)).toBeNull()
  })
})

describe('EventFormModal — edit 描述回填 + dirty (阶段1·1.4 F15 数据安全)', () => {
  function descBox(): HTMLTextAreaElement {
    return screen.getByPlaceholderText('议程、备注、相关链接…') as HTMLTextAreaElement
  }

  test('detail.description 回填描述框; 不碰 → eventUpdate description=undefined (保留)', async () => {
    stableDetail.description = '原有议程'
    renderModal(makeOccurrence())
    await waitFor(() => expect(descBox().value).toBe('原有议程'))
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].description).toBeUndefined()
  })

  test('改描述 → eventUpdate 收到新值 (dirty 后回填不覆盖)', async () => {
    stableDetail.description = '原有议程'
    renderModal(makeOccurrence())
    await waitFor(() => expect(descBox().value).toBe('原有议程'))
    fireEvent.change(descBox(), { target: { value: '新议程' } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].description).toBe('新议程')
  })

  test('回填后删光描述 → eventUpdate description="" (显式清空, 非静默保留)', async () => {
    stableDetail.description = '原有议程'
    renderModal(makeOccurrence())
    await waitFor(() => expect(descBox().value).toBe('原有议程'))
    fireEvent.change(descBox(), { target: { value: '' } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    expect(eventUpdate.mock.calls[0][0].description).toBe('')
  })
})

describe('EventFormModal — 保存之后', () => {
  const toast = (): ReturnType<typeof useToastStore.getState>['items'][number] =>
    useToastStore.getState().items[0]
  const title = (): HTMLElement => screen.getByPlaceholderText('日程标题')

  test('新建成功：提示带「同步中」，立即触发一次同步', async () => {
    eventCreate.mockResolvedValue({ action: 'created', calendar_name: 'Work' })
    const onClose = vi.fn()
    renderModal(null, onClose)
    fireEvent.change(title(), { target: { value: '测试会议' } })
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect([toast().title, toast().detail]).toEqual(['已创建「{title}」', '同步中'])
    expect(syncTrigger).toHaveBeenCalledWith({ full: true, calendarName: 'Work' })
  })

  test('编辑成功：同步回来之前日历先显示新标题；同步失败不打扰', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    syncTrigger.mockRejectedValue(new Error('offline'))
    const occ = makeOccurrence()
    renderModal(occ)
    fireEvent.change(title(), { target: { value: '周会（改）' } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(error).toHaveBeenCalled())
    expect(useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]?.summary).toBe(
      '周会（改）'
    )
    expect(useToastStore.getState().items.map((i) => i.title)).toEqual(['已保存「{title}」'])
    error.mockRestore()
  })

  test('改回更早用过的时间：上一次改期留下的覆盖作废，同步后不会再跳走', async () => {
    const occ = makeOccurrence()
    const start = new Date(new Date(occ.occurrence_start_iso).getTime() - 3_600_000)
    const p = (n: number): string => String(n).padStart(2, '0')
    const local = `${start.getFullYear()}-${p(start.getMonth() + 1)}-${p(start.getDate())}T${p(start.getHours())}:${p(start.getMinutes())}`
    useCalendarTimeOverrides.getState().set(`${occ.id}-${start.toISOString()}`, {
      startIso: occ.occurrence_start_iso,
      endIso: occ.occurrence_end_iso
    })
    renderModal(occ)
    fireEvent.change(screen.getByLabelText('开始时间'), { target: { value: local } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() =>
      expect(Object.keys(useCalendarTimeOverrides.getState().overrides)).toEqual([
        occurrenceKey(occ)
      ])
    )
  })

  test('保存失败：表单开着，内容还在，日历不显示没存下来的改动', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    eventUpdate.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_CALDAV' }))
    const onClose = vi.fn()
    renderModal(makeOccurrence(), onClose)
    fireEvent.change(title(), { target: { value: '周会（改）' } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(toast()?.variant).toBe('error'))
    expect(toast().title).toBe('没能保存「{title}」：{cause}')
    expect(onClose).not.toHaveBeenCalled()
    expect(title()).toHaveProperty('value', '周会（改）')
    expect(useCalendarTimeOverrides.getState().overrides).toEqual({})
    error.mockRestore()
  })

  test('保存中按 Esc 或点 ×：不关，等结果出来', async () => {
    let finish: (value: unknown) => void = () => {}
    eventUpdate.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const onClose = vi.fn()
    renderModal(makeOccurrence(), onClose)
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('保存中…')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByLabelText('关闭'))
    expect(onClose).not.toHaveBeenCalled()
    finish({})
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  test('同一场还有没发出的拖动改期：先发改期，再发这次编辑', async () => {
    const order: string[] = []
    const occ = makeOccurrence()
    deferCommit({
      title: '已改期',
      hide: { scope: RESCHEDULE_PENDING_SCOPE, ids: [occurrenceKey(occ)] },
      commit: async () => void order.push('reschedule')
    })
    eventUpdate.mockImplementation(async () => void order.push('edit'))
    renderModal(occ)
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(order).toEqual(['reschedule', 'edit']))
  })
})

describe('EventFormModal — 新建的默认时间', () => {
  test('用调用方给的起点，默认一小时', async () => {
    renderModal(null, () => {}, { defaultStart: new Date(2026, 5, 18, 14, 15) })
    expect(screen.getByLabelText('开始时间')).toHaveProperty('value', '2026-06-18T14:15')
    expect(screen.getByLabelText('结束时间')).toHaveProperty('value', '2026-06-18T15:15')
  })

  test('全天：勾上「全天」，日期是那一天', async () => {
    renderModal(null, () => {}, { defaultStart: new Date(2026, 5, 18, 9), defaultAllDay: true })
    expect(screen.getByRole('checkbox')).toHaveProperty('checked', true)
    expect(screen.getByLabelText('开始时间')).toHaveProperty('value', '2026-06-18')
    expect(screen.getByLabelText('结束时间')).toHaveProperty('value', '2026-06-18')
  })
})

// 全天日程存 UTC 零点、结束不含当天；表单里看到的是日期，保存回去的写法不能变。
describe.each(['America/Los_Angeles', 'Asia/Shanghai', 'UTC'])('EventFormModal — 全天（%s）', (tz) => {
  beforeEach(() => vi.stubEnv('TZ', tz))
  afterEach(() => vi.unstubAllEnvs())

  const times = (): string[] =>
    ['开始时间', '结束时间'].map((l) => (screen.getByLabelText(l) as HTMLInputElement).value)
  const setTimes = (start: string, end: string): void => {
    fireEvent.change(screen.getByLabelText('开始时间'), { target: { value: start } })
    fireEvent.change(screen.getByLabelText('结束时间'), { target: { value: end } })
  }
  const save = async (): Promise<Record<string, unknown>> => {
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    return eventUpdate.mock.calls[0][0] as Record<string, unknown>
  }
  // 2026-03-08 是美国夏令时开始的那一天。
  const twoDays = makeOccurrence({
    is_all_day: true,
    occurrence_start_iso: '2026-03-07T00:00:00+00:00',
    occurrence_end_iso: '2026-03-09T00:00:00+00:00'
  })

  test('打开编辑显示自己的日期，不改直接保存也不会挪日子', async () => {
    renderModal(twoDays)
    expect(times()).toEqual(['2026-03-07', '2026-03-08'])
    expect(await save()).toMatchObject({
      startIso: '2026-03-07T00:00:00Z',
      endIso: '2026-03-09T00:00:00Z',
      isAllDay: true
    })
  })

  test('改日期：仍按 UTC 零点、结束不含当天写回，日历立即显示新日期', async () => {
    renderModal(twoDays)
    setTimes('2026-03-08', '2026-03-08')
    expect(await save()).toMatchObject({
      startIso: '2026-03-08T00:00:00Z',
      endIso: '2026-03-09T00:00:00Z',
      isAllDay: true
    })
    await waitFor(() =>
      expect(Object.values(useCalendarTimeOverrides.getState().overrides)[0]).toMatchObject({
        startIso: '2026-03-08T00:00:00.000Z',
        endIso: '2026-03-09T00:00:00.000Z',
        isAllDay: true
      })
    )
  })

  test('新建：选的日期就是存的日期', async () => {
    renderModal(null, () => {}, { defaultStart: new Date(2026, 10, 1, 20), defaultAllDay: true })
    expect(times()).toEqual(['2026-11-01', '2026-11-01'])
    fireEvent.change(screen.getByPlaceholderText('日程标题'), { target: { value: '假期' } })
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
    expect(eventCreate.mock.calls[0][0]).toMatchObject({
      startIso: '2026-11-01T00:00:00Z',
      endIso: '2026-11-02T00:00:00Z',
      isAllDay: true
    })
  })

  test('定时日程改成全天：留在它显示的那一天', async () => {
    renderModal(
      makeOccurrence({
        occurrence_start_iso: new Date(2026, 2, 7, 22).toISOString(),
        occurrence_end_iso: new Date(2026, 2, 8, 0).toISOString()
      })
    )
    fireEvent.click(screen.getByRole('checkbox'))
    expect(times()).toEqual(['2026-03-07', '2026-03-07'])
    expect(await save()).toMatchObject({
      startIso: '2026-03-07T00:00:00Z',
      endIso: '2026-03-08T00:00:00Z'
    })
  })

  test('全天日程改成定时：还是那几天，时刻先填 9 点到 10 点', () => {
    renderModal(twoDays)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(times()).toEqual(['2026-03-07T09:00', '2026-03-08T10:00'])
  })
})

describe('EventFormModal — 键盘', () => {
  const title = (): HTMLElement => screen.getByPlaceholderText('日程标题')
  const typeTitle = (): void => void fireEvent.change(title(), { target: { value: '测试会议' } })

  test('标题框按回车保存；输入法选字的回车不算', async () => {
    renderModal(null)
    typeTitle()
    fireEvent.keyDown(title(), { key: 'Enter', isComposing: true })
    expect(eventCreate).not.toHaveBeenCalled()
    fireEvent.keyDown(title(), { key: 'Enter' })
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
  })

  test('⌘↩ 在描述框里也能保存，连按只发一次', async () => {
    eventCreate.mockReturnValue(new Promise(() => {}))
    renderModal(null)
    typeTitle()
    const desc = screen.getByPlaceholderText('议程、备注、相关链接…')
    fireEvent.keyDown(desc, { key: 'Enter', metaKey: true })
    await screen.findByText('创建中…')
    fireEvent.keyDown(desc, { key: 'Enter', metaKey: true })
    expect(eventCreate).toHaveBeenCalledTimes(1)
  })

  test('⌘↩ 时还没按回车的与会者邮箱也算数', async () => {
    renderModal(null)
    typeTitle()
    const input = screen.getByLabelText('与会者')
    input.focus()
    fireEvent.change(input, { target: { value: 'bob@x.com' } })
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
    // 带与会者：撤销窗口结束才真正创建。
    flushDeferredCommits()
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
    expect(eventCreate.mock.calls[0][0].attendees).toEqual([{ email: 'bob@x.com' }])
  })

  test('Esc 只关表单，事件不再往下传；焦点在别的弹层里时不归表单', () => {
    const onClose = vi.fn()
    const below = vi.fn()
    document.addEventListener('keydown', below)
    const other = document.createElement('div')
    other.setAttribute('role', 'dialog')
    other.innerHTML = '<input>'
    document.body.append(other)
    renderModal(null, onClose)
    fireEvent.keyDown(other.firstElementChild!, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    below.mockClear()
    fireEvent.keyDown(title(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(below).not.toHaveBeenCalled()
    document.removeEventListener('keydown', below)
    other.remove()
  })

  test('范围选择开着按 Esc：只关范围选择，表单内容还在', async () => {
    const onClose = vi.fn()
    renderModal(makeOccurrence({ is_recurrence_instance: true }), onClose)
    fireEvent.change(title(), { target: { value: '周会（改）' } })
    fireEvent.click(screen.getByText('保存'))
    fireEvent.keyDown(await screen.findByRole('button', { name: '只改 {date} 这一场' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('button', { name: '只改 {date} 这一场' })).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(title()).toHaveProperty('value', '周会（改）')
  })

  test('打开期间日历快捷键让位，关掉后恢复', () => {
    renderModal(null)
    expect(useCalendarView.getState().blockingOverlays).toBe(1)
    cleanup()
    expect(useCalendarView.getState().blockingOverlays).toBe(0)
  })
})

test('「这一场及以后」没等到回应：提醒先看日历，不给「重试」', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  eventUpdate.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'E_CALDAV' }))
  renderModal(makeOccurrence({ is_recurrence_instance: true }))
  fireEvent.click(screen.getByText('保存'))
  fireEvent.click(await screen.findByRole('button', { name: '改这一场及以后' }))
  await waitFor(() => expect(useToastStore.getState().items[0]?.variant).toBe('error'))
  const toast = useToastStore.getState().items[0]
  expect(toast.detail).toContain('免得拆出两个系列')
  expect(toast.action?.label).toBe('common.copyDetails')
  expect(toast.secondaryAction).toBeUndefined()
  // 让用户去看的日历得是最新的，否则看到的还是改之前的样子。
  expect(syncTrigger).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})
