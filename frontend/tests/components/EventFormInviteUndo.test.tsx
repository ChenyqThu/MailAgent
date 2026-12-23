// @vitest-environment happy-dom
//
// 新建带与会者的日程：请求一发出 Exchange 就会通知与会者，所以
//   ① 标题框的回车不再直接保存，只把焦点移到时间框（保存认 ⌘↩ 和按钮）；
//   ② 保存走 8 秒延迟提交：撤销 = 请求从未发出；到点才真正 eventCreate；
//   ③ 等待期间日历上先按表单内容显示这一场。
// 没有与会者的新建保持原样（回车保存、立即创建），同步回来之前日历也先显示这一场。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { AgendaEntry } from '../../src/shared/api/types'

const { eventCreate, syncTrigger } = vi.hoisted(() => ({
  eventCreate: vi.fn(),
  syncTrigger: vi.fn()
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, dflt?: unknown, vars?: unknown) => {
      const base = typeof dflt === 'string' ? dflt : key
      const bag = (typeof dflt === 'object' ? dflt : vars) as Record<string, unknown> | undefined
      if (!bag) return base
      return base.replace(/\{(\w+)\}/g, (whole, name: string) =>
        name in bag ? String(bag[name]) : whole
      )
    }
  })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    calendar: { eventCreate, eventUpdate: vi.fn(), syncTrigger },
    email: { contactSuggest: vi.fn().mockResolvedValue([]) }
  })
}))

vi.mock('@shared/components/contacts/hooks', () => ({
  useContactsEnabled: () => ({ enabled: false, loading: false }),
  useContactsApi: () => ({ resolve: vi.fn().mockResolvedValue({ items: {} }) })
}))

vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => ({ data: null, isLoading: false }),
  useCalendarNames: () => ({ data: ['日历'], isLoading: false })
}))

import { EventFormModal } from '../../src/shared/components/calendar/EventFormModal'
import {
  __resetEventDrafts,
  peekEventDraft
} from '../../src/shared/components/calendar/lib/eventFormDrafts'
import {
  isPendingCreateUid,
  withPendingCreates
} from '../../src/shared/components/calendar/lib/pendingWrites'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { usePendingCalendarCreates } from '../../src/shared/state/calendar-pending-creates'
import { __resetToastStore, undoLatestToast, useToastStore } from '../../src/shared/state/toast'

const WITH_ATTENDEES = {
  summary: '客户对齐会',
  attendees: [{ email: 'alice@client.com', name: 'Alice' }, { email: 'bob@client.com' }]
}
const START = new Date(2026, 5, 15, 14, 0)

function renderModal(
  prefill: typeof WITH_ATTENDEES | undefined,
  extra: { onClose?: () => void; onResume?: () => void } = {}
): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={qc}>
      <EventFormModal
        open
        onClose={extra.onClose ?? (() => {})}
        onResume={extra.onResume}
        occurrence={null}
        defaultStart={START}
        prefill={prefill}
      />
    </QueryClientProvider>
  )
}

const title = (): HTMLInputElement => screen.getByPlaceholderText('日程标题') as HTMLInputElement
const startInput = (): HTMLElement => screen.getByLabelText('开始时间')
const flush = (): Promise<void> => act(async () => void (await Promise.resolve()))

beforeEach(() => {
  vi.useFakeTimers()
  eventCreate.mockReset().mockResolvedValue({ calendar_name: '日历' })
  syncTrigger.mockReset().mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  __resetEventDrafts()
  usePendingCalendarCreates.setState({ creates: [] })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('有与会者时', () => {
  test('标题框按回车不保存，焦点移到开始时间；主按钮写明会邀请几个人', () => {
    renderModal(WITH_ATTENDEES)
    fireEvent.keyDown(title(), { key: 'Enter' })
    expect(eventCreate).not.toHaveBeenCalled()
    expect(useToastStore.getState().items).toHaveLength(0)
    expect(document.activeElement).toBe(startInput())
    expect(screen.getByRole('button', { name: '创建并邀请 2 人' })).toBeTruthy()
  })

  test('⌘↩ 保存：表单关掉、提示带撤销，8 秒内不发请求，到点只发一次', async () => {
    const onClose = vi.fn()
    renderModal(WITH_ATTENDEES, { onClose })
    fireEvent.keyDown(title(), { key: 'Enter', metaKey: true })

    expect(onClose).toHaveBeenCalledTimes(1)
    const toast = useToastStore.getState().items[0]
    expect(toast?.title).toBe('8 秒后创建「客户对齐会」并邀请 2 位与会者')
    expect(toast?.title).not.toContain('已发出')
    expect(toast?.action?.kind).toBe('undo')
    expect(eventCreate).not.toHaveBeenCalled()

    act(() => void vi.advanceTimersByTime(7_900))
    expect(eventCreate).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(200))
    await flush()
    expect(eventCreate).toHaveBeenCalledTimes(1)
    expect(eventCreate.mock.calls[0]![0]).toMatchObject({
      summary: '客户对齐会',
      attendees: WITH_ATTENDEES.attendees
    })
    act(() => void vi.advanceTimersByTime(30_000))
    await flush()
    expect(eventCreate).toHaveBeenCalledTimes(1)
  })

  test('点主按钮同样走延迟提交', () => {
    renderModal(WITH_ATTENDEES)
    fireEvent.click(screen.getByRole('button', { name: '创建并邀请 2 人' }))
    expect(eventCreate).not.toHaveBeenCalled()
    expect(useToastStore.getState().items[0]?.action?.kind).toBe('undo')
  })

  test('撤销：请求从未发出，日历上的预览撤掉，填的内容留作草稿可接着编辑', async () => {
    const onResume = vi.fn()
    renderModal(WITH_ATTENDEES, { onResume })
    fireEvent.keyDown(title(), { key: 'Enter', metaKey: true })
    expect(usePendingCalendarCreates.getState().creates).toHaveLength(1)

    act(() => void undoLatestToast())
    const toast = useToastStore.getState().items.at(-1)
    expect(toast?.title).toContain('没有创建')
    toast?.action?.onClick()
    expect(onResume).toHaveBeenCalledTimes(1)

    act(() => void vi.advanceTimersByTime(60_000))
    await flush()
    expect(eventCreate).not.toHaveBeenCalled()
    expect(usePendingCalendarCreates.getState().creates).toHaveLength(0)
    expect(peekEventDraft('new')?.summary).toBe('客户对齐会')
  })

  test('等待期间日历先显示这一场；创建失败就撤掉，提示失败并保留内容', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventCreate.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_NETWORK' }))
    renderModal(WITH_ATTENDEES)
    fireEvent.keyDown(title(), { key: 'Enter', metaKey: true })

    const [pending] = usePendingCalendarCreates.getState().creates
    expect(pending).toMatchObject({ title: '客户对齐会', allDay: false })
    expect(Date.parse(pending!.startIso)).toBe(START.getTime())

    act(() => void vi.advanceTimersByTime(8_000))
    await flush()
    await flush()
    expect(eventCreate).toHaveBeenCalledTimes(1)
    expect(usePendingCalendarCreates.getState().creates).toHaveLength(0)
    const err = useToastStore.getState().items.find((i) => i.variant === 'error')
    expect(err?.title).toContain('没能创建「客户对齐会」')
    // 超时等错误下请求可能已经生效，重试会建出两份、再发一遍邀请：不给「重试」。
    expect(err?.action?.label).toBe('common.copyDetails')
    expect(err?.secondaryAction).toBeUndefined()
    expect(peekEventDraft('new')?.summary).toBe('客户对齐会')
  })
})

describe('没有与会者时', () => {
  test('标题框回车照旧立即创建，按钮仍叫「创建」；创建好就先显示在日历上', async () => {
    renderModal(undefined)
    expect(screen.getByRole('button', { name: '创建' })).toBeTruthy()
    fireEvent.change(title(), { target: { value: '写周报' } })
    fireEvent.keyDown(title(), { key: 'Enter' })
    await flush()
    expect(eventCreate).toHaveBeenCalledTimes(1)
    expect(usePendingCalendarCreates.getState().creates).toMatchObject([
      { title: '写周报', allDay: false }
    ])
  })

  test('创建失败不会在日历上留一条', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventCreate.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_NETWORK' }))
    renderModal(undefined)
    fireEvent.change(title(), { target: { value: '写周报' } })
    fireEvent.keyDown(title(), { key: 'Enter' })
    await flush()
    expect(usePendingCalendarCreates.getState().creates).toHaveLength(0)
    expect(title().value).toBe('写周报')
  })
})

describe('日历上的预览', () => {
  const pending = {
    id: 3,
    title: '客户对齐会',
    startIso: '2026-06-15T21:00:00.000Z',
    endIso: '2026-06-15T22:00:00.000Z',
    allDay: false
  }
  const WINDOW = { fromIso: '2026-06-15T00:00:00Z', toIso: '2026-06-16T00:00:00Z' }

  test('窗口里显示成一条日程，不能当真的日程去打开', () => {
    const [entry] = withPendingCreates([], [pending], WINDOW)
    expect(entry).toMatchObject({ source: 'mail', title: '客户对齐会', allDay: false })
    expect(isPendingCreateUid(entry!.icalUid!)).toBe(true)
    expect(
      withPendingCreates([], [pending], {
        fromIso: '2026-06-16T00:00:00Z',
        toIso: '2026-06-17T00:00:00Z'
      })
    ).toEqual([])
  })

  test('同步回来真的那一场之后不再重复显示', () => {
    const real: AgendaEntry = {
      id: 'mail:9',
      source: 'mail',
      hot: false,
      title: '客户对齐会',
      startIso: '2026-06-15T21:00:00+00:00',
      endIso: '2026-06-15T22:00:00+00:00',
      allDay: false,
      multiDay: false,
      eventId: 9,
      icalUid: 'uid-9'
    }
    expect(withPendingCreates([real], [pending], WINDOW)).toEqual([real])
  })
})
