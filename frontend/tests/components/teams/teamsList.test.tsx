// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import TeamsPeekList from '@shared/components/layout/peek/TeamsPeekList'
import { TeamsConversationList } from '@shared/components/teams/TeamsConversationList'
import { formatDate, formatListTime } from '@shared/format'
import { resetTeamsWorkspace, useTeamsWorkspace } from '@shared/state/teams'

const OLD = Date.now() - 40 * 86_400_000

const conv = (id: string, chatType: string): Record<string, unknown> => ({
  conversationId: `19:${id}@thread.v2`,
  chatType,
  displayName: id,
  topic: null,
  isUnread: true,
  openAttentionCount: 0,
  unreadMentionCount: 0,
  syncPolicyEffective: 'full',
  lastMessageAtMs: OLD,
  lastMessagePreview: 'hello'
})

const hit = {
  conversationId: '19:room@thread.v2',
  messageId: 7,
  source: 'local',
  chatType: 'group',
  conversationDisplayName: 'Release room',
  senderName: 'Ada Lin',
  sentAtMs: OLD,
  contentText: 'freeze',
  snippet: 'freeze'
}

const api = { status: vi.fn(), listConversations: vi.fn(), search: vi.fn(), syncNow: vi.fn() }

vi.mock('@shared/api/teams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/teams')>()),
  getTeamsApi: () => api
}))
vi.mock('@shared/components/teams/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/teams/hooks')>()),
  useTeamsEnabled: () => true
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn()
}))

const page = (items: unknown[], next: string | null = null): unknown => ({
  items,
  total: items.length,
  has_more: next !== null,
  next_cursor: next
})

function mount(node = <TeamsConversationList />): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
  return qc
}

const pickType = async (name: string): Promise<void> => {
  fireEvent.click(screen.getByTestId('teams-filter-type'))
  fireEvent.click(await screen.findByRole('menuitemradio', { name }))
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  resetTeamsWorkspace()
  vi.resetAllMocks()
  api.status.mockResolvedValue({ enabled: true, connected: true, lastSyncAtMs: Date.now() })
  api.listConversations.mockResolvedValue(page([conv('Release room', 'group')]))
  api.search.mockResolvedValue({ items: [], warnings: [] })
})
afterEach(cleanup)

describe('筛选', () => {
  test('一排只有四项，类型在下拉里，按钮上显示当前选的类型', async () => {
    mount()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '全部',
      '待处理',
      '提及我',
      '未读'
    ])
    expect(screen.getByTestId('teams-filter-type').textContent).toBe('类型')
    await pickType('群聊')
    expect(screen.getByTestId('teams-filter-type').textContent).toBe('群聊')
    await waitFor(() =>
      expect(api.listConversations).toHaveBeenCalledWith({ filter: 'group', limit: 100 })
    )
    await pickType('全部类型')
    expect(screen.getByTestId('teams-filter-type').textContent).toBe('类型')
  })

  test('类型和未读同时生效，翻完每一页再挑', async () => {
    api.listConversations.mockImplementation(({ filter, cursor }) =>
      Promise.resolve(
        filter !== 'unread'
          ? page([])
          : cursor === '200'
            ? page([conv('Design room', 'group')])
            : page([conv('Ada Lin', 'oneOnOne'), conv('Release room', 'group')], '200')
      )
    )
    mount()
    fireEvent.click(screen.getByRole('tab', { name: '未读' }))
    await screen.findByText('Ada Lin')
    await pickType('群聊')
    expect(await screen.findByText('Design room')).toBeTruthy()
    expect(screen.getByText('Release room')).toBeTruthy()
    expect(screen.queryByText('Ada Lin')).toBeNull()
  })

  test('原来的单选值仍然有效', () => {
    useTeamsWorkspace.getState().setFilter('channel')
    mount()
    expect(screen.getByTestId('teams-filter-type').textContent).toBe('频道')
    expect(screen.getByRole('tab', { name: '全部' }).getAttribute('aria-selected')).toBe('true')
  })

  test('没有结果时说明筛的是什么，一键清掉', async () => {
    api.listConversations.mockResolvedValue(page([]))
    mount()
    fireEvent.click(screen.getByRole('tab', { name: '未读' }))
    await pickType('群聊')
    expect(await screen.findByText('没有符合「未读 · 群聊」的会话')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(await screen.findByText('暂无 Teams 会话')).toBeTruthy()
    expect(useTeamsWorkspace.getState()).toMatchObject({ filter: 'all', chatType: null })
  })
})

test('会话页改列表缓存里的一条，列表马上跟着变', async () => {
  const qc = mount()
  await screen.findByText('Release room')
  act(() => {
    qc.setQueriesData<{ items: { displayName: string }[] }>(
      { queryKey: ['teams', 'conversations'] },
      (old) => old?.items && { ...old, items: [{ ...old.items[0]!, displayName: 'Renamed room' }] }
    )
  })
  expect(await screen.findByText('Renamed room')).toBeTruthy()
})

describe('搜索', () => {
  const type = (value: string): boolean =>
    fireEvent.change(screen.getByRole('searchbox'), { target: { value } })

  test('没有结果时，搜更早消息的入口只有一个', async () => {
    mount()
    type('zzzz')
    await screen.findByText('没有匹配的本地消息')
    const buttons = screen.getAllByRole('button', { name: '在 Teams 上搜更早消息' })
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0]!)
    await waitFor(() =>
      expect(api.search).toHaveBeenLastCalledWith({ q: 'zzzz', limit: 30, includeRemote: true })
    )
  })

  test('有结果时入口在结果数旁边，时间用短日期', async () => {
    api.search.mockResolvedValue({ items: [hit], warnings: [] })
    mount()
    type('freeze')
    expect(await screen.findByTestId('teams-search-remote-btn')).toBeTruthy()
    const time = formatListTime(new Date(OLD).toISOString(), 'zh-CN')
    expect(screen.getByText(time)).toBeTruthy()
  })
})

describe('较早的会话', () => {
  test.each([
    ['会话列表', <TeamsConversationList key="list" />],
    ['预览列表', <TeamsPeekList key="peek" onNavigate={() => {}} />]
  ])('%s用短日期，悬停看完整时间', async (_name, node) => {
    mount(node)
    const iso = new Date(OLD).toISOString()
    const time = await screen.findByText(formatListTime(iso, 'zh-CN'))
    fireEvent.mouseEnter(time)
    expect((await screen.findByRole('tooltip')).textContent).toBe(formatDate(iso, 'zh-CN'))
  })
})
