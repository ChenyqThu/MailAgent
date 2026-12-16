// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { TeamsSearchHitDto } from '@shared/api/teams'

const memoryStore: Record<string, string> = {}
const localStorageStub = {
  getItem: (k: string) => (k in memoryStore ? memoryStore[k] : null),
  setItem: (k: string, v: string) => {
    memoryStore[k] = v
  },
  removeItem: (k: string) => {
    delete memoryStore[k]
  },
  clear: () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k]
  }
}
vi.stubGlobal('localStorage', localStorageStub)

const {
  mockSearch,
  mockTeamsSearch,
  mockLibrarySearch,
  mockNavigate,
  mockRouter,
  teamsGate
} = vi.hoisted(() => ({
  mockSearch: vi.fn(),
  mockTeamsSearch: vi.fn(),
  mockLibrarySearch: vi.fn(),
  mockNavigate: vi.fn(),
  mockRouter: {
    history: { push: vi.fn() },
    state: { location: { pathname: '/search', search: {}, searchStr: '' } }
  },
  teamsGate: { enabled: true }
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: { search: mockSearch },
    settings: { get: vi.fn() },
    report: { getConfig: vi.fn() }
  })
}))

vi.mock('@shared/api/teams', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTeamsApi: () => ({
    search: mockTeamsSearch
  })
}))

vi.mock('@shared/components/teams/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTeamsEnabled: () => teamsGate.enabled
}))

vi.mock('@shared/components/library/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLibraryApi: () => ({ search: mockLibrarySearch })
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersEnabled: () => false,
  useMattersApi: () => ({ list: vi.fn() })
}))

vi.mock('@shared/components/contacts/hooks', () => ({
  useContactsEnabled: () => ({ enabled: false, loading: false }),
  useContactsApi: () => ({ list: vi.fn() })
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useRouter: () => mockRouter
}))

import i18n from '@shared/i18n'
import { SearchTabPage } from '@shared/components/search/SearchTabPage'
import { TeamsHitRow } from '@shared/components/search/TeamsHitRow'
import { _resetSearchTabForTest } from '@shared/state/search-tab'
import { useSearchHistory } from '@shared/state/search-history'
import { MAIN_SLOT, useTabWorkspace } from '@shared/state/tab-workspace'
import { resetTeamsWorkspace, useTeamsWorkspace } from '@shared/state/teams'

await i18n.changeLanguage('zh-CN')

const PLACEHOLDER = '输入关键词，或用 from: has: mailbox: 精确检索'

function makeTeamsHit(overrides: Partial<TeamsSearchHitDto> = {}): TeamsSearchHitDto {
  return {
    conversationId: '19:group-alpha@thread.v2',
    conversationDisplayName: 'Core Infra',
    chatType: 'group',
    messageId: 9001,
    threadRootId: null,
    senderMri: '8:orgid:alice',
    senderName: 'Alice Wang',
    sentAtMs: Date.now() - 120_000,
    subject: null,
    contentText: 'redis cluster failover finished',
    snippet: '<mark>redis</mark> cluster failover finished<img src=x onerror=alert(1)>',
    source: 'local',
    teamsWebUrl: 'https://teams.microsoft.com/l/message/19:group-alpha@thread.v2/9001',
    ...overrides
  }
}

function renderPage(): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <SearchTabPage />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
  localStorageStub.clear()
  teamsGate.enabled = true
  mockRouter.state.location = { pathname: '/search', search: {}, searchStr: '' }
  mockNavigate.mockReset()
  mockSearch.mockReset().mockResolvedValue({
    items: [
      {
        internal_id: 101,
        subject: 'email redis alert',
        sender: 'Bob <bob@example.com>',
        date_received: '2026-12-15T09:00:00Z',
        mailbox: '收件箱',
        rank: -1.5,
        snippet: 'email <mark>redis</mark>',
        notion_page_id: null,
        notion_url: null,
        ai_priority: null,
        lang: 'en' as const
      }
    ],
    total_indexed: 50,
    parse_warnings: []
  })
  mockLibrarySearch.mockReset().mockResolvedValue({
    query: 'redis',
    mode: 'porter',
    hits: [],
    warnings: []
  })
  mockTeamsSearch.mockReset().mockResolvedValue({
    query: 'redis',
    items: [
      makeTeamsHit(),
      makeTeamsHit({
        conversationId: '19:meeting-xyz@thread.v2',
        conversationDisplayName: '19:meeting-xyz@thread.v2',
        chatType: 'meeting',
        messageId: 9002,
        senderMri: '8:orgid:raw-user',
        senderName: '8:orgid:raw-user',
        snippet: '<mark>redis</mark> meeting follow-up'
      })
    ],
    total: 2,
    totalIndexed: 100,
    has_more: false,
    next_cursor: null,
    warnings: [],
    remoteIncluded: false,
    remoteStatus: null
  })
  _resetSearchTabForTest()
  resetTeamsWorkspace()
  useSearchHistory.setState({ history: [], saved: [] })
  useTabWorkspace.setState({
    tabs: [],
    active: MAIN_SLOT,
    mainPage: 'today',
    mainBreadcrumb: null,
    maxTabs: 8,
    closedStack: []
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('TeamsHitRow', () => {
  test('清洗 8:orgid:/19: 字符串，消毒 <mark> 片段，并跳转 /teams 选中会话与消息', () => {
    render(
      <ul>
        <TeamsHitRow
          hit={makeTeamsHit({
            conversationDisplayName: '19:secret-thread@thread.v2',
            senderName: '8:orgid:0001-2222',
            chatType: 'meeting'
          })}
          flatIdx={0}
          selected={false}
          setHighlight={vi.fn()}
          queryTerms={['redis']}
        />
      </ul>
    )

    const row = screen.getByRole('option')
    expect(row.textContent).not.toContain('19:secret-thread')
    expect(row.textContent).not.toContain('8:orgid:')
    expect(row.textContent).toContain('Teams 对话')
    expect(row.textContent).toContain('未知成员')
    expect(row.textContent).toContain('会议')
    expect(row.querySelector('img')).toBeNull()
    expect(Array.from(row.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['redis'])

    fireEvent.click(row)
    expect(useTeamsWorkspace.getState().selectedConversationId).toBe('19:group-alpha@thread.v2')
    expect(useTeamsWorkspace.getState().focusMessageId).toBe(9001)
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/teams' })
  })
})

describe('SearchTabPage — Teams 并行检索与 Tab 切换', () => {
  test('Teams 启用时并行发 teams.search(limit=50) 且实时更新徽标，切到 Teams Tab 仅渲染 Teams 结果与键盘导航', async () => {
    renderPage()
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'redis' } })

    await waitFor(() =>
      expect(mockTeamsSearch).toHaveBeenCalledWith({ q: 'redis', limit: 50 })
    )
    await waitFor(() => expect(screen.getByTestId('search-tab-count-teams').textContent).toBe('2'))
    // 默认停在邮件 Tab
    await screen.findByText('alert', { exact: false })
    expect(screen.queryByText('Alice Wang')).toBeNull()

    fireEvent.click(screen.getByTestId('search-tab-teams'))
    await screen.findByText('Alice Wang')
    expect(screen.queryByText('alert', { exact: false })).toBeNull()
    // 原始 19: / 8:orgid: 不出现在渲染树中
    expect(document.body.textContent).not.toContain('19:meeting-xyz@thread.v2')
    expect(document.body.textContent).not.toContain('8:orgid:raw-user')

    // ↑/↓ + Enter 只走当前 Teams Tab 的列表：ArrowDown 选中第 2 条，Enter 跳转 /teams
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useTeamsWorkspace.getState().selectedConversationId).toBe('19:meeting-xyz@thread.v2')
    expect(useTeamsWorkspace.getState().focusMessageId).toBe(9002)
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/teams' })
  })

  test('URL ?tab=teams 参数直接激活 Teams Tab', async () => {
    mockRouter.state.location = {
      pathname: '/search',
      search: { tab: 'teams' },
      searchStr: '?tab=teams'
    }
    renderPage()
    await waitFor(() =>
      expect(screen.getByTestId('search-tab-teams').getAttribute('aria-selected')).toBe('true')
    )
  })

  test('Teams 关闭时隐藏 Teams Tab 且发出零次 Teams 请求', async () => {
    teamsGate.enabled = false
    renderPage()
    expect(screen.queryByTestId('search-tab-teams')).toBeNull()

    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'redis' } })
    await screen.findByText('alert', { exact: false })
    expect(mockTeamsSearch).not.toHaveBeenCalled()
  })
})
