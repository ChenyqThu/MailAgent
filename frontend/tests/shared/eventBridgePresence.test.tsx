// @vitest-environment happy-dom
//
// assistant.changed 的 presence 范围：只让补课（ambient）查询失效（阶段 5 契约 3.8）。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { bridge } = vi.hoisted(() => ({ bridge: { onEvent: (_event: unknown): void => {} } }))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    events: {
      status: () => new Promise(() => {}),
      onStatus: () => () => {},
      onEvent: (handler: (event: unknown) => void) => {
        bridge.onEvent = handler
        return () => {}
      }
    },
    chat: { onTurnPersisted: () => () => {} }
  }
  return { useMailApi: () => api }
})

import { useEventBridge } from '@shared/hooks/useEventBridge'
import { qk } from '@shared/lib/queryKeys'

const AMBIENT = [...qk.assistant.all(), 'ambient']
const OTHERS = [qk.assistant.status(), qk.assistant.brief(), qk.assistant.settings()]

function setup(): QueryClient {
  const qc = new QueryClient()
  qc.setQueryData(AMBIENT, {})
  for (const key of OTHERS) qc.setQueryData(key, {})
  renderHook(() => useEventBridge(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  })
  return qc
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('assistant.changed scope=presence', () => {
  test('只失效补课查询，其余助手查询不动', () => {
    const qc = setup()
    act(() =>
      bridge.onEvent({
        event_type: 'assistant.changed',
        internal_id: null,
        data: { scope: 'presence' }
      })
    )
    act(() => void vi.advanceTimersByTime(1000))
    expect(qc.getQueryState(AMBIENT)?.isInvalidated).toBe(true)
    for (const key of OTHERS) expect(qc.getQueryState(key)?.isInvalidated).toBe(false)
  })

  test('别的范围不动补课查询', () => {
    const qc = setup()
    act(() =>
      bridge.onEvent({
        event_type: 'assistant.changed',
        internal_id: null,
        data: { scope: 'brief' }
      })
    )
    act(() => void vi.advanceTimersByTime(1000))
    expect(qc.getQueryState(AMBIENT)?.isInvalidated).toBe(false)
  })
})
