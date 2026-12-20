// @vitest-environment happy-dom
//
// 步骤快照的首次加载（阶段 1B 契约 6.6）：请求 run-steps，转成共享步骤流的运行。

import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { matterRunStepsKey } from '@shared/components/matters/steps/runSteps'
import { useMatterRunSteps } from '@shared/components/matters/steps/useMatterRunSteps'
import i18n from '@shared/i18n'
import type { MatterRunStepsData } from '@shared/types/openapi.gen'

await i18n.changeLanguage('zh-CN')

const fetchMock = vi.fn<typeof fetch>()

const DATA: MatterRunStepsData = {
  items: [
    {
      run_id: 'job:31',
      job_id: 31,
      dispatch_id: 5,
      item_id: 12,
      dispatch_state: 'awaiting_input',
      outcome: 'awaiting_input',
      error_code: null,
      started_at_ms: 1000,
      ended_at_ms: 2000,
      seq: 5,
      steps: [
        {
          call_id: 'c1',
          tool_name: 'email_search',
          caption: null,
          state: 'done',
          started_at_ms: 1000,
          duration_ms: 300
        }
      ]
    }
  ]
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ status: 'success', data: DATA }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  )
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('请求 GET /api/matters/{id}/run-steps，缓存里存转好的运行', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => useMatterRunSteps('MAT-0044'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
  })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  const url = new URL(String(fetchMock.mock.calls[0]![0]))
  expect(url.pathname).toBe('/api/matters/MAT-0044/run-steps')
  expect(fetchMock).toHaveBeenCalledOnce()

  const [entry] = result.current.data!
  expect(entry).toMatchObject({ dispatchId: 5, itemId: 12, outcome: 'awaiting_input' })
  expect(entry!.run).toMatchObject({ id: 'job:31', phase: 'done', seq: 5 })
  expect(entry!.run.steps.map((s) => [s.id, s.status])).toEqual([['c1', 'done']])
  expect(client.getQueryData(matterRunStepsKey('MAT-0044'))).toBe(result.current.data)
  // 不轮询：保鲜 30 秒，实时性靠 SSE
  expect(
    client
      .getQueryCache()
      .find({ queryKey: matterRunStepsKey('MAT-0044') })
      ?.isStale()
  ).toBe(false)
})

test('enabled 为 false（智能体开关关着）时不请求', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => useMatterRunSteps('MAT-0044', false), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.current.fetchStatus).toBe('idle')
})
