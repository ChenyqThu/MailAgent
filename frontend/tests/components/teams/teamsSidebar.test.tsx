// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type {
  TeamsAttentionItemDto,
  TeamsConversationDetailDto,
  TeamsDigestCitationDto,
  TeamsMessageDto,
  TeamsOutboundItemDto
} from '@shared/api/teams'
import { TeamsAiSidebar } from '@shared/components/teams/TeamsAiSidebar'
import { formatTeamsTimestamp } from '@shared/components/teams/teamsMessageHelpers'
import { resolveSettingsLocation } from '@shared/lib/settingsPages'
import { AI_TAB_ANCHOR_IDS } from '@shared/lib/settingsTabs'

const CONV = '19:room@thread.v2'
const SENT_AT = 1_768_920_000_000

const conversation = (chatType: string, isWatched = false): TeamsConversationDetailDto =>
  ({
    conversationId: CONV,
    chatType,
    displayName: 'Release room',
    isWatched,
    aiPolicy: 'enabled',
    lastMessageId: null,
    lastMessageAtMs: null,
    members: []
  }) as unknown as TeamsConversationDetailDto

const attentionItem = {
  id: 51,
  conversationId: CONV,
  triggerMessageId: 301,
  triggerSenderMri: '8:orgid:grace.osei',
  triggerSenderName: 'Grace Osei',
  triggerPreview: 'Can you confirm the freeze time?',
  triggerSentAtMs: SENT_AT,
  reason: 'mention',
  state: 'open',
  teamsWebUrl: 'https://teams.example.com/l/message/1'
} as unknown as TeamsAttentionItemDto

const proposal = {
  outboundId: 'out-1',
  conversationId: CONV,
  bodyMarkdown: 'The freeze starts at noon.',
  status: 'proposed'
} as unknown as TeamsOutboundItemDto

const api = {
  status: vi.fn(),
  updateSettings: vi.fn(),
  listDigests: vi.fn(),
  generateDigests: vi.fn(),
  listAttention: vi.fn(),
  listOutbound: vi.fn(),
  resolveAttention: vi.fn(),
  dismissAttention: vi.fn(),
  snoozeAttention: vi.fn(),
  setWatch: vi.fn(),
  approveProposal: vi.fn(),
  discardOutbound: vi.fn()
}

const navigateMock = vi.fn()

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ navigate: navigateMock })
}))

vi.mock('@shared/api/teams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/teams')>()),
  getTeamsApi: () => api
}))

let qc: QueryClient

function renderSidebar(props: Partial<React.ComponentProps<typeof TeamsAiSidebar>> = {}): void {
  render(
    <QueryClientProvider client={qc}>
      <TeamsAiSidebar
        conversationId={CONV}
        conversation={conversation('group')}
        outboundItems={[]}
        onJumpToMessage={vi.fn()}
        onInsertDraft={vi.fn()}
        onOutboundMutated={vi.fn()}
        {...props}
      />
    </QueryClientProvider>
  )
}

const openMore = async (): Promise<void> => {
  const item = await screen.findByTestId('teams-sidebar-attention-item')
  fireEvent.click(item.querySelector('[aria-haspopup="menu"]')!)
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  vi.resetAllMocks()
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['teams', 'outbound', CONV], { conversationId: CONV, items: [] })
  api.status.mockResolvedValue({ digestEnabled: false })
  api.listDigests.mockResolvedValue({ items: [] })
  api.listAttention.mockResolvedValue({ items: [] })
})

afterEach(cleanup)

describe('待处理的每一条', () => {
  beforeEach(() => api.listAttention.mockResolvedValue({ items: [attentionItem] }))

  test('直接显示定位和已解决，其余在「更多」里，用键盘能走到', async () => {
    renderSidebar()
    const item = await screen.findByTestId('teams-sidebar-attention-item')
    const names = [...item.querySelectorAll('button')].map(
      (b) => b.getAttribute('aria-label') ?? b.textContent
    )
    expect(names).toEqual(['定位消息', '已解决', '更多'])

    await openMore()
    expect(screen.getAllByRole('menuitem').map((row) => row.textContent)).toEqual([
      '稍后（1 小时）',
      '忽略',
      '新建事项',
      '关联到已有事项'
    ])
    const first = screen.getByTestId('teams-attention-snooze-btn')
    await waitFor(() => expect(document.activeElement).toBe(first))
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByTestId('teams-attention-dismiss-btn'))
  })

  test('推迟还没完成时，已解决和忽略都不能点', async () => {
    api.snoozeAttention.mockReturnValue(new Promise(() => {}))
    renderSidebar()
    await openMore()
    fireEvent.click(screen.getByTestId('teams-attention-snooze-btn'))
    await waitFor(() => expect(api.snoozeAttention).toHaveBeenCalledWith(51, { minutes: 60 }))
    await waitFor(() =>
      expect(
        (screen.getByTestId('teams-attention-resolve-btn') as HTMLButtonElement).disabled
      ).toBe(true)
    )
    expect(screen.getByTestId('teams-attention-pending')).toBeTruthy()
    await openMore()
    fireEvent.click(await screen.findByTestId('teams-attention-dismiss-btn'))
    fireEvent.click(screen.getByTestId('teams-attention-snooze-btn'))
    expect(api.dismissAttention).not.toHaveBeenCalled()
    expect(api.snoozeAttention).toHaveBeenCalledTimes(1)
  })

  test('新建事项和关联事项把这条消息带过去', async () => {
    const onCreateMatter = vi.fn()
    const onLinkMatter = vi.fn()
    renderSidebar({ onCreateMatter, onLinkMatter })
    await openMore()
    fireEvent.click(screen.getByTestId('teams-attention-create-matter-btn'))
    await openMore()
    fireEvent.click(await screen.findByTestId('teams-attention-link-matter-btn'))
    const target = expect.objectContaining({ conversationId: CONV, messageId: 301 })
    expect(onCreateMatter).toHaveBeenCalledWith(target)
    expect(onLinkMatter).toHaveBeenCalledWith(target)
  })
})

describe('没有内容的分块', () => {
  test('建议草稿和待处理都为空时不显示，对话摘要一直在', async () => {
    renderSidebar()
    await waitFor(() => expect(screen.queryByText(/待我处理/)).toBeNull())
    expect(screen.queryByText(/建议草稿/)).toBeNull()
    expect(screen.getByText('对话摘要')).toBeTruthy()
  })

  test('有内容时标题带数量', async () => {
    api.listAttention.mockResolvedValue({ items: [attentionItem] })
    renderSidebar({ outboundItems: [proposal] })
    expect(await screen.findByText('待我处理（1）')).toBeTruthy()
    expect(screen.getByText('Agent 建议草稿（1）')).toBeTruthy()
  })

  test('还在读的时候不先占位，免得读完是空的又消失', () => {
    qc.removeQueries({ queryKey: ['teams', 'outbound', CONV] })
    api.listAttention.mockReturnValue(new Promise(() => {}))
    renderSidebar()
    expect(screen.queryByText('待我处理')).toBeNull()
    expect(screen.queryByText('Agent 建议草稿')).toBeNull()
    expect(screen.getByText('对话摘要')).toBeTruthy()
  })

  test('没读到时说明没读到，可以重新加载', async () => {
    qc.removeQueries({ queryKey: ['teams', 'outbound', CONV] })
    await qc.prefetchQuery({
      queryKey: ['teams', 'outbound', CONV],
      queryFn: () => Promise.reject(new Error('boom'))
    })
    api.listAttention.mockRejectedValue(new Error('boom'))
    api.listOutbound.mockResolvedValue({ items: [] })
    renderSidebar()
    expect(await screen.findByText('待处理没有读出来')).toBeTruthy()
    expect(screen.getByText('建议草稿没有读出来')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '重新加载' })[0]!)
    await waitFor(() => expect(screen.queryByText('建议草稿没有读出来')).toBeNull())
    expect(api.listOutbound).toHaveBeenCalledWith(CONV, { limit: 50 })
  })
})

test('摘要模型的设置按钮打开「模型」页，并滚到摘要那一节', async () => {
  renderSidebar()
  fireEvent.click(await screen.findByTestId('teams-digest-settings-btn'))
  const { to, search } = navigateMock.mock.calls[0]![0]
  expect(to).toBe('/settings')
  expect(resolveSettingsLocation(search)).toEqual({
    tab: 'ai',
    section: 'models',
    anchor: AI_TAB_ANCHOR_IDS.teamsDigest
  })
})

describe('摘要引用', () => {
  const withCitations = (citations: TeamsDigestCitationDto[]): void => {
    api.listDigests.mockResolvedValue({
      items: [{ id: 1, digestKind: 'today', lastMessageId: 9, aiSummary: '摘要', citations }]
    })
  }
  const labels = async (): Promise<(string | null)[]> =>
    (await screen.findAllByTestId('teams-digest-citation-btn')).map((b) => b.textContent)

  test('写姓名和时间，点了定位到那条消息', async () => {
    const onJumpToMessage = vi.fn()
    withCitations([{ messageId: 301, senderName: 'Grace Osei', sentAtMs: SENT_AT }])
    renderSidebar({ onJumpToMessage })
    expect(await labels()).toEqual([`Grace Osei · ${formatTeamsTimestamp(SENT_AT, 'zh-CN')}`])
    fireEvent.click(screen.getByTestId('teams-digest-citation-btn'))
    expect(onJumpToMessage).toHaveBeenCalledWith(301)
  })

  test('旧记录缺的部分从已经读到的消息里补，补不到就省去，不出现编号', async () => {
    withCitations([
      { messageId: 301 },
      { messageId: 302, senderName: 'Grace Osei' },
      { messageId: 303, senderName: '8:orgid:abc', sentAtMs: SENT_AT },
      { messageId: 304 }
    ])
    renderSidebar({
      messages: [
        { messageId: 301, senderName: 'Ada Lin', sentAtMs: SENT_AT } as unknown as TeamsMessageDto
      ]
    })
    const time = formatTeamsTimestamp(SENT_AT, 'zh-CN')
    expect(await labels()).toEqual([`Ada Lin · ${time}`, 'Grace Osei', time, '查看原消息'])
  })
})

describe('关注', () => {
  const label = (): string | null => screen.getByTestId('teams-ai-watch-btn').textContent

  test.each(['oneOnOne', 'channel', 'meeting'])('%s 里说「会话」', async (chatType) => {
    api.setWatch.mockResolvedValue({ watched: true })
    renderSidebar({ conversation: conversation(chatType) })
    expect(label()).toBe('关注此会话')
    fireEvent.click(screen.getByTestId('teams-ai-watch-btn'))
    await waitFor(() => expect(api.setWatch).toHaveBeenCalledWith(CONV, true))
    cleanup()
    renderSidebar({ conversation: conversation(chatType, true) })
    expect(label()).toBe('已关注此会话')
  })

  test('群聊里的说法不变', () => {
    renderSidebar()
    expect(label()).toBe('关注此群聊')
    cleanup()
    renderSidebar({ conversation: conversation('group', true) })
    expect(label()).toBe('已开启群关注')
  })
})
