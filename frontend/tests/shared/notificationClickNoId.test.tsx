// @vitest-environment happy-dom
//
// 托盘弹窗的「打开」发的 openNotification 不带通知编号，主进程补成 id: 0 再转给主窗口。
// 这里钉死主窗口的接收处：id 为 0 时不把任何通知标成已读，仍然落地到事项页。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { cleanup, render, waitFor } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@shared/components/layout/AppShell', () => ({
  AppShell: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('@shared/components/layout/InboxLayout', () => ({ InboxLayout: () => null }))
vi.mock('@shared/components/layout/MattersLayout', () => ({ MattersLayout: () => null }))
vi.mock('@shared/components/command/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@shared/components/keyboard/GlobalShortcuts', () => ({ GlobalShortcuts: () => null }))
vi.mock('@shared/components/keyboard/KeyboardHelpModal', () => ({ KeyboardHelpModal: () => null }))
vi.mock('@shared/components/email/compose/ComposeNewModal', () => ({
  ComposeNewModal: () => null
}))
vi.mock('@shared/components/dev/PopmenuShowcaseMount', () => ({ default: () => null }))

describe('notifications:navigate 的接收处：id 为 0', () => {
  let handler: ((payload: unknown) => void) | null = null
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    handler = null
    fetchMock.mockReset()
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    vi.stubGlobal('fetch', fetchMock)
    ;(window as unknown as { api?: unknown }).api = {
      notifications: {
        onNavigate: (h: (p: unknown) => void): (() => void) => {
          handler = h
          return () => {}
        }
      }
    }
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    delete (window as unknown as { api?: unknown }).api
  })

  const markReadCalls = (): number =>
    fetchMock.mock.calls.filter(([input]) => /\/notifications\/\d+\/read/.test(String(input)))
      .length

  async function mountAndSend(id: number): Promise<void> {
    const { router } = await import('../../src/shared/router-instance')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    )
    await waitFor(() => expect(handler).toBeTruthy())
    handler!({ id, payload: { link: { type: 'matter', publicId: 'm_7fa3' } } })
    await waitFor(() => expect(router.state.location.pathname).toBe('/matters'))
  }

  test('id 为 0：落地到事项页，不请求「标记已读」', async () => {
    await mountAndSend(0)
    expect(markReadCalls()).toBe(0)
  })

  test('对照：id 为正整数时会请求「标记已读」', async () => {
    await mountAndSend(7)
    await waitFor(() => expect(markReadCalls()).toBe(1))
  })
})
