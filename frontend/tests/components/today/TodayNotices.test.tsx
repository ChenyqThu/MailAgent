// @vitest-environment happy-dom
//
// 今日页开头下面的提示行：助手主动功能已暂停、预算用完、分诊失败。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { ProactiveStatusData } from '@shared/api/assistant'
import i18n from '@shared/i18n'

const { getAmbient, getProactiveStatus } = vi.hoisted(() => ({
  getAmbient: vi.fn(),
  getProactiveStatus: vi.fn()
}))
vi.mock('@shared/api/assistant', () => ({
  getAmbient,
  getProactiveStatus,
  markCatchUpSeen: vi.fn()
}))

const { TodayNotices } = await import('@shared/components/today/assistant/TodayNotices')

await i18n.changeLanguage('zh-CN')

function status(patch: Partial<ProactiveStatusData> = {}): ProactiveStatusData {
  return {
    paused: false,
    timezone: 'America/Los_Angeles',
    local_day: '2026-12-21',
    zone: 'work',
    budget: { limit_usd: 20, spent_usd: 1.2, blocked: false, fallback_charged_calls: 0 },
    notifications: { limit: 6, sent: 1 },
    triage: {
      queued: 0,
      failed_today: 0,
      last_run_at_ms: null,
      last_status: null,
      last_error_code: null
    },
    brief: { run_id: null, generated_at_ms: null },
    next_check_in_at_ms: null,
    task_budget: { limit_usd: 30, spent_usd: 0 },
    ...patch
  }
}

const onOpenSettings = vi.fn()
let client: QueryClient

function mount(): void {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const deckRoot = { current: null as HTMLDivElement | null }
  render(
    <QueryClientProvider client={client}>
      <TodayNotices deckRootRef={deckRoot} onOpenSettings={onOpenSettings} />
      <div
        ref={(el) => {
          deckRoot.current = el
        }}
      >
        <div data-deck="" tabIndex={-1} data-testid="deck" />
      </div>
    </QueryClientProvider>
  )
}
const notice = (): HTMLElement | null => screen.queryByTestId('today-status-notice')

beforeEach(() => {
  vi.clearAllMocks()
  getAmbient.mockResolvedValue({
    needs_me: 0,
    working: 0,
    presence: 'at_desk',
    catch_up: null,
    generated_at_ms: 1
  })
})
afterEach(cleanup)

test('没有状态问题、或者状态读不出来：不出提示', async () => {
  getProactiveStatus.mockResolvedValue(status())
  mount()
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(notice()).toBeNull()
  cleanup()
  getProactiveStatus.mockRejectedValue(new Error('down'))
  mount()
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(notice()).toBeNull()
})

test('已暂停：只说暂停，不再说预算；「去设置」可点', async () => {
  getProactiveStatus.mockResolvedValue(
    status({
      paused: true,
      budget: { limit_usd: 20, spent_usd: 20, blocked: true, fallback_charged_calls: 0 }
    })
  )
  mount()
  expect(await screen.findByText('助手主动功能已暂停')).toBeTruthy()
  expect(screen.queryByText(/预算/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '去设置' }))
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
})

test('预算用完和分诊失败一起说；错误码只在最近一次也失败时附上，按纯文本等宽显示', async () => {
  const triage = {
    queued: 7,
    failed_today: 3,
    last_run_at_ms: 1,
    last_status: 'failed',
    last_error_code: 'E_UPSTREAM'
  } as ProactiveStatusData['triage']
  getProactiveStatus.mockResolvedValue(
    status({
      budget: { limit_usd: 20, spent_usd: 20, blocked: true, fallback_charged_calls: 0 },
      triage
    })
  )
  mount()
  expect(await screen.findByText('今天的主动预算已用完（$20.00），7 条消息明天继续')).toBeTruthy()
  const code = within(screen.getByText(/分诊失败 3 次，稍后重试/)).getByText('E_UPSTREAM')
  expect(code.tagName).toBe('CODE')
  expect(code.className).toContain('font-mono')
  cleanup()
  getProactiveStatus.mockResolvedValue(status({ triage: { ...triage, last_status: 'ok' } }))
  mount()
  await screen.findByText(/分诊失败 3 次，稍后重试/)
  expect(screen.queryByText('E_UPSTREAM')).toBeNull()
})

test('「逐张看」把焦点移进牌堆；提示到达时不抢焦点', async () => {
  getProactiveStatus.mockResolvedValue(status({ paused: true }))
  getAmbient.mockResolvedValue({
    needs_me: 2,
    working: 0,
    presence: 'at_desk',
    catch_up: { from_ms: 1, to_ms: 2, new_count: 3 },
    generated_at_ms: 1
  })
  mount()
  const review = await screen.findByRole('button', { name: '逐张看' })
  await waitFor(() => expect(notice()).toBeTruthy())
  expect(document.activeElement).toBe(document.body)
  fireEvent.click(review)
  expect(document.activeElement).toBe(screen.getByTestId('deck'))
})
