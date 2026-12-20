// @vitest-environment happy-dom
//
// 侧栏「事项」格圆点的数据口径：只数排队中 / 执行中的派发。
// 服务端按 `state` 过滤，这里用一个按 `state` 过滤的 fetch 桩代替它，
// 钉住「请求带了 queued,running」与「等回答 / 挂了的派发不会点亮圆点」。

import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'

import { useRunningItemDispatches } from '@shared/components/matters/hooks'
import { qk } from '@shared/lib/queryKeys'

type DispatchRow = { id: number; state: string }

const envelope = (data: unknown): Response =>
  new Response(JSON.stringify({ status: 'success', schema_version: 1, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })

let rows: DispatchRow[] = []
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

beforeEach(() => {
  rows = []
  fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    const wanted = (url.searchParams.get('state') ?? 'awaiting_input,failed').split(',')
    return envelope({ items: rows.filter((row) => wanted.includes(row.state)) })
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, ...renderHook(() => useRunningItemDispatches(), { wrapper }) }
}

describe('useRunningItemDispatches', () => {
  test('请求带 state=queued,running', async () => {
    rows = [{ id: 1, state: 'running' }]
    const { result } = setup()
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const url = new URL(String(fetchMock.mock.calls[0][0]))
    expect(url.pathname).toBe('/api/matters/item-dispatches')
    expect(url.searchParams.get('state')).toBe('queued,running')
  })

  test('有排队中或执行中的派发：条数大于 0（圆点亮）', async () => {
    rows = [
      { id: 1, state: 'queued' },
      { id: 2, state: 'running' },
      { id: 3, state: 'failed' }
    ]
    const { result } = setup()
    await waitFor(() => expect(result.current.data?.items).toHaveLength(2))
  })

  test('只有等回答和挂了的派发：条数为 0（圆点不亮）', async () => {
    rows = [
      { id: 1, state: 'awaiting_input' },
      { id: 2, state: 'failed' }
    ]
    const { result } = setup()
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.items).toHaveLength(0)
  })

  test('失效 itemDispatches 前缀会让它重拉', async () => {
    const { client, result } = setup()
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.items).toHaveLength(0)

    rows = [{ id: 1, state: 'running' }]
    await client.invalidateQueries({ queryKey: qk.matters.itemDispatches() })

    await waitFor(() => expect(result.current.data?.items).toHaveLength(1))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
