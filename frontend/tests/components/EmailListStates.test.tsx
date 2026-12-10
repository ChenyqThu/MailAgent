// @vitest-environment happy-dom
//
// 列表空着或加载失败时说明原因、给出下一步；邮箱登录失效时列表顶部有提示。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { DavMailHealthData } from '@shared/api/types'

const { rowsHook, davmailHealth } = vi.hoisted(() => ({
  rowsHook: vi.fn(),
  davmailHealth: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ admin: { davmailHealth } })
}))
vi.mock('@shared/hooks/useEmailListRows', () => ({ useEmailListRows: rowsHook }))
vi.mock('@shared/hooks/useEmailKeyboardNav', () => ({ useEmailKeyboardNav: () => {} }))
vi.mock('@shared/hooks/useInboxActionShortcuts', () => ({ useInboxActionShortcuts: () => {} }))
vi.mock('@shared/hooks/useBatchSelectionShortcuts', () => ({
  useBatchSelectionShortcuts: () => ({ extendTo: () => {} })
}))
vi.mock('@shared/components/email/EmailListHeader', () => ({ EmailListHeader: () => null }))
vi.mock('@shared/components/email/BatchActionBar', () => ({ BatchActionBar: () => null }))

import i18n from '@shared/i18n'
import { isAuthExpired } from '@shared/components/davmail/reauthUi'
import { EmailList } from '@shared/components/email/EmailList'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useEmailFilter } from '@shared/state/email-filter'

await i18n.changeLanguage('zh-CN')

function health(over: Partial<DavMailHealthData>): DavMailHealthData {
  return {
    enabled: true,
    level: 'ok',
    auth_days_left: null,
    last_oauth_error: null,
    ...over
  } as DavMailHealthData
}

const refetch = vi.fn()
function renderList(over: Record<string, unknown> = {}): void {
  rowsHook.mockReturnValue({
    activeId: null,
    orderedIds: [],
    rows: [],
    rowHeights: [],
    newIds: new Set(),
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: 1,
    refetch,
    isMailboxEmpty: false,
    listRef: { current: null },
    ...over
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <EmailList />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  davmailHealth.mockResolvedValue(health({}))
  useEmailFilter.setState({ view: 'inbox', customMailbox: null, tab: 'focused', unread: false })
})
afterEach(() => {
  cleanup()
  useDavMailReauthStore.setState({ open: false })
})

describe('空态按原因区分', () => {
  test('收件箱本来就没有邮件', () => {
    renderList({ isMailboxEmpty: true })
    expect(screen.getByText('收件箱已清空')).toBeTruthy()
  })

  test('被筛选滤掉：能一键清除筛选', () => {
    useEmailFilter.setState({ unread: true })
    renderList()
    expect(screen.getByText('没有符合当前筛选条件的邮件')).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    expect(useEmailFilter.getState().unread).toBe(false)
  })

  test('「重点」为空：能直接去「其他」', () => {
    renderList()
    expect(screen.getByText('「重点」里暂时没有邮件')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '查看「其他」' }))
    expect(useEmailFilter.getState().tab).toBe('other')
  })

  test('自定义文件夹为空', () => {
    useEmailFilter.setState({ customMailbox: 'Jira' })
    renderList({ isMailboxEmpty: true })
    expect(screen.getByText('这个文件夹是空的')).toBeTruthy()
  })
})

describe('加载失败', () => {
  test('从没取到过数据：说明原因，能重试，不显示空态', () => {
    renderList({ isError: true, error: new Error('boom'), dataUpdatedAt: 0, isMailboxEmpty: true })
    expect(screen.getByText('邮件列表没能加载')).toBeTruthy()
    expect(screen.queryByText('收件箱已清空')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test('取到过数据：不换成错误页', () => {
    renderList({ isError: true, error: new Error('boom') })
    expect(screen.queryByText('邮件列表没能加载')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })
})

describe('登录失效提示条', () => {
  test('认证失效：提示并打开重新登录', async () => {
    davmailHealth.mockResolvedValue(
      health({ level: 'critical', imap_login_ok: false, auth_days_left: -1 })
    )
    renderList()
    await screen.findByText('邮箱登录已失效，新邮件暂停同步')
    fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
    expect(useDavMailReauthStore.getState().open).toBe(true)
  })

  test('没有用 DavMail：不提示', async () => {
    davmailHealth.mockResolvedValue(
      health({ enabled: false, level: 'critical', imap_login_ok: false })
    )
    renderList()
    await vi.waitFor(() => expect(davmailHealth).toHaveBeenCalled())
    expect(screen.queryByText('邮箱登录已失效，新邮件暂停同步')).toBeNull()
  })

  test('快到期、偶尔一次登录失败、端口不通都不算失效', () => {
    expect(isAuthExpired(health({ level: 'warning', auth_days_left: 2 }))).toBe(false)
    expect(isAuthExpired(health({ level: 'warning', imap_login_ok: false }))).toBe(false)
    expect(isAuthExpired(health({ level: 'critical', imap_reachable: false }))).toBe(false)
    expect(
      isAuthExpired(health({ level: 'critical', imap_login_ok: true, auth_days_left: -1 }))
    ).toBe(false)
  })

  test('端口不通又恰好快到期：不说登录已失效', () => {
    const down = health({ level: 'critical', imap_login_ok: null, auth_days_left: 2 })
    expect(isAuthExpired(down)).toBe(false)
    expect(isAuthExpired({ ...down, auth_days_left: 0 })).toBe(true)
    expect(isAuthExpired({ ...down, last_oauth_error: 'AADSTS70043' })).toBe(true)
  })
})
