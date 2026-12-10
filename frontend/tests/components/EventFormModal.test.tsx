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

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

// hoisted spies (vi.mock factory 在 hoist 后引用).
const { eventCreate, eventUpdate, syncTrigger, stableDetail, stableNames } = vi.hoisted(() => ({
  syncTrigger: vi.fn(),
  eventCreate: vi.fn(),
  eventUpdate: vi.fn(),
  // 稳定引用: useCalendarEvent 返回的 data (= EventFormModal 的 detail) 必须跨
  // render 引用不变. 否则 detail effect (deps 含 detail) 每次 render 都触发
  // setRruleState → re-render → detail 又新 → 无限循环 → vitest hang.
  // (生产里 react-query 在 staleTime 内 data 引用稳定, 故仅测试 mock 需注意.)
  stableDetail: { rrule: '', description: '', attendees: [] } as Record<string, unknown>,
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
  useCalendarEvent: () => ({ data: stableDetail, isLoading: false }),
  useCalendarNames: () => ({ data: stableNames, isLoading: false })
}))

import { EventFormModal } from '../../src/shared/components/calendar/EventFormModal'
import { RESCHEDULE_PENDING_SCOPE } from '../../src/shared/components/calendar/hooks/useEventReschedule'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'
import { __resetDeferredCommits, deferCommit } from '../../src/shared/lib/deferredCommit'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

function renderModal(
  occurrence: CalendarEventOccurrence | null,
  onClose: () => void = () => {}
): void {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  })
  render(
    <QueryClientProvider client={qc}>
      <EventFormModal open onClose={onClose} occurrence={occurrence} />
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
    fireEvent.change(screen.getByPlaceholderText('事件标题'), {
      target: { value: '测试会议' }
    })
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(eventCreate).toHaveBeenCalledTimes(1))
    expect(eventCreate.mock.calls[0][0].summary).toBe('测试会议')
  })

  test('全天 toggle → eventCreate isAllDay=true (Phase 4·#2)', async () => {
    renderModal(null)
    fireEvent.change(screen.getByPlaceholderText('事件标题'), {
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
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts).not.toHaveProperty('attendees')
    expect(opts).not.toHaveProperty('clearAttendees')
  })

  test('删光与会者 chip → eventUpdate clearAttendees=true (清空)', async () => {
    renderModal(makeOccurrence({ attendees: [{ email: 'alice@x.com', name: 'Alice' }] }))
    fireEvent.click(screen.getByLabelText('移除 {email}')) // × 删唯一 chip
    fireEvent.click(screen.getByText('保存'))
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
    await waitFor(() => expect(eventUpdate).toHaveBeenCalledTimes(1))
    const opts = eventUpdate.mock.calls[0][0]
    expect(opts.attendees).toEqual([{ email: 'bob@x.com' }])
    expect(opts).not.toHaveProperty('clearAttendees')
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
  const title = (): HTMLElement => screen.getByPlaceholderText('事件标题')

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
    fireEvent.click(screen.getByLabelText('关闭 (Esc)'))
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
