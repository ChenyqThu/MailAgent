// @vitest-environment happy-dom
//
// 「周期会议」表：重复规则说人话（原文在悬停里），同步到 Notion 的按钮和提示用会议标题，
// 中英文界面各自完整。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { recurringDiscover, eventReplay } = vi.hoisted(() => ({
  recurringDiscover: vi.fn(),
  eventReplay: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { recurringDiscover, eventReplay } })
}))

import i18n from '../../src/shared/i18n'
import { CalendarPage } from '../../src/shared/components/calendar/CalendarPage'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

const row = (over: Record<string, unknown>): Record<string, unknown> => ({
  ical_uid: 'uid-a',
  internal_id: 0,
  subject: '周会',
  organizer: 'boss@example.test',
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  notion_page_id: null,
  first_occurrence: '2026-12-07T10:00:00Z',
  last_occurrence: null,
  occurrence_count: 3,
  date_received: null,
  ...over
})

function renderPage(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CalendarPage />
    </QueryClientProvider>
  )
}
const toasts = (): string[] => useToastStore.getState().items.map((item) => item.title)

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  recurringDiscover.mockResolvedValue([
    row({}),
    row({ ical_uid: 'uid-b', subject: '值班', rrule: 'FREQ=HOURLY;INTERVAL=6' }),
    row({ ical_uid: '', subject: '没有标识的会', rrule: null })
  ])
})
afterEach(async () => {
  cleanup()
  __resetToastStore()
  eventReplay.mockReset()
  await i18n.changeLanguage('zh-CN')
})

test('规则列说人话，太复杂的写「自定义重复」，原文在悬停说明里', async () => {
  renderPage()
  expect((await screen.findByText('每周一')).getAttribute('title')).toBe('FREQ=WEEKLY;BYDAY=MO')
  expect(screen.getByText('自定义重复').getAttribute('title')).toBe('FREQ=HOURLY;INTERVAL=6')
  expect(document.body.textContent).not.toMatch(/FREQ=|RRULE|Replay|30d/)
  expect(screen.getByRole('button', { name: '半年' })).toBeTruthy()
})

test('同步到 Notion：成功和失败的提示都写会议标题，失败带原因', async () => {
  eventReplay.mockResolvedValueOnce({})
  eventReplay.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'E_UPSTREAM' }))
  renderPage()
  const buttons = await screen.findAllByRole('button', { name: '同步到 Notion' })
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[0])
  await waitFor(() => expect(toasts()).toEqual(['已把「周会」重新同步到 Notion']))
  expect(eventReplay).toHaveBeenCalledWith({ icalUid: 'uid-a' })
  __resetToastStore()
  fireEvent.click(buttons[1])
  await waitFor(() => expect(toasts()[0]).toMatch(/^没能把「值班」同步到 Notion：.+/))
  expect(toasts()[0]).not.toContain('boom')
})

test('英文界面没有漏翻', async () => {
  await i18n.changeLanguage('en-US')
  renderPage()
  expect(await screen.findByText('Every week on Mon')).toBeTruthy()
  expect(screen.getByRole('button', { name: '6 months' })).toBeTruthy()
  expect(
    document.querySelector('.rec-table')!.textContent!.replace(/周会|值班|没有标识的会/g, '')
  ).not.toMatch(/[一-鿿]/)
})
