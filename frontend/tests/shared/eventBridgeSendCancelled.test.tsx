// @vitest-environment happy-dom
//
// email.send.cancelled 经事件桥送到待发提示：显示带原因的一行（阶段 4 契约 12.4）。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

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

import i18n from '@shared/i18n'
import { useEventBridge } from '@shared/hooks/useEventBridge'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  __resetPendingSends()
  __resetToastStore()
})
afterEach(cleanup)

test('email.send.cancelled 到达后出现「按规则排队的信没有发出：原因」', () => {
  renderHook(() => useEventBridge(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    )
  })
  act(() =>
    bridge.onEvent({
      event_type: 'email.send.cancelled',
      ts: 0,
      internal_id: null,
      source: 'test',
      data: { schedule_id: 's-9', internal_id: -1, cancel_reason: 'app_quit' }
    })
  )
  expect(useToastStore.getState().items.map((i) => i.title)).toContain(
    '按规则排队的信没有发出：应用退出'
  )
})
