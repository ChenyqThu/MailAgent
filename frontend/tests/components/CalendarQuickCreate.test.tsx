// @vitest-environment happy-dom
//
// 拖出一段或双击后弹出的新建小卡片：没写标题不能建；建好才收起，失败就留着；
// 放弃时写过标题存成草稿，没写过不留；「更多选项」带着已填内容打开完整表单。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { eventCreate, names } = vi.hoisted(() => ({
  eventCreate: vi.fn(),
  names: { data: ['工作', '个人'] }
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, dflt?: unknown, vars?: Record<string, unknown>) => {
      let s = typeof dflt === 'string' ? dflt : key
      for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll(`{${k}}`, String(v))
      return s
    }
  })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    calendar: { eventCreate, syncTrigger: vi.fn().mockResolvedValue({}) }
  })
}))
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarNames: () => names
}))

import { QuickCreate } from '../../src/shared/components/calendar/views/QuickCreate'
import {
  __resetEventDrafts,
  peekEventDraft
} from '../../src/shared/components/calendar/lib/eventFormDrafts'
import { usePendingCalendarCreates } from '../../src/shared/state/calendar-pending-creates'
import { closeNewEvent, useNewEventStore } from '../../src/shared/state/new-event'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

const RANGE = {
  start: new Date(2026, 11, 17, 9, 30),
  end: new Date(2026, 11, 17, 11),
  allDay: false
}

const onClosed = vi.fn()

function renderCard(range = RANGE): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={qc}>
      <QuickCreate range={range} anchorStyle={{ left: 0, right: 0 }} onClosed={onClosed} />
    </QueryClientProvider>
  )
}

const card = (): HTMLElement | null => screen.queryByRole('dialog', { name: '新建日程' })
const title = (): HTMLInputElement => screen.getByRole('textbox', { name: '标题' })
const write = (text: string): void => void fireEvent.change(title(), { target: { value: text } })
const createButton = (): HTMLButtonElement => screen.getByRole('button', { name: '创建' })
const toasts = (): string[] => useToastStore.getState().items.map((i) => i.title)

beforeEach(() => {
  eventCreate.mockReset().mockResolvedValue({ calendar_name: '工作' })
  names.data = ['工作', '个人']
})

afterEach(() => {
  cleanup()
  onClosed.mockReset()
  closeNewEvent()
  __resetEventDrafts()
  __resetToastStore()
  usePendingCalendarCreates.setState({ creates: [] })
})

describe('小卡片里有什么', () => {
  test('时间写法和网格一致；不止一个日历才给选', () => {
    renderCard()
    expect(card()!.textContent).toContain('12 月 17 日 周四 9:30 – 11:00')
    expect(screen.getByRole('combobox', { name: '日历' }).textContent).toBe('默认日历')
    cleanup()
    names.data = ['工作']
    renderCard({ start: new Date(2026, 11, 17, 9), end: new Date(2026, 11, 19), allDay: true })
    expect(card()!.textContent).toContain('12 月 17 日 周四 – 12 月 19 日 周六')
    expect(screen.queryByRole('combobox')).toBeNull()
  })
})

describe('创建', () => {
  test('没写标题：按钮不可用，回车也不发请求、不报错', () => {
    renderCard()
    expect(createButton().disabled).toBe(true)
    write('   ')
    expect(createButton().disabled).toBe(true)
    fireEvent.submit(title().form!)
    expect(eventCreate).not.toHaveBeenCalled()
    expect(toasts()).toEqual([])
  })

  test('写了标题：建好后收起，日历先显示这一场，不留草稿', async () => {
    renderCard()
    write('发布演练')
    fireEvent.submit(title().form!)
    await waitFor(() => expect(card()).toBeNull())
    expect(eventCreate).toHaveBeenCalledTimes(1)
    const opts = eventCreate.mock.calls[0]![0] as { startIso: string; endIso: string }
    expect(opts).toMatchObject({ summary: '发布演练' })
    expect(Date.parse(opts.startIso)).toBe(RANGE.start.getTime())
    expect(Date.parse(opts.endIso)).toBe(RANGE.end.getTime())
    expect(toasts()).toEqual(['已创建「发布演练」'])
    expect(usePendingCalendarCreates.getState().creates).toMatchObject([{ title: '发布演练' }])
    expect(peekEventDraft('new')).toBeNull()
  })

  test('失败：卡片和内容都留着，提示用表单那句', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventCreate.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_NETWORK' }))
    renderCard()
    write('发布演练')
    fireEvent.click(createButton())
    await waitFor(() => expect(toasts()[0]).toContain('没能创建「发布演练」'))
    expect(card()).not.toBeNull()
    expect(title().value).toBe('发布演练')
    expect(createButton().disabled).toBe(false)
    expect(usePendingCalendarCreates.getState().creates).toEqual([])
  })

  test('创建中按 Esc 不收起，免得失败了看不到', async () => {
    let finish = (): void => {}
    eventCreate.mockReturnValue(new Promise((resolve) => (finish = () => resolve({}))))
    renderCard()
    write('发布演练')
    fireEvent.click(createButton())
    await screen.findByRole('button', { name: '创建中…' })
    fireEvent.keyDown(title(), { key: 'Escape' })
    expect(card()).not.toBeNull()
    expect(peekEventDraft('new')).toBeNull()
    finish()
    await waitFor(() => expect(card()).toBeNull())
  })
})

describe('放弃', () => {
  test('没写标题：直接收起，不留草稿、不提示', async () => {
    renderCard()
    fireEvent.keyDown(title(), { key: 'Escape' })
    await waitFor(() => expect(card()).toBeNull())
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1))
    expect(peekEventDraft('new')).toBeNull()
    expect(toasts()).toEqual([])
  })

  test('写过标题：存成草稿，提示里能「继续编辑」', async () => {
    renderCard()
    write('发布演练')
    fireEvent.keyDown(title(), { key: 'Escape' })
    await waitFor(() => expect(card()).toBeNull())
    expect(peekEventDraft('new')).toMatchObject({
      summary: '发布演练',
      startLocal: '2026-12-17T09:30',
      endLocal: '2026-12-17T11:00'
    })
    useToastStore.getState().items[0]!.action!.onClick()
    expect(useNewEventStore.getState().request).toMatchObject({ resumeDraft: true })
  })
})

test('更多选项：带着已填内容打开完整表单，自己收起，不另存草稿', async () => {
  renderCard()
  write('发布演练')
  fireEvent.click(screen.getByRole('button', { name: '更多选项' }))
  expect(useNewEventStore.getState().request).toMatchObject({
    ...RANGE,
    summary: '发布演练',
    typed: true
  })
  await waitFor(() => expect(card()).toBeNull())
  expect(peekEventDraft('new')).toBeNull()
})
