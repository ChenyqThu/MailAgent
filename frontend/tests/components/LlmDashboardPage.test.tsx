// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
import { useToastStore } from '@shared/state/toast'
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

function renderPage(focus?: 'kos'): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LlmDashboardPage focus={focus} />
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
  test('中文界面：状态、合计、目标和时间范围都是中文，没见过的状态显示通用说法', async () => {
    renderPage()
    expect(await screen.findByText('多次失败，已放弃')).toBeTruthy()
    expect(screen.getByText('合计')).toBeTruthy()
    expect(screen.getByText('目标 ≥ 70%')).toBeTruthy()
    expect(screen.getByRole('button', { name: '30 天' })).toBeTruthy()
    expect(screen.queryByText('brand_new')).toBeNull()
    expect(screen.getByTitle('brand_new').textContent).toBe('未识别的值')
    expect(screen.queryByText(/TOTAL|Success|gave_up|target/)).toBeNull()
    expect(screen.getByTitle('输入 10 · 输出 5 · 缓存命中 3')).toBeTruthy()
  })

  test('中文标签不用小号等宽大写字体', async () => {
    renderPage()
    expect(await screen.findByText('合计')).toBeTruthy()
    const monoCjk = Array.from(document.querySelectorAll('.font-mono.uppercase')).filter((el) =>
      /[一-鿿]/.test(el.textContent ?? '')
    )
    expect(monoCjk.map((el) => el.textContent)).toEqual([])
  })

  test('英文界面没有中文残留', async () => {
    await i18n.changeLanguage('en-US')
    renderPage()
    expect(await screen.findByText('Gave up after retries')).toBeTruthy()
    expect(screen.getByRole('button', { name: '30 days' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/[一-鿿]/)
  })

  test('读取失败：说明原因和下一步，可以重新加载', async () => {
    api.llm.stats.mockRejectedValueOnce(new Error('offline'))
    renderPage()
    expect(await screen.findByText('无法加载模型用量')).toBeTruthy()
    expect(screen.getByText(/确认后台服务正在运行后，点「重新加载」/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText('合计')).toBeTruthy()
  })

  test('死信和 DavMail 格跳到系统看板的对应区块', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^没写进 Notion：2/ }))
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

  test('派发队列卡住时格子能点，去系统看板的派发队列卡', async () => {
    api.admin.stats.mockResolvedValue({
      outbox: { by_status: { pending: 4 }, age_buckets: { gt_30m: 4 } }
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^待派发/ }))
    expect(navigateFn).toHaveBeenLastCalledWith({
      to: '/admin/kanban',
      search: { focus: 'outbox' }
    })
  })

  test('严重告警大于 0 时能点，去系统看板的 DavMail 卡', async () => {
    api.admin.systemAlerts.mockResolvedValue({ critical_count: 3 })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^严重告警：3/ }))
    expect(navigateFn).toHaveBeenLastCalledWith({
      to: '/admin/kanban',
      search: { focus: 'davmail' }
    })
  })

  test('带 focus=kos 进来：知识库入库区出现后滚过去，焦点到它的标题', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.getAttribute('data-section'))
    }
    api.kos.stats.mockResolvedValue({
      enabled: true,
      gate: 'missing_credentials',
      missing_keys: ['KOS_MCP_BASE']
    })
    renderPage('kos')
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith('kos'))
    expect(document.activeElement?.textContent).toContain('知识库入库')
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  test('检查配置：缺项时说「配置不完整」和缺哪一项，不说网关连不上', async () => {
    api.llm.selftest.mockResolvedValue({
      healthy: false,
      api_base: 'https://gw.test',
      primary_model: 'm1',
      fallback_chain: [],
      llm_agent_enabled: false,
      reasons: ['LLM_API_KEY is empty']
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: '检查配置' }))
    expect(await screen.findByText('没有填写：LLM API Key')).toBeTruthy()
    expect(screen.getByText('配置不完整')).toBeTruthy()
    expect(document.body.textContent).not.toContain('is empty')
  })

  test('检查请求本身失败：单独提示，不下「配置不完整」的结论', async () => {
    useToastStore.setState({ items: [] })
    api.llm.selftest.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1'))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: '检查配置' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]
    expect(toast.title).toBe('没能检查配置')
    expect(toast.detail ?? '').not.toContain('ECONNREFUSED')
    expect(screen.queryByText('配置不完整')).toBeNull()
  })
})
