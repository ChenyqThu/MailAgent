// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { fetchUsageMock, clearLogsMock, usageState } = vi.hoisted(() => ({
  fetchUsageMock: vi.fn(),
  clearLogsMock: vi.fn(),
  usageState: { error: null as unknown, isLoading: false }
}))

vi.mock('@shared/hooks/useLlmUsage', async () => {
  const actual = await vi.importActual<typeof import('@shared/hooks/useLlmUsage')>(
    '@shared/hooks/useLlmUsage'
  )
  return {
    ...actual,
    fetchLlmUsage: fetchUsageMock,
    clearLlmProbeLogs: clearLogsMock,
    useLlmUsage: (range: '24h' | '7d' | '30d', enabled = true) => {
      const data = fetchUsageMock(range) as
        | ReturnType<typeof makeFixture>
        | null
      return {
        data: enabled ? (data ?? undefined) : undefined,
        isLoading: usageState.isLoading,
        isFetching: false,
        error: usageState.error,
        refetch: async (): Promise<unknown> => fetchUsageMock(range)
      }
    }
  }
})

vi.mock('@shared/hooks/useLlmProviders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/hooks/useLlmProviders')>()),
  useLlmProviders: () => ({
    providers: [{ id: 'relay-1', displayName: '公司中转' }],
    isLoading: false,
    isError: false,
    error: null,
    refetch: () => {}
  })
}))

import i18n from '@shared/i18n'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { UsageDashboardSection } from '@shared/components/settings/providers/UsageDashboardSection'
import type { LlmUsageData, LlmUsageRange } from '@shared/hooks/useLlmUsage'

await i18n.changeLanguage('zh-CN')

function makeFixture(range: LlmUsageRange): LlmUsageData {
  return {
    range,
    summary: {
      totalCalls: range === '24h' ? 2 : 7,
      totalInputTokens: 3200,
      uncachedInputTokens: 1350,
      outputTokens: 350,
      cacheReadTokens: 1750,
      cacheWriteTokens: 100,
      tokenCacheHitRatePct: 54.7,
      estimatedCostUsd: 0.0225,
      cacheSavedUsd: 0.0081
    },
    series: [
      {
        bucket: '2026-11-16',
        label: '11-16',
        calls: 3,
        inputTokens: 1600,
        uncachedInputTokens: 700,
        outputTokens: 150,
        cacheReadTokens: 800,
        cacheWriteTokens: 100,
        tokenCacheHitRatePct: 50.0,
        costUsd: 0.011,
        cacheSavedUsd: 0.004
      },
      {
        bucket: '2026-11-17',
        label: '11-17',
        calls: 4,
        inputTokens: 1600,
        uncachedInputTokens: 650,
        outputTokens: 200,
        cacheReadTokens: 950,
        cacheWriteTokens: 0,
        tokenCacheHitRatePct: 59.4,
        costUsd: 0.0115,
        cacheSavedUsd: 0.0041
      }
    ],
    bySurface: [
      {
        surface: 'chat',
        calls: 4,
        inputTokens: 2000,
        uncachedInputTokens: 800,
        outputTokens: 200,
        cacheReadTokens: 1100,
        cacheWriteTokens: 100,
        tokenCacheHitRatePct: 55.0,
        costUsd: 0.015,
        cacheSavedUsd: 0.006
      },
      {
        surface: 'email_classify',
        calls: 3,
        inputTokens: 1200,
        uncachedInputTokens: 550,
        outputTokens: 150,
        cacheReadTokens: 650,
        cacheWriteTokens: 0,
        tokenCacheHitRatePct: 54.2,
        costUsd: 0.0075,
        cacheSavedUsd: 0.0021
      }
    ],
    byModel: [
      {
        model: 'claude-sonnet-4-6',
        providerId: 'default',
        calls: 7,
        inputTokens: 3200,
        uncachedInputTokens: 1350,
        outputTokens: 350,
        cacheReadTokens: 1750,
        cacheWriteTokens: 100,
        tokenCacheHitRatePct: 54.7,
        costUsd: 0.0225,
        cacheSavedUsd: 0.0081
      }
    ],
    probeLogs: [
      {
        id: 1,
        providerId: 'default',
        protocol: 'anthropic',
        model: 'claude-sonnet-4-6',
        kind: 'test',
        ok: true,
        statusCode: 200,
        errorCode: null,
        latencyMs: 42,
        message: null,
        createdAt: 1763350000000
      },
      {
        id: 2,
        providerId: 'relay-1',
        protocol: 'openai-compatible',
        model: 'gpt-4o',
        kind: 'runtime_error',
        ok: false,
        statusCode: 429,
        errorCode: 'E_QUOTA',
        latencyMs: 120,
        message: 'HTTP 429 rate limit reached',
        createdAt: 1763350100000
      }
    ]
  }
}

function renderDashboard(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <UsageDashboardSection />
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  vi.clearAllMocks()
  usageState.error = null
  usageState.isLoading = false
})

describe('UsageDashboardSection', () => {
  test('renders 4 KPI cards, surface & model breakdowns, range toggle, error filter, and clear action', async () => {
    fetchUsageMock.mockImplementation((r: LlmUsageRange) => makeFixture(r))
    clearLogsMock.mockResolvedValue({ cleared: 2 })

    renderDashboard()

    expect(screen.getByText('54.7%')).toBeTruthy()
    expect(screen.getByText('3.5K')).toBeTruthy()
    expect(screen.getAllByText('$0.02').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('$0.0081')).toBeTruthy()

    // Breakdown rows
    expect(screen.getByText('对话问答')).toBeTruthy()
    expect(screen.getByText('邮件 AI 分类')).toBeTruthy()
    expect(screen.getAllByText('claude-sonnet-4-6').length).toBeGreaterThanOrEqual(1)

    // Switch range 7d -> 24h
    fireEvent.click(screen.getByRole('button', { name: '24 小时' }))
    expect(fetchUsageMock).toHaveBeenCalledWith('24h')

    // Filter probelog to Errors only
    expect(screen.getByText('42ms')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '仅异常' }))
    expect(screen.queryByText('42ms')).toBeNull()
    // 原文完整显示（不截断）并能复制；服务商显示名称而不是 ID。
    expect(screen.getByText('HTTP 429 rate limit reached')).toBeTruthy()
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    expect(screen.getByText('公司中转')).toBeTruthy()
    expect(screen.queryByText('relay-1')).toBeNull()

    // 探测日志的类型说人话，不显示内部枚举。
    expect(screen.getByText('调用失败')).toBeTruthy()
    expect(screen.queryByText('runtime_error')).toBeNull()

    // 清空可撤销：日志先从列表里收起，撤销窗口结束才真正清空。
    fireEvent.click(screen.getByRole('button', { name: '清空' }))
    expect(screen.queryByText('HTTP 429 rate limit reached')).toBeNull()
    expect(clearLogsMock).not.toHaveBeenCalled()
    flushDeferredCommits()
    await waitFor(() => expect(clearLogsMock).toHaveBeenCalledTimes(1))
  })

  test('renders full-width dashboard variant cleanly for Operations /admin/llm', () => {
    fetchUsageMock.mockImplementation((r: LlmUsageRange) => makeFixture(r))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <UsageDashboardSection variant="dashboard" />
      </QueryClientProvider>
    )

    expect(screen.getByRole('heading', { name: 'AI 用量与缓存监控' })).toBeTruthy()
    expect(screen.getByText('54.7%')).toBeTruthy()
    expect(screen.getByRole('button', { name: '24 小时' })).toBeTruthy()
  })

  test('调用次数写成「N 次」，不用「×」', () => {
    fetchUsageMock.mockImplementation((r: LlmUsageRange) => makeFixture(r))
    renderDashboard()
    expect(screen.getByText('4 次')).toBeTruthy()
    expect(screen.queryByText('4×')).toBeNull()
  })

  test('用量读取失败时，诊断日志区不说「暂无日志」', () => {
    fetchUsageMock.mockReturnValue(null)
    usageState.error = new Error('offline')
    renderDashboard()
    expect(screen.getByText('诊断日志没加载出来。')).toBeTruthy()
    expect(screen.queryByText('暂无探测或异常日志。')).toBeNull()
  })

  test('还在加载时，诊断日志区说加载中', () => {
    fetchUsageMock.mockReturnValue(null)
    usageState.isLoading = true
    renderDashboard()
    expect(screen.queryByText('暂无探测或异常日志。')).toBeNull()
    expect(screen.getByText('正在读取诊断日志…')).toBeTruthy()
  })
})
