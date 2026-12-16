// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { useCommandPalette } from '@shared/state/command-palette'

const {
  mockSearch,
  mockListMailboxes,
  mockTeamsSearch,
  mockNavigate,
  teamsGate
} = vi.hoisted(() => ({
  mockSearch: vi.fn(),
  mockListMailboxes: vi.fn(),
  mockTeamsSearch: vi.fn(),
  mockNavigate: vi.fn(),
  teamsGate: { enabled: true }
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: {
      search: mockSearch,
      listMailboxes: mockListMailboxes,
      flag: vi.fn(),
      nlToDsl: vi.fn(),
      list: vi.fn(),
      listEnriched: vi.fn(),
      listByThread: vi.fn(),
      get: vi.fn(),
      body: vi.fn(),
      aiFields: vi.fn(),
      resync: vi.fn(),
      createDraft: vi.fn(),
      pin: vi.fn(),
      listPinnedIds: vi.fn()
    },
    llm: { run: vi.fn(), stats: vi.fn(), selftest: vi.fn() },
    attachment: { list: vi.fn(), localPath: vi.fn(), readDataUrl: vi.fn() },
    ai: { translate: vi.fn(), abortTranslate: vi.fn() },
    chat: {}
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
  useLibraryApi: () => ({
    search: async () => ({ query: '', mode: 'empty', hits: [], warnings: [] })
  })
}))

vi.mock('@shared/assistant/searchAgentClient', () => ({
  runGatewaySearchAgent: vi.fn(async () => ({ ok: true, hits: [], summary: null }))
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useRouter: () => ({ history: { push: vi.fn() } })
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({
    list: vi.fn(async () => ({ items: [] })),
    lookupResourceLinks: vi.fn(async () => ({ results: {} }))
  }),
  useMattersEnabled: () => false
}))

vi.mock('@shared/components/contacts/hooks', () => ({
  useContactsEnabled: () => ({ enabled: false, loading: false }),
  useContactsApi: () => ({ list: vi.fn(async () => ({ items: [], total: 0 })) })
}))

import i18n from '@shared/i18n'
import { CommandPalette } from '@shared/components/command/CommandPalette'
import { _resetSearchTabForTest, useSearchTabPage } from '@shared/state/search-tab'
import { resetTeamsWorkspace, useTeamsWorkspace } from '@shared/state/teams'

await i18n.changeLanguage('zh-CN')

function renderPalette(): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <CommandPalette />
    </QueryClientProvider>
  )
}

async function typeQuery(value: string): Promise<void> {
  const input = await screen.findByRole('combobox')
  fireEvent.change(input, { target: { value } })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  teamsGate.enabled = true
  useCommandPalette.getState().setOpen(false)
  _resetSearchTabForTest()
  resetTeamsWorkspace()
  mockListMailboxes.mockResolvedValue([
    { mailbox: '收件箱', total: 100, unread: 5, flagged: 2, failed: 0 }
  ])
  mockSearch.mockResolvedValue({ items: [], total_indexed: 1247 })
  mockTeamsSearch.mockResolvedValue({
    query: 'redis',
    items: [
      {
        conversationId: '19:group-ops@thread.v2',
        conversationDisplayName: 'Ops On-Call',
        chatType: 'group',
        messageId: 777,
        threadRootId: null,
        senderMri: '8:orgid:alice',
        senderName: 'Alice',
        sentAtMs: Date.now() - 60_000,
        subject: null,
        contentText: 'redis pod restarted',
        snippet: '<mark>redis</mark> pod restarted',
        source: 'local',
        teamsWebUrl: 'https://teams.microsoft.com'
      }
    ],
    total: 1,
    totalIndexed: 50,
    has_more: false,
    next_cursor: null,
    warnings: [],
    remoteIncluded: false,
    remoteStatus: null
  })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  useCommandPalette.getState().setOpen(false)
})

describe('CommandPalette — Teams lane', () => {
  test('Teams 启用时以 limit=5 搜索，渲染 TeamsHitRow 并支持点击跳转 /teams', async () => {
    useCommandPalette.getState().setOpen(true)
    renderPalette()
    await typeQuery('redis')
    await waitFor(() =>
      expect(mockTeamsSearch).toHaveBeenCalledWith({ q: 'redis', limit: 5 })
    )
    const senderEl = await screen.findByText('Alice')
    const row = senderEl.closest('li') as HTMLElement
    expect(row.textContent).toContain('Ops On-Call')
    expect(row.textContent).toContain('群聊')
    fireEvent.click(row)

    expect(useCommandPalette.getState().open).toBe(false)
    expect(useTeamsWorkspace.getState().selectedConversationId).toBe('19:group-ops@thread.v2')
    expect(useTeamsWorkspace.getState().focusMessageId).toBe(777)
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/teams' })
  })

  test('点击「在搜索页查看 Teams 结果」设置 activeTab=teams 并跳转 /search', async () => {
    useCommandPalette.getState().setOpen(true)
    renderPalette()
    await typeQuery('redis')
    const viewAllBtn = await screen.findByRole('button', { name: '在搜索页查看 Teams 结果' })
    fireEvent.click(viewAllBtn)

    expect(useCommandPalette.getState().open).toBe(false)
    expect(useSearchTabPage.getState().activeTab).toBe('teams')
    expect(useSearchTabPage.getState().query).toBe('redis')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/search' })
  })

  test('scope teams 仅显示 Teams 组，隐藏邮件组', async () => {
    useCommandPalette.getState().setOpen(true)
    renderPalette()
    await typeQuery('redis')
    await screen.findByText('Alice')
    expect(screen.getByText('邮件', { selector: 'h2 > span' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Teams/ }))
    await waitFor(() => expect(screen.queryByText('邮件', { selector: 'h2 > span' })).toBeNull())
    expect(screen.getByText('Alice')).toBeTruthy()
  })

  test('Teams 禁用时发出零次请求且不渲染 Teams 分组或 scope chip', async () => {
    teamsGate.enabled = false
    useCommandPalette.getState().setOpen(true)
    renderPalette()
    await typeQuery('redis')
    await waitFor(() => expect(screen.getByText('邮件', { selector: 'h2 > span' })).toBeTruthy())
    expect(mockTeamsSearch).not.toHaveBeenCalled()
    expect(screen.queryByText('在搜索页查看 Teams 结果')).toBeNull()
    expect(screen.queryByRole('button', { name: /Teams/ })).toBeNull()
  })
})
