// @vitest-environment happy-dom
//
// 列表空着或加载失败时说明原因、给出下一步；邮箱登录失效时列表顶部有提示。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { DavMailHealthData } from '@shared/api/types'

const { rowsHook, davmailHealth, stats, navigate } = vi.hoisted(() => ({
  rowsHook: vi.fn(),
  davmailHealth: vi.fn(),
  stats: vi.fn(),
  navigate: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ admin: { davmailHealth, stats } })
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate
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

function setOnline(online: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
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
  stats.mockResolvedValue({ sync_store: { last_sync_time: '2026-12-11T09:00:00' } })
  setOnline(true)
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

  test('自定义文件夹为空：能回到收件箱', () => {
    useEmailFilter.setState({ customMailbox: 'Jira' })
    renderList({ isMailboxEmpty: true })
    expect(screen.getByText('这个文件夹是空的')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '回到收件箱' }))
    expect(useEmailFilter.getState()).toMatchObject({ view: 'inbox', customMailbox: null })
  })

  test('首次同步还没跑完一轮：不说收件箱已清空', async () => {
    stats.mockResolvedValue({ sync_store: { last_sync_time: null } })
    renderList({ isMailboxEmpty: true })
    await screen.findByText('首次同步还没完成，邮件会陆续出现')
    expect(screen.queryByText('收件箱已清空')).toBeNull()
  })

  test('同步中断：不说收件箱已清空，能去看状态', async () => {
    davmailHealth.mockResolvedValue(health({ level: 'critical', imap_reachable: false }))
    renderList({ isMailboxEmpty: true })
    await screen.findByText('同步中断了，可能还有邮件没收下来')
    fireEvent.click(screen.getAllByRole('button', { name: '查看状态' }).at(-1)!)
    expect(navigate).toHaveBeenCalledWith({ to: '/admin/kanban', search: { focus: 'davmail' } })
  })

  test('「全部」为空：给出查看同步状态', async () => {
    useEmailFilter.setState({ view: 'all' })
    renderList({ isMailboxEmpty: true })
    await vi.waitFor(() => expect(stats).toHaveBeenCalled())
    expect(screen.getByText('还没有邮件')).toBeTruthy()
    expect(screen.getByRole('button', { name: '查看状态' })).toBeTruthy()
  })
})

describe('同步受阻提示条', () => {
  test('连不上 Exchange（不是登录问题）：提示，能重新检查和查看状态', async () => {
    davmailHealth.mockResolvedValue(
      health({ level: 'critical', imap_reachable: false, imap_login_ok: null })
    )
    renderList()
    await screen.findByText('连不上 Exchange，新邮件暂停同步')
    expect(screen.queryByText('邮箱登录已失效，新邮件暂停同步')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
    await vi.waitFor(() => expect(davmailHealth).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '查看状态' }))
    expect(navigate).toHaveBeenCalledWith({ to: '/admin/kanban', search: { focus: 'davmail' } })
  })

  test('断网：说明显示的是本机已有的邮件；联网后提示消失', async () => {
    setOnline(false)
    renderList()
    expect(screen.getByText('已离线，显示的是本机已有的邮件')).toBeTruthy()
    setOnline(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.queryByText('已离线，显示的是本机已有的邮件')).toBeNull()
  })

  test('只是有警告：不提示', async () => {
    davmailHealth.mockResolvedValue(health({ level: 'warning', auth_days_left: 2 }))
    renderList()
    await vi.waitFor(() => expect(davmailHealth).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('加载失败', () => {
  test('从没取到过数据：说明原因，能重试，不显示空态', () => {
    renderList({ isError: true, error: new Error('boom'), dataUpdatedAt: 0, isMailboxEmpty: true })
    expect(screen.getByText('邮件列表没能加载')).toBeTruthy()
    expect(screen.queryByText('收件箱已清空')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test('取到过数据：不换成错误页', () => {
    renderList({ isError: true, error: new Error('boom') })
    expect(screen.queryByText('邮件列表没能加载')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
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
