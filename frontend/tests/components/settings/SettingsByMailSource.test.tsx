// @vitest-environment happy-dom
// 按收信方式显示设置：只对 Mail.app 有用的在「邮件账户与连接」，文件夹页只有 DavMail 才有。

import * as React from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('@shared/components/matters/hooks', () => ({ useMattersEnabled: () => true }))
vi.mock('@shared/hooks/useLlmProviders', async (original) => ({
  ...(await original<typeof import('@shared/hooks/useLlmProviders')>()),
  useProviderRegistryEnabled: () => true
}))
vi.mock('@shared/components/davmail/DavMailManagedCard', () => ({ DavMailManagedCard: () => null }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ admin: { davmailHealth: () => new Promise(() => {}) } })
}))

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18n from '@shared/i18n'
import { AccountsMailPage } from '@shared/components/settings/tabs/AccountsTab'
import {
  reachableSettingsPage,
  useVisibleSettingsPages,
  type VisibleSettingsPages
} from '@shared/components/settings/useSettingsPages'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { useEnvStore } from '@shared/state/env'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

function setBackend(backend: string): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: {
        path: '/tmp/.env',
        exists: true,
        values: { MAILAGENT_BACKEND: backend },
        managedKeys: [],
        secretKeys: []
      }
    }
  })
}

function visiblePages(): VisibleSettingsPages {
  let pages: VisibleSettingsPages = new Set()
  function Probe(): null {
    pages = useVisibleSettingsPages()
    return null
  }
  render(<Probe />)
  return pages
}

describe('能打开的子页', () => {
  test('Mail.app：没有文件夹页，链接过去落到第一页；防休眠能搜到', () => {
    setBackend('applescript')
    const pages = visiblePages()
    expect(pages.has('accounts/folders')).toBe(false)
    expect(reachableSettingsPage(pages, 'accounts/folders')).toBe('accounts/mail')
    expect(pages.has(SETTINGS_ANCHORS.keepAlive)).toBe(true)
  })

  test('DavMail：有文件夹页，没有防休眠', () => {
    setBackend('davmail')
    const pages = visiblePages()
    expect(pages.has('accounts/folders')).toBe(true)
    expect(pages.has(SETTINGS_ANCHORS.keepAlive)).toBe(false)
  })

  test('还没读到配置时先留着文件夹页', () => {
    useEnvStore.setState({ state: { status: 'loading' } })
    expect(visiblePages().has('accounts/folders')).toBe(true)
  })
})

describe('邮件账户与连接', () => {
  const page = (): void => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AccountsMailPage />
      </QueryClientProvider>
    )
  }

  test('Mail.app 的设置都在这一页', () => {
    setBackend('applescript')
    page()
    for (const label of ['Mail.app 账户名', '收件箱名', '监听邮箱']) {
      expect(screen.getByLabelText(label)).toBeTruthy()
    }
    expect(screen.getByRole('switch', { name: '阻止 Mac 自动休眠' })).toBeTruthy()
  })

  test('DavMail 收信时不显示它们', () => {
    setBackend('davmail')
    page()
    expect(screen.queryByLabelText('监听邮箱')).toBeNull()
    expect(screen.queryByRole('switch', { name: '阻止 Mac 自动休眠' })).toBeNull()
  })
})
