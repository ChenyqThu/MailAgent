// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '../../../src/shared/i18n'
import { useDecisionQueue } from '../../../src/shared/decisions/useDecisionQueue'
import { qk } from '../../../src/shared/lib/queryKeys'
import type { DecisionListData } from '../../../src/shared/decisions/types'
import {
  approveExpiredDto,
  approveUnknownDto,
  answerDto,
  listData,
  reminderDto,
  reviewDto
} from './fixtures'

await i18n.changeLanguage('zh-CN')

const fetchMock = vi.fn<typeof fetch>()

function respond(data: DecisionListData): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ status: 'success', data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  )
}

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useDecisionQueue', () => {
  test('请求 /api/decisions，带上查询参数；只留 waiting 的卡并转成牌面', async () => {
    respond(listData([reviewDto, approveExpiredDto, reminderDto, answerDto, approveUnknownDto]))
    const client = newClient()
    const params = { kind: ['review', 'approve'] as const, bucket: 'waiting' as const, limit: 50 }
    const { result } = renderHook(() => useDecisionQueue(params), { wrapper: wrapper(client) })
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const url = new URL(String(fetchMock.mock.calls[0]![0]))
    expect(url.pathname).toBe('/api/decisions')
    expect(url.searchParams.get('kind')).toBe('review,approve')
    expect(url.searchParams.get('bucket')).toBe('waiting')
    expect(url.searchParams.get('limit')).toBe('50')
    expect(url.searchParams.has('matter')).toBe(false)

    expect(result.current.cards.map((c) => c.id)).toEqual([
      'proposal:41',
      'signal:77',
      'dispatch:5',
      'chat:65'
    ])
    expect(result.current.cards[0]!.title).toBe('截止顺延到下周二，加上法务干系人')
    expect(result.current.partial).toBe(false)
    expect(result.current.isError).toBe(false)
    expect(client.getQueryData(qk.decisions.list(params))).toBeDefined()
    expect(qk.decisions.list(params)).toEqual(['decisions', 'list', params])
  })

  test('有来源读取失败或被截断时 partial 为真；功能开关关闭不算', async () => {
    respond(
      listData(
        [reviewDto],
        [
          { source: 'proposal', status: 'ok', error_code: null, truncated: false },
          { source: 'agent_run', status: 'disabled', error_code: null, truncated: false }
        ]
      )
    )
    const first = renderHook(() => useDecisionQueue({ matter: 'MAT-0012' }), {
      wrapper: wrapper(newClient())
    })
    await waitFor(() => expect(first.result.current.isLoading).toBe(false))
    expect(first.result.current.partial).toBe(false)

    respond(
      listData(
        [reviewDto],
        [
          {
            source: 'attention',
            status: 'failed',
            error_code: 'E_SOURCE_READ_FAILED',
            truncated: false
          }
        ]
      )
    )
    const failed = renderHook(() => useDecisionQueue({}), { wrapper: wrapper(newClient()) })
    await waitFor(() => expect(failed.result.current.isLoading).toBe(false))
    expect(failed.result.current.partial).toBe(true)

    respond(
      listData(
        [reviewDto],
        [{ source: 'dispatch', status: 'ok', error_code: null, truncated: true }]
      )
    )
    const truncated = renderHook(() => useDecisionQueue({ limit: 1 }), {
      wrapper: wrapper(newClient())
    })
    await waitFor(() => expect(truncated.result.current.isLoading).toBe(false))
    expect(truncated.result.current.partial).toBe(true)
  })

  test('请求失败时 isError 为真，cards 为空', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ status: 'error', error: { code: 'E_INVALID_ARG', message: 'bad' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const { result } = renderHook(() => useDecisionQueue({}), { wrapper: wrapper(newClient()) })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.cards).toEqual([])
  })
})
