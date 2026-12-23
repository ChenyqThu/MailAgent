// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn()
}))
const usageSection = vi.hoisted(() => vi.fn())
vi.mock('@shared/components/settings/providers/UsageDashboardSection', () => ({
  UsageDashboardSection: (props: { range: string; note?: string }) => {
    usageSection(props)
    return null
  }
}))
const usageRefetch = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@shared/hooks/useLlmUsage', () => ({
  useLlmUsage: () => ({ error: null, dataUpdatedAt: 0, refetch: usageRefetch })
}))

const api = vi.hoisted(() => ({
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

  test('时间范围一次管三节：用量、预处理、知识大脑入库一起变', async () => {
    api.kos.stats.mockResolvedValue({
      enabled: true,
      gate: 'missing_credentials',
      missing_keys: ['KOS_MCP_BASE']
    })
    renderPage()
    await screen.findByText('合计')
    expect(api.llm.stats).toHaveBeenLastCalledWith(7)
    expect(api.kos.stats).toHaveBeenLastCalledWith(7)
    expect(usageSection).toHaveBeenLastCalledWith({ range: '7d', note: undefined })

    fireEvent.click(screen.getByRole('button', { name: '24 小时' }))
    await waitFor(() => expect(api.llm.stats).toHaveBeenLastCalledWith(1))
    expect(api.kos.stats).toHaveBeenLastCalledWith(1)
    expect(usageSection).toHaveBeenLastCalledWith({ range: '24h', note: undefined })
    expect(screen.getByRole('button', { name: '24 小时' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
  })

  test('选 90 天：用量那节仍看 30 天，并说明最多看 30 天', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: '90 天' }))
    await waitFor(() => expect(api.llm.stats).toHaveBeenLastCalledWith(90))
    expect(usageSection).toHaveBeenLastCalledWith({ range: '30d', note: '最多看 30 天' })
  })

  test('刷新：重取本页各节；没开入库的机器不去问知识大脑入库', async () => {
    renderPage()
    await screen.findByText('合计')
    await waitFor(() => expect(api.kos.stats).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(api.llm.stats).toHaveBeenCalledTimes(2))
    expect(usageRefetch).toHaveBeenCalledTimes(1)
    expect(api.kos.stats).toHaveBeenCalledTimes(1)
  })

  test('操作条写最近一次更新时间，有一节没读到就点名', async () => {
    renderPage()
    expect(await screen.findByText(/^更新于 \d{2}:\d{2}$/)).toBeTruthy()
    cleanup()
    api.llm.stats.mockRejectedValue(new Error('offline'))
    renderPage()
    expect(await screen.findByText('没读到：AI 邮件预处理')).toBeTruthy()
  })

  test('带 focus=kos 进来：知识大脑入库区出现后滚过去，焦点到它的标题', async () => {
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
    expect(document.activeElement?.textContent).toContain('知识大脑入库')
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
