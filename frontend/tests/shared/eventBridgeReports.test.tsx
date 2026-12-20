// @vitest-environment happy-dom
//
// 报告写完没有自己的事件，跟着通知事件刷新报告列表、最新一份和正文。
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { onEvent } = vi.hoisted(() => ({
  onEvent: { current: (_event: unknown): void => {} }
}))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    events: {
      status: () => new Promise(() => {}),
      onStatus: () => () => {},
      onEvent: (handler: (event: unknown) => void) => {
        onEvent.current = handler
        return () => {}
      }
    },
    chat: {}
  }
  return { useMailApi: () => api }
})

import { useEventBridge } from '@shared/hooks/useEventBridge'
import { qk } from '@shared/lib/queryKeys'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// 自定义 Agent 也会写报告，而它的完成通知可以在设置里关掉，所以运行状态变化也要刷新。
test.each(['notification.changed', 'agent.run.changed'])(
  '%s → 报告三份缓存都刷，Agent 配置不动',
  (event_type) => {
    const qc = new QueryClient()
    const keys = [
      qk.report.listCadence('all'),
      qk.report.latest('daily'),
      [...qk.report.get('r'), 1]
    ]
    for (const key of [...keys, qk.report.config()]) qc.setQueryData(key, {})
    renderHook(() => useEventBridge(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    })
    act(() => onEvent.current({ event_type, internal_id: null, data: {} }))
    act(() => void vi.advanceTimersByTime(1000))
    for (const key of keys) expect(qc.getQueryState(key)?.isInvalidated).toBe(true)
    expect(qc.getQueryState(qk.report.config())?.isInvalidated).toBe(false)
  }
)
