// @vitest-environment happy-dom
//
// 事项深链和事项功能的开关：功能确定关着时，深链放下的事项目标当场丢掉，不留到以后打开事项时
// 被误用；开着、或者还不知道开没开时，目标照常留给事项页消费。
// 重量级布局组件全部 mock 成空壳（事项页也是空壳，不会替我们消费目标）——测的是接线。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import * as React from 'react'

import type { DeeplinkTarget } from '@shared/lib/deeplink_target'

const { deeplinkListeners } = vi.hoisted(() => ({
  deeplinkListeners: [] as Array<(target: DeeplinkTarget) => void>
}))

vi.mock('@shared/ipc/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/ipc/client')>()
  return {
    ...actual,
    onIpcEvent: (channel: string, listener: (...args: unknown[]) => void) => {
      if (channel !== 'mailagent:deeplink') return () => undefined
      const typed = listener as (target: DeeplinkTarget) => void
      deeplinkListeners.push(typed)
      return () => {
        deeplinkListeners.splice(deeplinkListeners.indexOf(typed), 1)
      }
    }
  }
})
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

const { router } = await import('@shared/router-instance')
const { useMatterNavigation } = await import('@shared/components/matters/navigation')
const { APP_CONFIG_QUERY_KEY } = await import('@shared/hooks/useAppConfig')

const FLAGS = {
  mattersEnabled: true,
  matterAgentEnabled: true,
  contactsEnabled: true,
  contactAgentEnabled: true
}

/** flags 为 null：开关还没读到（请求一直不回来） */
async function mount(flags: typeof FLAGS | null): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (flags !== null) client.setQueryData(APP_CONFIG_QUERY_KEY, flags)
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  await waitFor(() => expect(deeplinkListeners.length).toBeGreaterThan(0))
}

function sendMatterDeeplink(): void {
  act(() => {
    for (const listener of [...deeplinkListeners])
      listener({ kind: 'matter', publicId: 'MAT-0001' })
  })
}

beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {}))
  )
  useMatterNavigation.getState().clear()
  await router.navigate({ to: '/settings', search: { tab: 'general' } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('事项深链：功能开关', () => {
  test('功能关着：目标丢掉，不留在导航状态里', async () => {
    await mount({ ...FLAGS, mattersEnabled: false })
    sendMatterDeeplink()
    await waitFor(() => expect(useMatterNavigation.getState().targetPublicId).toBeNull())
  })

  test('功能开着：目标留给事项页（对照）', async () => {
    await mount(FLAGS)
    sendMatterDeeplink()
    await waitFor(() => expect(router.state.location.pathname).toBe('/matters'))
    expect(useMatterNavigation.getState().targetPublicId).toBe('MAT-0001')
  })

  test('开关还没读到：目标留着，等读到再说', async () => {
    await mount(null)
    sendMatterDeeplink()
    await waitFor(() => expect(router.state.location.pathname).toBe('/matters'))
    expect(useMatterNavigation.getState().targetPublicId).toBe('MAT-0001')
  })
})
