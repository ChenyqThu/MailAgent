// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import type { TeamsMessageDto } from '@shared/api/teams'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { resetTeamsWorkspace } from '@shared/state/teams'

import { stubStreamLayout } from './streamLayout'

const api = vi.hoisted(() => ({
  status: vi.fn(),
  getConversation: vi.fn(),
  listMessages: vi.fn(),
  markSeen: vi.fn(),
  listOutbound: vi.fn(),
  saveDraft: vi.fn()
}))
vi.mock('@shared/api/teams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/teams')>()),
  getTeamsApi: () => api
}))

const CONV = '19:room@thread.v2'
const T0 = 1_768_919_400_000

const message = (n: number, over: Partial<TeamsMessageDto> = {}): TeamsMessageDto => ({
  id: n,
  accountId: 'acc1',
  conversationId: CONV,
  messageId: T0 + n,
  version: T0 + n,
  clientMessageId: null,
  threadRootId: null,
  kind: 'user',
  messageType: 'Text',
  senderMri: '8:orgid:ada',
  senderName: 'Ada Lin',
  isFromMe: false,
  sentAtMs: T0 + n,
  editedAtMs: null,
  deletedAtMs: null,
  subject: null,
  importance: null,
  contentText: `message ${n}`,
  contentHtml: null,
  quotedMessageId: null,
  quotedPreview: null,
  mentionsMe: false,
  hasAttachments: false,
  mentions: [],
  attachments: [],
  reactions: null,
  replies: [],
  replyCount: 0,
  teamsWebUrl: '',
  ...over
})

const range = (from: number, to: number): TeamsMessageDto[] =>
  Array.from({ length: to - from + 1 }, (_, i) => message(from + i))

function given(
  items: TeamsMessageDto[],
  opts: { chatType?: string; seen?: number; hasOlder?: boolean; teamsWebUrl?: string } = {}
): void {
  const last = items.at(-1)!.messageId
  const seen = opts.seen === undefined ? last : T0 + opts.seen
  api.status.mockResolvedValue({ enabled: true, authState: 'OK', autoMarkReadOnView: true })
  api.getConversation.mockResolvedValue({
    conversationId: CONV,
    chatType: opts.chatType ?? 'group',
    displayName: 'Release room',
    memberCount: 2,
    members: [],
    localSeenThroughId: seen,
    serverReadHorizonId: null,
    isUnread: last > seen,
    unreadMentionCount: 0,
    lastMessageId: last,
    accessStatus: 'ok',
    composerDraft: null,
    teamsWebUrl: opts.teamsWebUrl ?? null
  })
  api.listMessages.mockResolvedValue({
    conversationId: CONV,
    chatType: opts.chatType ?? 'group',
    items,
    hasOlder: opts.hasOlder ?? false,
    hasNewer: false,
    oldestCursor: items[0].messageId,
    newestCursor: last,
    fetchedFromBridge: false,
    bridgeStatus: null
  })
}

async function open(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <TeamsConversationView host="tab" conversationId={CONV} />
        </QueryClientProvider>
      </I18nextProvider>
    </StrictMode>
  )
  await screen.findByText('Release room')
  await act(() => new Promise((done) => setTimeout(done, 50)))
}

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('conversation', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    resetTeamsWorkspace()
    vi.clearAllMocks()
    api.markSeen.mockResolvedValue(null)
    api.listOutbound.mockResolvedValue({ items: [] })
    api.saveDraft.mockResolvedValue({})
    setHidden(false)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  test('内容不满一屏也算看到了底部', async () => {
    stubStreamLayout({ viewport: 600 })
    given(range(1, 3), { seen: 1 })
    await open()
    expect(api.markSeen).toHaveBeenCalledWith(CONV, { messageId: T0 + 3, syncToTeams: true })
  })

  test('只看到未读线、没看到底部，不标为已看', async () => {
    stubStreamLayout({ viewport: 600 })
    given(range(1, 40), { seen: 10 })
    await open()
    expect(screen.getByTestId('teams-unread-divider')).toBeTruthy()
    expect(api.markSeen).not.toHaveBeenCalled()
  })

  test('窗口在后台时不标为已看，回到前台才标', async () => {
    stubStreamLayout({ viewport: 600 })
    given(range(1, 3), { seen: 1 })
    setHidden(true)
    await open()
    expect(api.markSeen).not.toHaveBeenCalled()
    act(() => setHidden(false))
    await waitFor(() => expect(api.markSeen).toHaveBeenCalledTimes(1))
  })

  test('加载更早的消息后，展开的回复还在原来那条上', async () => {
    stubStreamLayout({ viewport: 6000 })
    const post = (n: number): TeamsMessageDto =>
      message(n, {
        replies: [message(n + 0.5, { threadRootId: T0 + n, contentText: `reply to ${n}` })],
        replyCount: 1
      })
    given([post(20), post(21)], { chatType: 'channel', hasOlder: true })
    await open()
    fireEvent.click(screen.getAllByTestId('teams-channel-replies-toggle')[0])
    expect(screen.getByText('reply to 20')).toBeTruthy()

    given([post(10), post(11)], { chatType: 'channel' })
    fireEvent.click(screen.getByRole('button', { name: '加载更早的历史消息' }))
    await screen.findByText('message 10')
    expect(screen.getByText('reply to 20')).toBeTruthy()
    expect(screen.queryByText('reply to 10')).toBeNull()
  })

  test('「刷新」和「在 Teams 打开」在「更多」里，键盘能走到', async () => {
    stubStreamLayout({ viewport: 600 })
    const open_ = vi.spyOn(window, 'open').mockReturnValue(null)
    given(range(1, 3), { teamsWebUrl: 'https://teams.example.com/l/chat/1' })
    await open()
    expect(screen.queryByTestId('teams-open-native-btn')).toBeNull()

    const more = screen.getByRole('button', { name: '更多' })
    fireEvent.click(more)
    const refresh = await screen.findByTestId('teams-refresh-btn')
    expect(refresh.getAttribute('role')).toBe('menuitem')
    expect(screen.getByTestId('teams-open-native-btn').getAttribute('role')).toBe('menuitem')

    let finish = (): void => {}
    const page = await api.listMessages.mock.results[0].value
    api.listMessages.mockReturnValue(new Promise((resolve) => (finish = () => resolve(page))))
    fireEvent.click(refresh)
    await waitFor(() =>
      expect(screen.getByTestId('teams-freshness-indicator').textContent).toBe('正在刷新…')
    )
    await act(async () => finish())
    await waitFor(() =>
      expect(screen.getByTestId('teams-freshness-indicator').textContent).not.toBe('正在刷新…')
    )

    fireEvent.click(more)
    fireEvent.click(await screen.findByTestId('teams-open-native-btn'))
    await waitFor(() => expect(open_.mock.calls[0]?.[0]).toBe('https://teams.example.com/l/chat/1'))
  })

  test('没有 Teams 链接时，「更多」里只有刷新', async () => {
    stubStreamLayout({ viewport: 600 })
    given(range(1, 3))
    await open()
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    await screen.findByTestId('teams-refresh-btn')
    expect(screen.queryByTestId('teams-open-native-btn')).toBeNull()
  })

  test.each([
    ['zh-CN', '重要', '紧急', '机器人'],
    ['en-US', 'Important', 'Urgent', 'Bot']
  ])('%s 的重要、紧急、机器人标记', async (lng, important, urgent, bot) => {
    await i18n.changeLanguage(lng)
    stubStreamLayout({ viewport: 600 })
    given([
      message(1, { importance: 'high' }),
      message(2, { importance: 'urgent', senderName: 'Ben Ortiz', senderMri: '8:orgid:ben' }),
      message(3, { kind: 'bot', senderName: 'Build helper', senderMri: '28:build' })
    ])
    await open()
    for (const label of [important, urgent, bot]) expect(screen.getByText(label)).toBeTruthy()
  })

  test('插入链接的按钮写「插入」', async () => {
    stubStreamLayout({ viewport: 600 })
    given(range(1, 3))
    await open()
    fireEvent.click(screen.getByTestId('teams-composer-format-toggle'))
    fireEvent.click(screen.getByTestId('teams-composer-format-link'))
    fireEvent.change(screen.getByPlaceholderText(i18n.t('teams.composer.linkPrompt')), {
      target: { value: 'https://example.com' }
    })
    fireEvent.click(screen.getByRole('button', { name: '插入' }))
    expect(screen.getByTestId<HTMLTextAreaElement>('teams-composer-input').value).toBe(
      '[https://example.com](https://example.com)'
    )
  })
})
