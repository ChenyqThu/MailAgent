// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'

await i18n.changeLanguage('zh-CN')

const toastSuccessMock = vi.fn()
const toastErrorMock = vi.fn()

vi.mock('@shared/state/toast', () => ({
  useToastStore: {
    getState: () => ({
      push: (toast: { title: string; detail?: string }) => toastErrorMock(toast.title, toast.detail)
    })
  },
  toastSuccess: toastSuccessMock,
  toastError: toastErrorMock,
  toastInfo: vi.fn()
}))

const mockManagedCookieDomains = vi.fn()
const mockClearManagedCookies = vi.fn()
const mockChromeProfiles = vi.fn()
const mockChromeCookieDomains = vi.fn()
const mockImportChromeCookies = vi.fn()

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    connector: {
      managedCookieDomains: mockManagedCookieDomains,
      clearManagedCookies: mockClearManagedCookies,
      chromeProfiles: mockChromeProfiles,
      chromeCookieDomains: mockChromeCookieDomains,
      importChromeCookies: mockImportChromeCookies
    }
  })
}))

const { BrowserCookieManagerPanel } = await import(
  '@shared/components/browser/BrowserCookieManagerPanel'
)

beforeEach(() => {
  toastSuccessMock.mockReset()
  toastErrorMock.mockReset()
  mockManagedCookieDomains.mockReset()
  mockClearManagedCookies.mockReset()
  mockChromeProfiles.mockReset()
  mockChromeCookieDomains.mockReset()
  mockImportChromeCookies.mockReset()

  mockManagedCookieDomains.mockResolvedValue({
    domains: [
      { domain: 'notion.so', count: 4 },
      { domain: 'oa.internal', count: 2 }
    ],
    total_cookies: 6
  })
  mockClearManagedCookies.mockResolvedValue({ cleared: 4, domain: 'notion.so' })
  mockChromeProfiles.mockResolvedValue({
    profiles: [{ profile_id: 'Default', name: 'Personal', user_name: 'u@corp.com', has_cookies: true }]
  })
  mockChromeCookieDomains.mockResolvedValue({
    profile_id: 'Default',
    domains: [
      { domain: 'github.com', count: 5, sensitive: false },
      { domain: 'oa.internal', count: 3, sensitive: false },
      { domain: 'chase.com', count: 2, sensitive: true }
    ],
    total_cookies: 10
  })
  mockImportChromeCookies.mockResolvedValue({
    ok: true,
    profile_id: 'Default',
    matched: 8,
    imported: 8,
    skipped: 0
  })
})

afterEach(() => {
  cleanup()
})

describe('BrowserCookieManagerPanel', () => {
  test('lists stored login domains, clears single domain and all domains with confirmation', async () => {
    render(<BrowserCookieManagerPanel initialTab="stored" />)

    await screen.findByText('notion.so')
    expect(screen.getByText('oa.internal')).toBeTruthy()

    const clearNotionBtn = screen.getByLabelText('清除此站点登录态 notion.so')
    fireEvent.click(clearNotionBtn)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('notion.so')
    expect(dialog.textContent).toContain('无法撤销')
    expect(mockClearManagedCookies).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '退出这个网站的登录' }))

    await waitFor(() => {
      expect(mockClearManagedCookies).toHaveBeenCalledWith({ domain: 'notion.so' })
    })

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '清除全部登录态' }))
    expect((await screen.findByRole('alertdialog')).textContent).toContain('所有网站都需要重新登录')
    fireEvent.click(screen.getByRole('button', { name: '退出所有网站的登录' }))
    await waitFor(() => {
      expect(mockClearManagedCookies).toHaveBeenCalledWith({})
    })
  })

  test('取消不清除；清除失败说清是哪件事，列表不变', async () => {
    render(<BrowserCookieManagerPanel initialTab="stored" />)
    fireEvent.click(await screen.findByLabelText('清除此站点登录态 notion.so'))
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    expect(mockClearManagedCookies).not.toHaveBeenCalled()

    mockClearManagedCookies.mockRejectedValueOnce(new Error('ECONNREFUSED 127.0.0.1'))
    fireEvent.click(screen.getByLabelText('清除此站点登录态 notion.so'))
    fireEvent.click(await screen.findByRole('button', { name: '退出这个网站的登录' }))
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1))
    expect(toastErrorMock.mock.calls[0][0]).toBe('浏览器操作没成功')
    expect(toastErrorMock.mock.calls[0][1]).not.toContain('ECONNREFUSED')
    expect(screen.getByText('notion.so')).toBeTruthy()
  })

  test('pre-selects non-sensitive Chrome domains, supports selection toggles, and imports domain subset', async () => {
    const onImported = vi.fn()
    render(<BrowserCookieManagerPanel initialTab="import" onImported={onImported} />)

    await screen.findByText('github.com')
    expect(screen.getByText('敏感/金融')).toBeTruthy()

    const githubBox = screen.getByRole('checkbox', { name: /github\.com/ })
    const chaseBox = screen.getByRole('checkbox', { name: /chase\.com/ })
    expect(githubBox.getAttribute('aria-checked')).toBe('true')
    expect(chaseBox.getAttribute('aria-checked')).toBe('false')

    // Clear selection -> import button disabled
    fireEvent.click(screen.getByRole('button', { name: '清空选择' }))
    const importBtn = screen.getByRole('button', { name: /导入所选登录态/ }) as HTMLButtonElement
    expect(importBtn.disabled).toBe(true)

    // Select non-sensitive again -> 2 selected -> submit
    fireEvent.click(screen.getByRole('button', { name: '全选非敏感' }))
    expect(importBtn.disabled).toBe(false)
    fireEvent.click(importBtn)

    await waitFor(() => {
      expect(mockImportChromeCookies).toHaveBeenCalledWith({
        profile_id: 'Default',
        domain_filters: ['github.com', 'oa.internal']
      })
    })
    expect(onImported).toHaveBeenCalledTimes(1)
    // Switches back to stored tab after import
    await screen.findByText('notion.so')
  })

  test.each([
    ['stored', mockManagedCookieDomains, '已保存的登录态没加载出来', 'notion.so'],
    ['import', mockChromeCookieDomains, '没能读取 Chrome 里的登录态', 'github.com']
  ] as const)('%s 列表读取失败：说明原因，可以重试，原始报错不进正文', async (tab, load, title, row) => {
    load.mockRejectedValueOnce(new Error('sqlite3.OperationalError: locked'))
    render(<BrowserCookieManagerPanel initialTab={tab} />)
    expect(await screen.findByText(title)).toBeTruthy()
    expect(document.body.textContent).not.toContain('sqlite3')
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText(row)).toBeTruthy()
    expect(screen.queryByText(title)).toBeNull()
  })
})
