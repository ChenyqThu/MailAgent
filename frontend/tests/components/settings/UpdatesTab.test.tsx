// @vitest-environment happy-dom
// 「关于与更新」：检查或下载失败时，正文是能看懂的原因，原始报错只在「复制详情」里。

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { UpdaterStatus } from '@shared/api/types'
import { UpdatesTab } from '@shared/components/settings/tabs/UpdatesTab'
import i18n from '@shared/i18n'

const status = vi.hoisted(
  (): UpdaterStatus => ({
    state: 'error',
    currentVersion: '4.1.0',
    latestVersion: null,
    downloadPercent: null,
    message: 'net::ERR_PROXY_CONNECTION_FAILED',
    enabled: true,
    updatedAt: 0
  })
)

vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    updater: { status: async () => status, onEvent: () => () => {} },
    settings: { get: async () => ({ autoDownloadUpdates: false }) }
  }
  return { useMailApi: () => api }
})

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

test('检查更新失败：原始报错只在「复制详情」里', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  render(<UpdatesTab />)
  expect(await screen.findByText('没能检查或下载更新')).toBeTruthy()
  const alert = screen.getByRole('alert')
  expect(document.body.textContent).not.toContain('ERR_PROXY')
  fireEvent.click(within(alert).getByRole('button', { name: '复制详情' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`message: ${status.message}`))
})
