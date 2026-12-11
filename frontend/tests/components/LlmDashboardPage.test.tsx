// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const navigateFn = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateFn
}))
vi.mock('@shared/components/settings/providers/UsageDashboardSection', () => ({
  UsageDashboardSection: () => null
}))

const api = vi.hoisted(() => ({
  admin: { health: vi.fn(), stats: vi.fn(), davmailHealth: vi.fn(), systemAlerts: vi.fn() },
  kos: { stats: vi.fn() },
  llm: { stats: vi.fn(), selftest: vi.fn() }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))

import i18n from '@shared/i18n'
import { LlmDashboardPage } from '@shared/components/llm/LlmDashboardPage'

const LLM_STATS = {
  days: 7,
  total: 13,
  by_status: { success: 9, failed: 1, gave_up: 2, brand_new: 1 },
  cost: {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    cache_hit_rate_pct: 40,
    avg_latency_ms: 900,
    success_rows: 9
  },
  by_model: [
    {
      model: 'm1',
      rows: 13,
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 3,
      avg_latency_ms: 900
    }
  ]
}

function renderPage(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LlmDashboardPage />
    </QueryClientProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  api.admin.health.mockResolvedValue({
    db_accessible: true,
    db_version: 1,
    db_version_expected: 1
  })
  api.admin.stats.mockResolvedValue({ sync_store: { by_status: { dead_letter: 2 } } })
  api.admin.davmailHealth.mockResolvedValue({ enabled: true, level: 'critical' })
  api.admin.systemAlerts.mockResolvedValue({ critical_count: 0 })
  api.kos.stats.mockResolvedValue({ enabled: false, gate: 'flag_off' })
  api.llm.stats.mockResolvedValue(LLM_STATS)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('LlmDashboardPage', () => {
  test('中文界面：状态、合计、目标和时间范围都是中文，没见过的状态显示原值', async () => {
    renderPage()
    expect(await screen.findByText('多次失败，已放弃')).toBeTruthy()
    expect(screen.getByText('合计')).toBeTruthy()
    expect(screen.getByText('目标 ≥ 70%')).toBeTruthy()
    expect(screen.getByRole('button', { name: '30 天' })).toBeTruthy()
    expect(screen.getByText('brand_new')).toBeTruthy()
    expect(screen.queryByText(/TOTAL|Success|gave_up|target/)).toBeNull()
    expect(screen.getByTitle('输入 10 · 输出 5 · 缓存命中 3')).toBeTruthy()
  })

  test('英文界面没有中文残留', async () => {
    await i18n.changeLanguage('en-US')
    renderPage()
    expect(await screen.findByText('Gave up after retries')).toBeTruthy()
    expect(screen.getByRole('button', { name: '30 days' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/[一-鿿]/)
  })

  test('读取失败：说明原因和下一步，可以重试', async () => {
    api.llm.stats.mockRejectedValueOnce(new Error('offline'))
    renderPage()
    expect(await screen.findByText('无法加载模型用量')).toBeTruthy()
    expect(screen.getByText(/请确认邮件服务正在运行/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('合计')).toBeTruthy()
  })

  test('死信和 DavMail 格跳到系统看板的对应区块', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^死信：2/ }))
    expect(navigateFn).toHaveBeenLastCalledWith({
      to: '/admin/kanban',
      search: { focus: 'deadLetter' }
    })
    fireEvent.click(screen.getByRole('button', { name: /^DavMail 邮件通道/ }))
    expect(navigateFn).toHaveBeenLastCalledWith({
      to: '/admin/kanban',
      search: { focus: 'davmail' }
    })
  })
})
