// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import type {
  TeamsConversationDetailDto,
  TeamsConversationSummaryDto,
  TeamsMessageDto,
  TeamsStatusResponse
} from '@shared/api/teams'
import { TeamsConversationList } from '@shared/components/teams/TeamsConversationList'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { TeamsMessageItem } from '@shared/components/teams/TeamsMessageItem'
import {
  buildTeamsStreamRows,
  parseTeamsMatterAnchor,
  parseTeamsReactions,
  sanitizeTeamsHtml,
  teamsSearchSegments
} from '@shared/components/teams/teamsMessageHelpers'
import { TeamsHealthCard } from '@shared/components/admin/TeamsHealthCard'
import { TeamsSettingsSection } from '@shared/components/settings/TeamsSettingsSection'
import { TeamsReauthDialog } from '@shared/components/teams/TeamsReauthDialog'
import { resetTeamsWorkspace } from '@shared/state/teams'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'

import { stubStreamLayout } from './streamLayout'

const mockStatus: TeamsStatusResponse = {
  enabled: true,
  connected: true,
  authState: 'OK',
  syncPaused: false,
  circuitState: 'CLOSED',
  circuitResetAtMs: null,
  autoMarkReadOnView: false,
  retentionDays: null,
  account: {
    accountId: 't1:8:orgid:me',
    tenantId: 't1',
    userMri: '8:orgid:me',
    email: 'me@example.com',
    displayName: 'Me',
    region: 'amer',
    teamsBaseUrl: 'https://teams.cloud.microsoft',
    authState: 'OK',
    lastRefreshAtMs: 1_768_919_000_000
  },
  attentionCount: 2,
  legacyDirExists: true,
  lastSyncAtMs: Date.now() - 12_000,
  bridgePort: 18790,
  queueDepth: { p0: 0, p1: 0, p2: 0 }
}

const mockConv: TeamsConversationDetailDto = {
  accountId: 't1:8:orgid:me',
  conversationId: '19:chan999@thread.tacv2',
  chatType: 'channel',
  topic: 'Release Channel',
  displayName: 'Engineering Releases',
  tenantId: 't1',
  teamId: 'team-1',
  teamName: 'Core Eng',
  hasExternalMembers: true,
  memberCount: 12,
  serverReadHorizonId: 100,
  localSeenThroughId: 100,
  syncPolicyUser: null,
  syncPolicyEffective: 'mentions_only',
  aiPolicy: 'enabled',
  isMuted: false,
  isPinned: false,
  isFavorite: false,
  isUnread: true,
  openAttentionCount: 1,
  unreadMentionCount: 1,
  lastMessageId: 103,
  lastMessageAtMs: 1_768_920_000_000,
  lastMessagePreview: 'Please review PR',
  lastSyncedAtMs: Date.now() - 15_000,
  accessStatus: 'ok',
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/channel/19%3Achan999%40thread.tacv2',
  composerDraft: null,
  backfillFloorMs: null,
  members: []
}

const mockMessages: TeamsMessageDto[] = [
  {
    id: 1,
    accountId: 't1:8:orgid:me',
    conversationId: '19:chan999@thread.tacv2',
    messageId: 101,
    version: 101,
    clientMessageId: null,
    threadRootId: null,
    kind: 'user',
    messageType: 'RichText/Html',
    senderMri: '8:orgid:alice',
    senderName: 'Alice Chen',
    isFromMe: false,
    sentAtMs: 1_768_919_400_000,
    editedAtMs: 1_768_919_450_000,
    deletedAtMs: null,
    subject: 'Hotfix Deploy',
    importance: 'high',
    contentText: 'Hi Me, deploying v2 now',
    contentHtml:
      '<p>Hi @Me, deploying v2 <img src="/api/teams/media/77" alt="shot" /><img src="https://us-api.asm.skype.com/v1/objects/evil/views/img" /></p>',
    quotedMessageId: null,
    quotedPreview: null,
    mentionsMe: true,
    hasAttachments: true,
    mentions: [{ ordinal: 0, mentionType: 'person', targetMri: '8:orgid:me', displayText: 'Me' }],
    attachments: [
      {
        id: 77,
        ordinal: 0,
        kind: 'image',
        name: 'shot.png',
        mime: 'image/png',
        sizeBytes: 1200,
        cacheState: 'cached',
        mediaUrl: '/api/teams/media/77'
      }
    ],
    reactions: [{ key: 'like', count: 3 }],
    replies: [
      {
        id: 10,
        accountId: 't1:8:orgid:me',
        conversationId: '19:chan999@thread.tacv2',
        messageId: 102,
        version: 102,
        clientMessageId: null,
        threadRootId: 101,
        kind: 'user',
        messageType: 'Text',
        senderMri: '8:orgid:bob',
        senderName: 'Bob',
        isFromMe: false,
        sentAtMs: 1_768_919_500_000,
        editedAtMs: null,
        deletedAtMs: null,
        subject: null,
        importance: null,
        contentText: 'Confirmed in staging',
        contentHtml: null,
        quotedMessageId: 101,
        quotedPreview: 'Hi Me, deploying v2 now',
        mentionsMe: false,
        hasAttachments: false,
        mentions: [],
        attachments: [],
        reactions: null,
        replies: [],
        replyCount: 0,
        teamsWebUrl: 'https://teams.microsoft.com/l/message/19%3Achan999%40thread.tacv2/102'
      }
    ],
    replyCount: 1,
    teamsWebUrl: 'https://teams.microsoft.com/l/message/19%3Achan999%40thread.tacv2/101'
  },
  {
    id: 2,
    accountId: 't1:8:orgid:me',
    conversationId: '19:chan999@thread.tacv2',
    messageId: 103,
    version: 104,
    clientMessageId: null,
    threadRootId: null,
    kind: 'user',
    messageType: 'RichText/Html',
    senderMri: '8:orgid:bob',
    senderName: 'Bob',
    isFromMe: false,
    sentAtMs: 1_768_919_600_000,
    editedAtMs: null,
    deletedAtMs: 1_768_919_700_000,
    subject: null,
    importance: null,
    contentText: '',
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
    teamsWebUrl: 'https://teams.microsoft.com/l/message/19%3Achan999%40thread.tacv2/103'
  },
  {
    id: 3,
    accountId: 't1:8:orgid:me',
    conversationId: '19:chan999@thread.tacv2',
    messageId: 104,
    version: 104,
    clientMessageId: null,
    threadRootId: null,
    kind: 'user',
    messageType: 'Text',
    senderMri: '8:orgid:me',
    senderName: 'Me',
    isFromMe: true,
    sentAtMs: 1_768_919_800_000,
    editedAtMs: null,
    deletedAtMs: null,
    subject: null,
    importance: null,
    contentText: 'Sounds good, thanks!',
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
    teamsWebUrl: 'https://teams.microsoft.com/l/message/19%3Achan999%40thread.tacv2/104'
  }
]

const apiMocks = {
  status: vi.fn(),
  updateSettings: vi.fn(),
  syncNow: vi.fn(),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  updatePolicy: vi.fn(),
  listMessages: vi.fn(),
  markSeen: vi.fn(),
  saveDraft: vi.fn(),
  sendMessage: vi.fn(),
  listOutbound: vi.fn(),
  cancelOutbound: vi.fn(),
  retryOutbound: vi.fn(),
  discardOutbound: vi.fn(),
  deleteMessage: vi.fn(),
  listDigests: vi.fn(),
  generateDigests: vi.fn(),
  listAttention: vi.fn(),
  dismissAttention: vi.fn(),
  resolveAttention: vi.fn(),
  snoozeAttention: vi.fn(),
  createProposal: vi.fn(),
  approveProposal: vi.fn(),
  sendApproved: vi.fn(),
  setWatch: vi.fn(),
  search: vi.fn(),
  listMembers: vi.fn(),
  searchPeople: vi.fn(),
  addMembers: vi.fn(),
  ensureOneOnOne: vi.fn()
}

vi.mock('@shared/api/teams', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/teams')>()
  return {
    ...actual,
    getTeamsApi: () => apiMocks
  }
})

function Wrapper({ children }: { children: React.ReactNode }): React.ReactElement {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } }
  })
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nextProvider>
  )
}

describe('teamsMessageHelpers security & parsing', () => {
  test('sanitizeTeamsHtml rewrites /api/teams/media/{id} and strips remote AMS URLs', () => {
    const html =
      '<p>Hello <img src="/api/teams/media/77" /><img src="https://us-api.asm.skype.com/v1/objects/abc/views/img" /><script>alert(1)</script></p>'
    const clean = sanitizeTeamsHtml(html)
    expect(clean).toContain('/teams/media/77')
    expect(clean).not.toContain('asm.skype.com')
    expect(clean).not.toContain('<script')
  })

  test('teamsSearchSegments splits <mark> hits and redacts a sensitive link even when a hit splits it', () => {
    expect(teamsSearchSegments('Freeze is at <mark>noon</mark> today')).toEqual([
      { t: 'Freeze is at ' },
      { t: 'noon', hit: true },
      { t: ' today' }
    ])
    expect(
      teamsSearchSegments('See https://x.sharepoint.com/a?<mark>tempauth</mark>=SECRET now')
    ).toEqual([{ t: 'See [Teams 链接] now' }])
  })

  test('parseTeamsMatterAnchor supports conv/thread/msg and rejects episode:*', () => {
    expect(parseTeamsMatterAnchor('conv:19:group@thread.v2')).toEqual({
      conversationId: '19:group@thread.v2',
      focusMessageId: null,
      focusThreadRootId: null
    })
    expect(parseTeamsMatterAnchor('msg:19:group@thread.v2/1768919400000')).toEqual({
      conversationId: '19:group@thread.v2',
      focusMessageId: 1768919400000,
      focusThreadRootId: null
    })
    expect(parseTeamsMatterAnchor('thread:19:chan@thread.tacv2/1768919000000')).toEqual({
      conversationId: '19:chan@thread.tacv2',
      focusMessageId: 1768919000000,
      focusThreadRootId: 1768919000000
    })
    expect(parseTeamsMatterAnchor('episode:42')).toBeNull()
  })

  test('parseTeamsReactions handles array and map formats', () => {
    expect(parseTeamsReactions([{ key: 'like', count: 2 }])).toEqual([
      { key: 'like', emoji: '👍', count: 2 }
    ])
    expect(parseTeamsReactions({ heart: 4 })).toEqual([{ key: 'heart', emoji: '❤️', count: 4 }])
  })

  test('buildTeamsStreamRows inserts unreadDivider before earliest non-self unread message', () => {
    const base = mockMessages[0]
    const readPeer: TeamsMessageDto = { ...base, id: 11, messageId: 100, isFromMe: false, replies: [] }
    const unreadSelf: TeamsMessageDto = { ...base, id: 12, messageId: 150, isFromMe: true, replies: [] }
    const unreadPeer: TeamsMessageDto = { ...base, id: 13, messageId: 200, isFromMe: false, replies: [] }
    const unreadPeer2: TeamsMessageDto = { ...base, id: 14, messageId: 250, isFromMe: false, replies: [] }

    const rowsWithUnread = buildTeamsStreamRows([readPeer, unreadSelf, unreadPeer, unreadPeer2], {
      hasOlder: true,
      chatType: 'group',
      unreadAfterId: 120
    })
    const dividerIdx = rowsWithUnread.findIndex((r) => r.type === 'unreadDivider')
    expect(dividerIdx).toBeGreaterThan(0)
    expect(rowsWithUnread[dividerIdx]).toEqual({
      type: 'unreadDivider',
      key: 'unread-divider',
      firstUnreadMessageId: 200
    })
    expect(rowsWithUnread[dividerIdx + 1]?.key).toBe('msg:200')
    expect(rowsWithUnread.filter((r) => r.type === 'unreadDivider')).toHaveLength(1)

    // Channel thread post whose root is older than watermark but contains an unread non-self reply
    const channelPostWithUnreadReply: TeamsMessageDto = {
      ...base,
      id: 15,
      messageId: 90,
      isFromMe: false,
      replies: [{ ...base.replies![0], id: 16, messageId: 300, isFromMe: false }]
    }
    const channelRows = buildTeamsStreamRows([channelPostWithUnreadReply], {
      hasOlder: false,
      chatType: 'channel',
      unreadAfterId: 120
    })
    expect(channelRows.some((r) => r.type === 'unreadDivider' && r.firstUnreadMessageId === 90)).toBe(true)

    // Already read conversation omits unreadDivider
    const readRows = buildTeamsStreamRows([readPeer, unreadSelf], {
      hasOlder: false,
      chatType: 'group',
      unreadAfterId: null
    })
    expect(readRows.some((r) => r.type === 'unreadDivider')).toBe(false)
  })
})

describe('TeamsConversationView dual-host (tab & drawer)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    resetTeamsWorkspace()
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.getConversation.mockResolvedValue(mockConv)
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'channel',
      items: mockMessages,
      total: 2,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 101,
      newestCursor: 103,
      fetchedFromBridge: false,
      bridgeStatus: null
    })
    apiMocks.markSeen.mockResolvedValue({
      conversationId: mockConv.conversationId,
      localSeenThroughId: 103,
      serverReadHorizonId: null,
      syncedToTeams: false
    })
    apiMocks.listOutbound.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listDigests.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.generateDigests.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listAttention.mockResolvedValue({
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.updateSettings.mockResolvedValue({
      enabled: true,
      syncPaused: false,
      autoMarkReadOnView: false,
      messageLayout: 'left',
      retentionDays: null,
      bridgeSynced: false
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete (window as unknown as { api?: unknown }).api
  })

  test('renders host="tab" with mentions, reactions, edited & tombstone markers, collapsible replies, and M2 composer', async () => {
    stubStreamLayout()
    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getByText('Engineering Releases')).toBeTruthy())
    expect(screen.getByTestId('teams-conversation-view').getAttribute('data-teams-host')).toBe('tab')
    expect(screen.getByTestId('teams-mention-me-badge')).toBeTruthy()
    expect(screen.getByTestId('teams-edited-marker')).toBeTruthy()
    expect(screen.getByTestId('teams-tombstone-marker')).toBeTruthy()
    expect(screen.getByTestId('teams-reaction-pill').textContent).toContain('3')
    expect(screen.getByTestId('teams-freshness-indicator')).toBeTruthy()

    // Channel replies collapsible
    const toggle = screen.getByTestId('teams-channel-replies-toggle')
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.getByText('Confirmed in staging')).toBeTruthy())

    // Viewing only sends syncToTeams: false by default (Owner Decision D3)
    await waitFor(() => expect(apiMocks.markSeen).toHaveBeenCalledWith(mockConv.conversationId, {
      messageId: 104,
      syncToTeams: false
    }))

    // Explicit "Mark as read (sync to Teams)" sends syncToTeams: true
    fireEvent.click(screen.getByTestId('teams-mark-read-sync-btn'))
    await waitFor(() =>
      expect(apiMocks.markSeen).toHaveBeenCalledWith(mockConv.conversationId, {
        messageId: 104,
        syncToTeams: true
      })
    )

    // M2 composer is mounted at the bottom of the dual-host conversation view
    expect(screen.getByTestId('teams-composer')).toBeTruthy()

    // Header "AI Agent" & "layout toggle" buttons are removed from conversation header
    expect(screen.queryByTestId('teams-open-main-agent-btn')).toBeNull()
    expect(screen.queryByTestId('teams-layout-toggle-btn')).toBeNull()
    expect(
      document.querySelector('[data-teams-message-id="104"]')?.getAttribute('data-align')
    ).toBe('right')
    expect(
      document.querySelector('[data-teams-message-id="101"]')?.getAttribute('data-align')
    ).toBe('left')
    // Icon-only markRead & openInTeams buttons + search & members toggles are present
    expect(screen.getByTestId('teams-conv-search-toggle')).toBeTruthy()
    expect(screen.getByTestId('teams-members-toggle')).toBeTruthy()
  })

  test('renders host="drawer" with open-in-tab action using the same component', async () => {
    const onOpenInTab = vi.fn()
    render(
      <Wrapper>
        <TeamsConversationView
          host="drawer"
          conversationId={mockConv.conversationId}
          focusMessageId={101}
          onOpenInTab={onOpenInTab}
        />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getByText('Engineering Releases')).toBeTruthy())
    expect(screen.getByTestId('teams-conversation-view').getAttribute('data-teams-host')).toBe('drawer')
    fireEvent.click(screen.getByTestId('teams-drawer-open-tab-btn'))
    expect(onOpenInTab).toHaveBeenCalledWith(mockConv.conversationId, 101)
  })
})

describe('TeamsMessageItem body', () => {
  afterEach(cleanup)

  test('keeps the body nodes when the row re-renders, so selected text survives', () => {
    const message: TeamsMessageDto = {
      ...mockMessages[0],
      contentHtml: '<p>See <a href="https://docs.example.com/plan">the plan</a></p>'
    }
    const row = (nonce: number): React.ReactElement => (
      <Wrapper>
        <TeamsMessageItem message={message} isChannelPost={false} avatarRefreshNonce={nonce} />
      </Wrapper>
    )
    const { rerender } = render(row(0))
    const link = screen.getByText('the plan')
    rerender(row(1))
    expect(screen.getByText('the plan')).toBe(link)
  })
})

describe('TeamsConversationList filters, FTS + remote search, and Pause Sync', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    resetTeamsWorkspace()
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.listConversations.mockResolvedValue({
      items: [mockConv as TeamsConversationSummaryDto],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.search.mockResolvedValue({
      query: 'hotfix',
      items: [],
      total: 0,
      totalIndexed: 10,
      has_more: false,
      next_cursor: null,
      warnings: [],
      remoteIncluded: false,
      remoteStatus: null
    })
    apiMocks.updateSettings.mockResolvedValue({
      enabled: true,
      syncPaused: true,
      autoMarkReadOnView: false,
      retentionDays: null,
      bridgeSynced: true
    })
  })

  afterEach(() => cleanup())

  test('renders status filters and the type menu, mentions_only badge, remote search trigger, and Pause Sync toggle', async () => {
    render(
      <Wrapper>
        <TeamsConversationList />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getByText('Engineering Releases')).toBeTruthy())
    for (const f of ['all', 'attention', 'mentions', 'unread']) {
      expect(document.querySelector(`[data-teams-filter="${f}"]`)).toBeTruthy()
    }
    fireEvent.click(screen.getByTestId('teams-filter-type'))
    for (const type of ['all', 'oneOnOne', 'group', 'channel', 'meeting']) {
      expect(screen.getByTestId(`teams-filter-type-${type}`)).toBeTruthy()
    }
    expect(screen.getByTestId('teams-conv-partial-badge').textContent).toContain('Mentions only')

    // Pause sync toggle
    fireEvent.click(screen.getByTestId('teams-pause-sync-toggle'))
    await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith({ syncPaused: true }))

    // Search triggers local first, explicit button triggers includeRemote=true
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'hotfix' } })
    await waitFor(() =>
      expect(apiMocks.search).toHaveBeenCalledWith({
        q: 'hotfix',
        limit: 30,
        includeRemote: false
      })
    )
    fireEvent.click(await screen.findByTestId('teams-search-remote-btn'))
    await waitFor(() =>
      expect(apiMocks.search).toHaveBeenCalledWith({
        q: 'hotfix',
        limit: 30,
        includeRemote: true
      })
    )
  })

  test('explains why a single Chinese character finds nothing', async () => {
    apiMocks.search.mockResolvedValue({
      query: '译',
      items: [],
      total: 0,
      totalIndexed: 10,
      has_more: false,
      next_cursor: null,
      warnings: ['cjk_too_short:译'],
      remoteIncluded: false,
      remoteStatus: null
    })
    render(
      <Wrapper>
        <TeamsConversationList />
      </Wrapper>
    )
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '译' } })
    expect(await screen.findByText(i18n.t('teams.search.cjkTooShort'))).toBeTruthy()
  })

  test('highlights search hits instead of printing the <mark> tags', async () => {
    apiMocks.search.mockResolvedValue({
      query: 'noon',
      items: [
        {
          conversationId: '19:group@thread.v2',
          messageId: 7,
          source: 'local',
          chatType: 'group',
          conversationDisplayName: 'Engineering Releases',
          senderName: 'Ada Lin',
          sentAtMs: 1768919400000,
          contentText: 'Freeze is at noon',
          snippet: 'Freeze is at <mark>noon</mark>'
        }
      ],
      total: 1,
      totalIndexed: 10,
      has_more: false,
      next_cursor: null,
      warnings: [],
      remoteIncluded: false,
      remoteStatus: null
    })
    render(
      <Wrapper>
        <TeamsConversationList />
      </Wrapper>
    )
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'noon' } })
    const hit = await screen.findByText('noon', { selector: 'mark' })
    expect(hit.closest('button')?.textContent).toContain('Ada Lin: Freeze is at noon')
  })
})

describe('TeamsSettingsSection', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.updateSettings.mockResolvedValue({
      enabled: true,
      syncPaused: false,
      autoMarkReadOnView: true,
      retentionDays: 90,
      bridgeSynced: true
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete (window as unknown as { api?: unknown }).api
  })

  test('renders opt-in toggle, auto-read toggle (default OFF), retention, Electron Sign-In/Disconnect, and legacy cleanup button', async () => {
    const loginMock = vi.fn().mockResolvedValue({ ok: true, data: {} })
    const logoutMock = vi.fn().mockResolvedValue({ ok: true, data: {} })
    const cleanupMock = vi
      .fn()
      .mockResolvedValue({ ok: true, data: { removed: true, path: '/Users/x/.teams-mcp-server' } })

    ;(window as unknown as { api?: unknown }).api = {
      teams: {
        status: vi.fn().mockResolvedValue({
          enabled: true,
          running: true,
          connected: true,
          hasSession: true,
          authState: 'OK',
          syncPaused: false,
          circuitState: 'CLOSED',
          circuitResetAtMs: null,
          account: {
            tenantId: 't1',
            userMri: '8:orgid:me',
            email: 'me@example.com',
            displayName: 'Me',
            region: 'amer',
            teamsBaseUrl: 'https://teams.cloud.microsoft'
          },
          capabilities: { messaging: true, calendar: true, substrate: true, graph: true },
          lastRefreshAtMs: null,
          nextProactiveRefreshAtMs: null,
          scheme: 'electron-partition',
          legacyDirExists: true,
          bridgePort: 18790
        }),
        login: loginMock,
        logout: logoutMock,
        pause: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        resume: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        cleanupLegacy: cleanupMock,
        setEnabled: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        onStatusChanged: () => () => {}
      }
    }

    render(
      <Wrapper>
        <TeamsSettingsSection />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getByTestId('teams-cleanup-legacy-btn')).toBeTruthy())
    expect(screen.getByTestId('teams-auto-read-switch').getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('teams-message-layout-switch').getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByTestId('teams-message-layout-switch'))
    await waitFor(() =>
      expect(apiMocks.updateSettings).toHaveBeenCalledWith({ messageLayout: 'left' })
    )

    fireEvent.click(screen.getByTestId('teams-login-btn'))
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId('teams-logout-btn'))
    await waitFor(() => expect(logoutMock).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId('teams-cleanup-legacy-btn'))
    await waitFor(() => expect(cleanupMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByTestId('teams-retention-input'), { target: { value: '90' } })
    fireEvent.click(screen.getByTestId('teams-retention-save-btn'))
    await waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledWith({ retentionDays: 90 }))
  })
})

describe('Teams live sync progress, 30-day re-auth banner/dialog, and TeamsHealthCard', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    resetTeamsWorkspace()
    useTeamsReauthStore.getState().closeDialog()
    vi.clearAllMocks()
    apiMocks.syncNow.mockResolvedValue({
      triggered: true,
      alreadyRunning: false,
      syncProgress: null
    })
    apiMocks.listDigests.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.generateDigests.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listAttention.mockResolvedValue({
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.updateSettings.mockResolvedValue({
      enabled: true,
      syncPaused: false,
      autoMarkReadOnView: false,
      messageLayout: 'left',
      retentionDays: null,
      bridgeSynced: false
    })
    apiMocks.listConversations.mockResolvedValue({
      items: [mockConv as TeamsConversationSummaryDto],
      total: 1,
      has_more: false,
      next_cursor: null
    })
  })

  afterEach(() => {
    useTeamsReauthStore.getState().closeDialog()
    cleanup()
    delete (window as unknown as { api?: unknown }).api
  })

  test('shows live sync progress banner, re-auth warning banner, quick re-auth dialog, and TeamsHealthCard', async () => {
    const loginMock = vi.fn().mockResolvedValue({ ok: true, data: {} })
    const now = Date.now()
    const syncProgress = {
      phase: 'syncing_messages' as const,
      startedAtMs: now - 5_000,
      updatedAtMs: now,
      conversationsTotal: 5,
      conversationsSynced: 2,
      messagesSynced: 48,
      currentConversation: 'Engineering Releases',
      error: null
    }

    ;(window as unknown as { api?: unknown }).api = {
      teams: {
        status: vi.fn().mockResolvedValue({
          enabled: true,
          running: true,
          connected: true,
          hasSession: true,
          authState: 'OK',
          syncPaused: false,
          circuitState: 'CLOSED',
          circuitResetAtMs: null,
          account: {
            tenantId: 't1',
            userMri: '8:orgid:me',
            email: 'me@example.com',
            displayName: 'Me',
            region: 'amer',
            teamsBaseUrl: 'https://teams.cloud.microsoft'
          },
          capabilities: { messaging: true, calendar: true, substrate: true, graph: true },
          lastRefreshAtMs: now - 3_600_000,
          nextProactiveRefreshAtMs: now + 72_000_000,
          interactiveAuthAtMs: now - 28 * 86_400_000,
          authExpiresAtMs: now + 2 * 86_400_000,
          authDaysLeft: 2,
          scheme: 'electron-partition',
          legacyDirExists: false,
          bridgePort: 18790
        }),
        login: loginMock,
        logout: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        pause: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        resume: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        cleanupLegacy: vi.fn().mockResolvedValue({ ok: true, data: { removed: false, path: '' } }),
        setEnabled: vi.fn().mockResolvedValue({ ok: true, data: {} }),
        onStatusChanged: () => () => {}
      }
    }

    apiMocks.status.mockResolvedValue({
      ...mockStatus,
      conversationCount: 5,
      syncProgress,
      interactiveAuthAtMs: now - 28 * 86_400_000,
      authExpiresAtMs: now + 2 * 86_400_000,
      authDaysLeft: 2
    })

    render(
      <Wrapper>
        <div>
          <TeamsConversationList />
          <TeamsHealthCard />
          <TeamsReauthDialog />
        </div>
      </Wrapper>
    )

    const progressBanner = await screen.findByTestId('teams-sync-progress-banner')
    expect(progressBanner.textContent).toContain('2/5')

    const reauthBanner = await screen.findByTestId('teams-reauth-banner')
    expect(reauthBanner).toBeTruthy()

    const healthCard = await screen.findByTestId('teams-health-card')
    expect(healthCard.textContent).toContain('2')
    expect(screen.getByTestId('admin-teams-reauth-btn')).toBeTruthy()

    fireEvent.click(screen.getByTestId('teams-reauth-banner-btn'))
    expect(await screen.findByTestId('teams-reauth-dialog')).toBeTruthy()

    fireEvent.click(screen.getByTestId('teams-reauth-submit-btn'))
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(apiMocks.syncNow).toHaveBeenCalledTimes(1))
  })

  test('viewing unread mentions_only conversation marks conv.lastMessageId seen, clears list cache isUnread, and hides raw senderMri', async () => {
    stubStreamLayout()
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } }
    })

    const unreadConv: TeamsConversationSummaryDto = {
      ...mockConv,
      conversationId: '19:unread-mentions@thread.v2',
      chatType: 'group',
      displayName: 'Unread Group',
      syncPolicyEffective: 'mentions_only',
      serverReadHorizonId: 1000,
      localSeenThroughId: 2000,
      isUnread: true,
      unreadMentionCount: 1,
      lastMessageId: 5000,
      lastMessageAtMs: 5000
    }

    qc.setQueryData(['teams', 'conversations', 'all', ''], {
      items: [unreadConv],
      hasMore: false
    })

    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.getConversation.mockResolvedValue({
      ...unreadConv,
      teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Aunread-mentions%40thread.v2',
      composerDraft: null,
      backfillFloorMs: null,
      members: []
    })
    apiMocks.listMessages.mockResolvedValue({
      items: [
        {
          ...mockMessages[0],
          conversationId: unreadConv.conversationId,
          messageId: 3000,
          version: 3000,
          senderMri: '8:orgid:raw-only-guid',
          senderName: null,
          replies: []
        }
      ],
      hasOlder: true,
      hasNewer: false,
      oldestCursor: 3000,
      newestCursor: 3000,
      chatType: 'group',
      fetchedFromBridge: false
    })
    apiMocks.listOutbound.mockResolvedValue({ items: [] })
    apiMocks.markSeen.mockResolvedValue({
      conversationId: unreadConv.conversationId,
      localSeenThroughId: 5000,
      serverReadHorizonId: 1000,
      syncedToTeams: false
    })

    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={qc}>
          <TeamsConversationView host="tab" conversationId={unreadConv.conversationId} />
        </QueryClientProvider>
      </I18nextProvider>
    )

    await waitFor(() =>
      expect(apiMocks.markSeen).toHaveBeenCalledWith(unreadConv.conversationId, {
        messageId: 5000,
        syncToTeams: false
      })
    )

    await waitFor(() => {
      const listData = qc.getQueryData<{ items: TeamsConversationSummaryDto[] }>([
        'teams',
        'conversations',
        'all',
        ''
      ])
      expect(listData?.items[0]?.isUnread).toBe(false)
      expect(listData?.items[0]?.localSeenThroughId).toBe(5000)
    })

    // Raw 8:orgid MRI must never render as sender label
    expect(screen.queryByText('8:orgid:raw-only-guid')).toBeNull()
    expect(screen.getByText('Unknown')).toBeTruthy()

    // Unread divider remains latched from entry horizon even after markSeen clears list cache,
    // and initial mount with hasOlder=true must NOT spuriously trigger loadOlder (fetchOlder).
    expect(screen.getByTestId('teams-unread-divider')).toBeTruthy()
    expect(apiMocks.listMessages).toHaveBeenCalledTimes(1)
  })

  test('renders inline markdown (**AAA**) as strong bold in both Text and RichText/Html historical messages', () => {
    const rawHtmlWithMd = sanitizeTeamsHtml('<p>Hello **AAA** and `code`</p>')
    expect(rawHtmlWithMd).toContain('<strong>AAA</strong>')
    expect(rawHtmlWithMd).toContain('<code>code</code>')

    apiMocks.getConversation.mockResolvedValue({ ...mockConv })
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: mockConv.chatType,
      items: [
        {
          id: 910,
          accountId: mockConv.accountId,
          conversationId: mockConv.conversationId,
          messageId: 9100,
          version: 9100,
          clientMessageId: null,
          threadRootId: null,
          kind: 'user',
          messageType: 'Text',
          senderMri: '8:orgid:alice',
          senderName: 'Alice',
          isFromMe: false,
          sentAtMs: 1_768_919_100_000,
          editedAtMs: null,
          deletedAtMs: null,
          subject: null,
          importance: null,
          contentText: 'Status: **AAA**',
          contentHtml: null,
          quotedMessageId: null,
          quotedPreview: null,
          mentionsMe: false,
          hasAttachments: false,
          mentions: [],
          attachments: [],
          reactions: [],
          replies: [],
          replyCount: 0,
          teamsWebUrl: 'https://teams.microsoft.com/l/message/9100'
        }
      ],
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 9100,
      newestCursor: 9100,
      fetchedFromBridge: false,
      bridgeStatus: 'ok'
    })

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={qc}>
          <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
        </QueryClientProvider>
      </I18nextProvider>
    )

    return waitFor(() => {
      const strong = document.querySelector('strong')
      expect(strong?.textContent).toBe('AAA')
    })
  })

  test('renders incoming mention pills, supports CJK/space @ mentions, tiered freshness, conv search, and TeamsMembersPopover addMembers', async () => {
    await i18n.changeLanguage('zh-CN')
    const mentionHtml = sanitizeTeamsHtml(
      '<p><span itemtype="http://schema.skype.com/Mention" data-teams-mention="1" data-teams-mention-me="1">Alice Chen</span> please review</p>'
    )
    expect(mentionHtml).toContain('data-teams-mention="1"')
    expect(mentionHtml).toContain('data-teams-mention-me="1"')
    expect(mentionHtml).toContain('@Alice Chen')

    const twoHoursAgo = Date.now() - 2 * 3600 * 1000 - 30_000
    apiMocks.getConversation.mockResolvedValue({
      ...mockConv,
      chatType: 'group',
      memberCount: 2,
      hasExternalMembers: false,
      rosterKnown: true,
      lastSyncedAtMs: twoHoursAgo,
      members: [
        {
          mri: '8:orgid:alice',
          displayName: 'Alice Chen',
          email: 'alice@example.com',
          role: 'Member',
          isExternal: false,
          isBot: false,
          resolvedAtMs: twoHoursAgo
        },
        {
          mri: '8:orgid:sam',
          displayName: 'Sam Smith',
          email: 'sam@example.com',
          role: 'Member',
          isExternal: false,
          isBot: false,
          resolvedAtMs: twoHoursAgo
        }
      ]
    })
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      items: mockMessages,
      total: mockMessages.length,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 101,
      newestCursor: 104,
      fetchedFromBridge: false,
      bridgeStatus: null
    })
    apiMocks.listMembers.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      rosterKnown: true,
      memberCount: 2,
      hasExternalMembers: false,
      syncedRemote: false,
      items: [
        {
          mri: '8:orgid:alice',
          displayName: 'Alice Chen',
          email: 'alice@example.com',
          role: 'Member',
          isExternal: false,
          isBot: false,
          resolvedAtMs: twoHoursAgo
        },
        {
          mri: '8:orgid:sam',
          displayName: 'Sam Smith',
          email: 'sam@example.com',
          role: 'Member',
          isExternal: false,
          isBot: false,
          resolvedAtMs: twoHoursAgo
        }
      ]
    })
    apiMocks.searchPeople.mockResolvedValue({
      query: 'Bob',
      remoteIncluded: true,
      items: [
        {
          mri: '8:orgid:bob',
          displayName: 'Bob Lin',
          email: 'bob@example.com',
          jobTitle: 'Engineer',
          department: 'R&D',
          companyName: null,
          isExternal: false,
          avatarUrl: null
        }
      ],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.addMembers.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      rosterKnown: true,
      memberCount: 3,
      hasExternalMembers: false,
      syncedRemote: true,
      items: []
    })
    apiMocks.search.mockResolvedValue({
      query: 'Alpha',
      items: [
        {
          conversationId: mockConv.conversationId,
          conversationTitle: 'Engineering Releases',
          chatType: 'group',
          messageId: 101,
          senderName: 'Alice',
          sentAtMs: twoHoursAgo,
          contentText: 'Alpha release check',
          snippet: '<mark>Alpha</mark> release check',
          teamsWebUrl: null
        }
      ],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.sendMessage.mockResolvedValue({
      outboundId: 'out-1',
      conversationId: mockConv.conversationId,
      status: 'queued',
      bodyMarkdown: '你好 @Sam Smith',
      replyRootId: null,
      quotedMessageId: null,
      sendAtMs: Date.now() + 10_000,
      sentAtMs: null,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now()
    })

    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    // Tiered freshness displays hours rather than thousands of minutes, without polling interval noise
    await waitFor(() =>
      expect(screen.getByTestId('teams-freshness-indicator').textContent).toContain('2 小时前同步')
    )
    expect(screen.getByTestId('teams-freshness-indicator').textContent).not.toContain('10–30')

    // In-conversation search
    fireEvent.click(screen.getByTestId('teams-conv-search-toggle'))
    const searchInput = await screen.findByTestId('teams-conv-search-input')
    fireEvent.change(searchInput, { target: { value: 'Alpha' } })
    const hit = await screen.findByTestId('teams-conv-search-hit')
    expect(hit.textContent).toContain('Alpha release check')

    // Member popover & group Add Member
    fireEvent.click(screen.getByTestId('teams-members-toggle'))
    await waitFor(() => expect(screen.getByTestId('teams-members-popover')).toBeTruthy())
    fireEvent.click(screen.getByTestId('teams-members-add-toggle'))
    fireEvent.change(screen.getByTestId('teams-members-add-search-input'), {
      target: { value: 'Bob' }
    })
    const candidate = await screen.findByTestId('teams-members-person-candidate')
    fireEvent.click(candidate)
    fireEvent.click(screen.getByTestId('teams-members-add-confirm-btn'))
    await waitFor(() =>
      expect(apiMocks.addMembers).toHaveBeenCalledWith(mockConv.conversationId, {
        mris: ['8:orgid:bob'],
        shareHistoryMode: 'all'
      })
    )

    // CJK + space @ mention trigger & auto-match on send
    const composer = screen.getByTestId('teams-composer-input') as HTMLTextAreaElement
    fireEvent.change(composer, {
      target: { value: '你好@Sam S', selectionStart: 8, selectionEnd: 8 }
    })
    const option = await screen.findByTestId('teams-mention-option')
    expect(option.textContent).toContain('Sam Smith')

    // Also test manually typing @Alice Chen without clicking autocomplete
    fireEvent.change(composer, {
      target: { value: '你好 @Alice Chen @Sam Smith 请确认', selectionStart: 3, selectionEnd: 3 }
    })
    fireEvent.click(screen.getByTestId('teams-composer-send-btn'))
    await waitFor(() =>
      expect(apiMocks.sendMessage).toHaveBeenCalledWith(
        mockConv.conversationId,
        expect.objectContaining({
          mentions: expect.arrayContaining([
            expect.objectContaining({ mri: '8:orgid:alice', displayName: 'Alice Chen' }),
            expect.objectContaining({ mri: '8:orgid:sam', displayName: 'Sam Smith' })
          ])
        })
      )
    )
  })

  test('@ mention autocomplete renders >8 members without truncation', async () => {
    await i18n.changeLanguage('zh-CN')
    const nowMs = Date.now()
    const twelveMembers = Array.from({ length: 12 }, (_, idx) => ({
      mri: `8:orgid:m-${idx + 1}`,
      displayName: `Member ${idx + 1}`,
      email: `member${idx + 1}@example.com`,
      role: 'Member',
      isExternal: false,
      isBot: false,
      resolvedAtMs: nowMs
    }))
    apiMocks.getConversation.mockResolvedValue({
      ...mockConv,
      chatType: 'group',
      memberCount: 12,
      rosterKnown: true,
      members: twelveMembers
    })
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      items: mockMessages,
      total: mockMessages.length,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 101,
      newestCursor: 104,
      fetchedFromBridge: false,
      bridgeStatus: null
    })

    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    await screen.findByText('12 位成员')
    const composer = (await screen.findByTestId('teams-composer-input')) as HTMLTextAreaElement
    fireEvent.change(composer, {
      target: { value: '@', selectionStart: 1, selectionEnd: 1 }
    })
    await waitFor(() =>
      expect(screen.getAllByTestId('teams-mention-option').length).toBe(12)
    )
  })
})
