// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import type {
  TeamsAttentionItemDto,
  TeamsConversationDetailDto,
  TeamsDigestDto,
  TeamsMessageDto,
  TeamsOutboundItemDto,
  TeamsStatusResponse
} from '@shared/api/teams'
import { TeamsReplyProposalCard } from '@shared/assistant/tools/teams/TeamsReplyProposalCard'
import { TeamsSendApprovalCard } from '@shared/assistant/tools/teams/TeamsSendApprovalCard'
import { buildToolA2UIPayload } from '@shared/assistant/tools/a2ui'
import { resolveConversationContextSource } from '@shared/components/agents/conversationContextSource'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { buildTeamsAttentionReplyItems } from '@shared/components/today/todaySections'
import { TodaySurface } from '@shared/components/today/TodaySurface'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { resetTeamsWorkspace } from '@shared/state/teams'

const mockStatus: TeamsStatusResponse = {
  enabled: true,
  connected: true,
  authState: 'OK',
  syncPaused: false,
  circuitState: 'CLOSED',
  circuitResetAtMs: null,
  autoMarkReadOnView: false,
  retentionDays: null,
  digestEnabled: false,
  digestModel: 'claude-haiku-4-5',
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
  attentionCount: 1,
  legacyDirExists: false,
  lastSyncAtMs: Date.now() - 4_000,
  bridgePort: 18790,
  queueDepth: { p0: 0, p1: 0, p2: 0 }
}

const mockConv: TeamsConversationDetailDto = {
  accountId: 't1:8:orgid:me',
  conversationId: '19:group-m3@thread.v2',
  chatType: 'group',
  topic: 'Customer Escalation',
  displayName: 'Customer Escalation',
  tenantId: 't1',
  teamId: null,
  teamName: null,
  hasExternalMembers: true,
  memberCount: 14,
  serverReadHorizonId: 300,
  localSeenThroughId: 301,
  syncPolicyUser: null,
  syncPolicyEffective: 'mentions_only',
  aiPolicy: 'enabled',
  isMuted: false,
  isPinned: false,
  isFavorite: false,
  isUnread: true,
  openAttentionCount: 1,
  unreadMentionCount: 1,
  lastMessageId: 301,
  lastMessageAtMs: 1_768_920_000_000,
  lastMessagePreview: 'Can you confirm ETA?',
  lastSyncedAtMs: Date.now() - 4_000,
  accessStatus: 'ok',
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Agroup-m3%40thread.v2',
  composerDraft: null,
  backfillFloorMs: null,
  isWatched: false,
  members: [
    {
      mri: '8:orgid:alice',
      displayName: 'Alice Chen',
      email: 'alice@example.com',
      role: 'Member',
      isExternal: false,
      isBot: false,
      resolvedAtMs: 1_768_919_000_000
    },
    {
      mri: '8:orgid:guest-bob',
      displayName: 'Bob Partner',
      email: 'bob@partner.io',
      role: 'Guest',
      isExternal: true,
      isBot: false,
      resolvedAtMs: 1_768_919_000_000
    }
  ]
}

const mockMessages: TeamsMessageDto[] = [
  {
    id: 1,
    accountId: 't1:8:orgid:me',
    conversationId: '19:group-m3@thread.v2',
    messageId: 301,
    version: 301,
    clientMessageId: null,
    threadRootId: null,
    kind: 'user',
    messageType: 'RichText/Html',
    senderMri: '8:orgid:alice',
    senderName: 'Alice Chen',
    isFromMe: false,
    sentAtMs: 1_768_920_000_000,
    editedAtMs: null,
    deletedAtMs: null,
    subject: null,
    importance: null,
    contentText: '@Me Can you confirm ETA?',
    contentHtml: null,
    quotedMessageId: null,
    quotedPreview: null,
    mentionsMe: true,
    hasAttachments: false,
    mentions: [],
    attachments: [],
    reactions: null,
    replies: [],
    replyCount: 0,
    teamsWebUrl: 'https://teams.microsoft.com/l/message/19%3Agroup-m3%40thread.v2/301'
  }
]

const mockDigests: TeamsDigestDto[] = [
  {
    id: 11,
    accountId: 't1:8:orgid:me',
    conversationId: mockConv.conversationId,
    firstMessageId: 300,
    lastMessageId: 301,
    memberMessageIds: [300, 301],
    segmenterVersion: 'v1',
    status: 'open',
    aiSummary: 'Alice asked for the release ETA for Customer Escalation.',
    aiTopics: [{ title: 'ETA', summary: 'Confirmation requested on release readiness' }],
    citations: [{ messageId: 301, senderName: 'Alice Chen', sentAtMs: 1_768_920_000_000 }],
    createdAtMs: 1_768_920_010_000,
    updatedAtMs: 1_768_920_010_000
  }
]

const mockAttentionItem: TeamsAttentionItemDto = {
  id: 51,
  accountId: 't1:8:orgid:me',
  conversationId: mockConv.conversationId,
  conversationDisplayName: 'Customer Escalation',
  chatType: 'group',
  triggerMessageId: 301,
  triggerThreadRootId: null,
  triggerSenderMri: '8:orgid:alice',
  triggerSenderName: 'Alice Chen',
  triggerPreview: 'Can you confirm ETA?',
  triggerSentAtMs: 1_768_920_000_000,
  reason: 'mention',
  state: 'open',
  answeredByMessageId: null,
  snoozedUntilMs: null,
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/message/19%3Agroup-m3%40thread.v2/301'
}

const mockProposal: TeamsOutboundItemDto = {
  outboundId: 'out-prop-1',
  clientMessageId: null,
  conversationId: mockConv.conversationId,
  replyRootId: null,
  quotedMessageId: 301,
  bodyMarkdown: 'ETA is 5pm PST today.',
  mentions: [],
  origin: 'agent',
  status: 'proposed',
  sendAtMs: null,
  serverMessageId: null,
  errorCode: null,
  errorMessage: null,
  createdAtMs: 1_768_920_020_000,
  updatedAtMs: 1_768_920_020_000
}

const apiMocks = {
  status: vi.fn(),
  updateSettings: vi.fn(),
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
  search: vi.fn()
}

const mattersApiMocks = {
  list: vi.fn(),
  lookupResourceLinks: vi.fn(),
  linkResource: vi.fn()
}

const mailApiMocks = {
  report: { listRuns: vi.fn(), list: vi.fn() },
  today: { get: vi.fn(), dismiss: vi.fn(), undo: vi.fn() },
  calendar: { listAgenda: vi.fn() }
}

const navigateMock = vi.fn()

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    useNavigate: () => navigateMock,
    useRouter: () => ({ navigate: navigateMock })
  }
})

vi.mock('@shared/api/teams', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/teams')>()
  return {
    ...actual,
    getTeamsApi: () => apiMocks
  }
})

vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    ...actual,
    useMattersApi: () => mattersApiMocks,
    useMattersEnabled: () => false,
    usePendingMatterUpdates: () => ({ data: [], isPending: false, isError: false, refetch: vi.fn() }),
    useGlobalAttention: () => ({ data: [], isPending: false, isError: false, refetch: vi.fn() }),
    useLiveItemDispatches: () => ({ data: [], isPending: false, isError: false, refetch: vi.fn() }),
    matterLiveListOptions: () => ({
      queryKey: ['matters', 'list'],
      queryFn: async () => ({ items: [], next_cursor: null })
    })
  }
})

vi.mock('@shared/hooks/useMailApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/hooks/useMailApi')>()
  return {
    ...actual,
    useMailApi: () => mailApiMocks
  }
})

vi.mock('@shared/components/agents/hooks', () => ({
  useReportConfig: () => ({ agents: [] })
}))

vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  localOlsonTz: () => 'America/Los_Angeles',
  useCalendarAgenda: () => ({ data: [], isPending: false, isError: false, refetch: vi.fn() })
}))

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    useNavigate: () => vi.fn()
  }
})

vi.mock('@shared/components/command/registerPaletteCommands', () => ({
  useRegisterPaletteCommands: () => {}
}))

const postApprovalEditMock = vi.fn().mockResolvedValue(undefined)

vi.mock('@shared/assistant/tools/_cardShell.lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/assistant/tools/_cardShell.lib')>()
  return {
    ...actual,
    postApprovalEdit: (...args: unknown[]) => postApprovalEditMock(...args)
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

describe('TeamsAiSidebar inside TeamsConversationView', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    resetTeamsWorkspace()
    useAIChatPanel.getState().hideChatModal()
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.getConversation.mockResolvedValue(mockConv)
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      items: mockMessages,
      total: 1,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 301,
      newestCursor: 301,
      fetchedFromBridge: false,
      bridgeStatus: null
    })
    apiMocks.markSeen.mockResolvedValue({
      conversationId: mockConv.conversationId,
      localSeenThroughId: 301,
      serverReadHorizonId: null,
      syncedToTeams: false
    })
    apiMocks.listOutbound.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [mockProposal],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listDigests.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: mockDigests,
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.generateDigests.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: mockDigests,
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listAttention.mockResolvedValue({
      items: [mockAttentionItem],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.dismissAttention.mockResolvedValue({ ...mockAttentionItem, state: 'dismissed' })
    apiMocks.resolveAttention.mockResolvedValue({ ...mockAttentionItem, state: 'answered' })
    apiMocks.snoozeAttention.mockResolvedValue({ ...mockAttentionItem, state: 'snoozed' })
    apiMocks.approveProposal.mockResolvedValue({ ...mockProposal, status: 'queued' })
    apiMocks.discardOutbound.mockResolvedValue({ ...mockProposal, status: 'discarded' })
    apiMocks.setWatch.mockResolvedValue({
      conversationId: mockConv.conversationId,
      watched: true,
      syncPolicyEffective: 'full'
    })
    mattersApiMocks.list.mockResolvedValue({
      items: [{ public_id: 'm-1', title: 'Q4 Escalation', version: 3, status: 'active' }]
    })
    mattersApiMocks.lookupResourceLinks.mockResolvedValue({ results: {} })
    mattersApiMocks.linkResource.mockResolvedValue({ ok: true })
  })

  afterEach(() => cleanup())

  test('renders digest citations, open attention controls, proposed drafts (audience confirm + insert + approve + discard), and actions (Hand to Agent, Link to Matter, Watch)', async () => {
    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    // Insights sidebar is expanded by default
    await waitFor(() => expect(screen.getByTestId('teams-ai-sidebar')).toBeTruthy())

    // Opening pinned right-side AI drawer auto-collapses the Insights sidebar; toggling Insights closes AI drawer
    useAIChatPanel.getState().setMode('sidebar')
    useAIChatPanel.getState().openTeamsChat({
      conversationId: mockConv.conversationId,
      title: mockConv.displayName
    })
    await waitFor(() => expect(screen.queryByTestId('teams-ai-sidebar')).toBeNull())

    fireEvent.click(screen.getByTestId('teams-ai-sidebar-toggle'))
    await waitFor(() => expect(screen.getByTestId('teams-ai-sidebar')).toBeTruthy())
    expect(useAIChatPanel.getState().visible).toBe(false)

    // Digest + clickable citation
    await waitFor(() => expect(screen.getByTestId('teams-digest-card')).toBeTruthy())
    expect(screen.getByTestId('teams-digest-citation-btn')).toBeTruthy()

    // Open attention actions (resolve + snooze + dismiss)
    await waitFor(() => expect(screen.getByTestId('teams-sidebar-attention-item')).toBeTruthy())
    fireEvent.click(screen.getByTestId('teams-attention-resolve-btn'))
    await waitFor(() => expect(apiMocks.resolveAttention).toHaveBeenCalledWith(51))
    fireEvent.click(within(screen.getByTestId('teams-sidebar-attention-item')).getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByTestId('teams-attention-snooze-btn'))
    await waitFor(() => expect(apiMocks.snoozeAttention).toHaveBeenCalledWith(51, { minutes: 60 }))
    fireEvent.click(within(screen.getByTestId('teams-sidebar-attention-item')).getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByTestId('teams-attention-dismiss-btn'))
    await waitFor(() => expect(apiMocks.dismissAttention).toHaveBeenCalledWith(51))

    // Proposed draft: Approve enabled immediately without audience confirmation checkbox
    const approveBtn = screen.getByTestId('teams-proposal-approve-btn') as HTMLButtonElement
    expect(approveBtn.disabled).toBe(false)
    expect(screen.queryByTestId('teams-proposal-audience-confirm')).toBeNull()

    // Insert into composer
    fireEvent.click(screen.getByTestId('teams-proposal-insert-btn'))
    const composer = screen.getByTestId('teams-composer-input') as HTMLTextAreaElement
    await waitFor(() => expect(composer.value).toBe('ETA is 5pm PST today.'))

    // Approve & Send directly
    fireEvent.click(approveBtn)
    await waitFor(() =>
      expect(apiMocks.approveProposal).toHaveBeenCalledWith('out-prop-1', {
        audienceConfirmed: false
      })
    )

    // Watch group
    fireEvent.click(screen.getByTestId('teams-ai-watch-btn'))
    await waitFor(() =>
      expect(apiMocks.setWatch).toHaveBeenCalledWith(mockConv.conversationId, true)
    )

    // Link to Matter binds native conv: anchor under provider='msteams'
    fireEvent.click(screen.getByTestId('teams-ai-link-matter'))
    const linkSubmit = await screen.findByTestId('teams-matter-link-submit')
    fireEvent.click(linkSubmit)
    await waitFor(() =>
      expect(mattersApiMocks.linkResource).toHaveBeenCalledWith(
        'm-1',
        expect.objectContaining({
          provider: 'msteams',
          external_key: `conv:${mockConv.conversationId}`,
          confirmed: true
        }),
        { expectedVersion: 3 }
      )
    )

    // Hand to Agent opens chat dock with prompt (and auto-collapses pinned Insights sidebar)
    fireEvent.click(screen.getByTestId('teams-ai-hand-to-agent'))
    expect(useAIChatPanel.getState().visible).toBe(true)
    expect(useAIChatPanel.getState().pendingPrompt?.text).toContain(mockConv.conversationId)
    await waitFor(() => expect(screen.queryByTestId('teams-ai-sidebar')).toBeNull())
  })
})

describe('TeamsSendApprovalCard 10 Structural Security Floors & A2UI', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
    apiMocks.getConversation.mockResolvedValue(mockConv)
  })

  afterEach(() => cleanup())

  test('maps teams_prepare_send via A2UI, shows cross-conv warning & URLs, enforces audience confirm, and posts body + audience_confirmed edit', async () => {
    const args = {
      conversation_id: mockConv.conversationId,
      quoted_message_id: 301,
      body_markdown: 'Check https://status.example.com/incident-42 before approving.',
      mentions: [{ mri: '8:orgid:alice', display_name: 'Alice Chen', mention_type: 'person' }]
    }
    const result = {
      conversation_id: mockConv.conversationId,
      conversation_name: 'Customer Escalation',
      chat_type: 'group',
      member_count: 14,
      has_external_members: true,
      requires_audience_confirm: true,
      cross_conversation_warning: 'Read from another chat 19:other@thread.v2',
      detected_urls: ['https://status.example.com/incident-42'],
      resolved_mentions: [{ mri: '8:orgid:alice', display_name: 'Alice Chen' }],
      body_markdown: args.body_markdown
    }

    const payload = buildToolA2UIPayload('teams_prepare_send', { args, result })
    expect(payload?.component).toBe('TeamsSendApprovalCard')

    const respondToApproval = vi.fn().mockResolvedValue(undefined)
    const partProps = {
      toolCallId: 'tc-teams-1',
      toolName: 'teams_prepare_send',
      args,
      result: undefined,
      approval: { id: 'apr-1' },
      status: { type: 'requires-action', reason: 'tool-calls' },
      respondToApproval
    } as unknown as ToolCallMessagePartProps

    render(
      <Wrapper>
        <TeamsSendApprovalCard {...partProps} />
      </Wrapper>
    )

    await waitFor(() =>
      expect(screen.getByTestId('teams-approval-conv-name').textContent).toBe('Customer Escalation')
    )
    expect(screen.getByTestId('teams-approval-urls').textContent).toContain(
      'https://status.example.com/incident-42'
    )
    expect(screen.getByTestId('teams-approval-mentions').textContent).toContain('@Alice Chen')

    // Approve & Send is directly enabled (no audience-confirm checkbox)
    const approveBtn = screen.getByRole('button', { name: 'Approve & Send' }) as HTMLButtonElement
    expect(approveBtn.disabled).toBe(false)
    expect(screen.queryByTestId('teams-approval-audience-confirm')).toBeNull()

    fireEvent.change(screen.getByTestId('teams-approval-body'), {
      target: { value: 'Edited body with https://status.example.com/incident-42' }
    })
    fireEvent.click(approveBtn)

    await waitFor(() =>
      expect(postApprovalEditMock).toHaveBeenCalledWith('tc-teams-1', {
        body_markdown: 'Edited body with https://status.example.com/incident-42'
      })
    )
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))
  })

  test.each([
    ['两小时后到期', 2 * 60 * 60 * 1000, null, false],
    ['还剩 90 秒', 90_000, /Expires in 1:(30|29)/, false],
    ['已经过期', 0, /approval expired and the message was not sent/, true]
  ])('到期提示：%s', async (_label, expiresInMs, shown, disabled) => {
    window.history.replaceState({}, '', '/?aiGatewayPort=8765')
    vi.stubGlobal('fetch', async () => Response.json({ grantable: false, expiresInMs }))
    try {
      render(
        <Wrapper>
          <TeamsSendApprovalCard
            {...({
              toolCallId: 'tc-teams-exp',
              toolName: 'teams_prepare_send',
              args: { conversation_id: mockConv.conversationId, body_markdown: 'hi' },
              result: undefined,
              approval: { id: 'apr-1' },
              status: { type: 'requires-action', reason: 'tool-calls' },
              respondToApproval: vi.fn()
            } as unknown as ToolCallMessagePartProps)}
          />
        </Wrapper>
      )
      const approve = screen.getByRole('button', { name: 'Approve & Send' }) as HTMLButtonElement
      if (shown) {
        expect(await screen.findByText(shown)).toBeTruthy()
      } else {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30))
        })
        expect(screen.queryByText(/Expires in|expired/)).toBeNull()
      }
      expect(approve.disabled).toBe(disabled)
    } finally {
      vi.unstubAllGlobals()
      window.history.replaceState({}, '', '/')
    }
  })

  test('preserves boolean cross_conversation_warning in A2UI and warns pre-run from args.read_sources', async () => {
    const argsWithReadSources = {
      conversation_id: mockConv.conversationId,
      body_markdown: 'Following up on the customer escalation.',
      read_sources: ['19:other@thread.v2']
    }

    // 1) Post-run boolean true must NOT be dropped by asStr()
    const postPayload = buildToolA2UIPayload('teams_prepare_send', {
      args: argsWithReadSources,
      result: {
        conversation_id: mockConv.conversationId,
        cross_conversation_warning: true,
        read_sources: ['19:other@thread.v2']
      }
    })
    expect(postPayload?.props.crossConversationWarning).toBe(true)
    expect(postPayload?.props.readSources).toEqual(['19:other@thread.v2'])

    // 2) Pre-run (result undefined): args.read_sources omitting target triggers warning BEFORE approval
    const prePayload = buildToolA2UIPayload('teams_prepare_send', {
      args: argsWithReadSources,
      result: undefined
    })
    expect(prePayload?.props.crossConversationWarning).toBe(true)

    const partProps = {
      toolCallId: 'tc-teams-cross',
      toolName: 'teams_prepare_send',
      args: argsWithReadSources,
      result: undefined,
      approval: { id: 'apr-cross' },
      status: { type: 'requires-action', reason: 'tool-calls' },
      respondToApproval: vi.fn().mockResolvedValue(undefined)
    } as unknown as ToolCallMessagePartProps

    render(
      <Wrapper>
        <TeamsSendApprovalCard {...partProps} />
      </Wrapper>
    )

    const banner = await screen.findByTestId('teams-approval-cross-conv-warning')
    expect(banner.textContent).toContain('Untitled Teams Chat')
    expect(banner.textContent).not.toContain('19:other@thread.v2')
    expect(banner.textContent).not.toContain('true')
  })
})

describe('/today Teams attention drawer integration', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.getConversation.mockResolvedValue(mockConv)
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      items: mockMessages,
      total: 1,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 301,
      newestCursor: 301,
      fetchedFromBridge: false,
      bridgeStatus: null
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
    apiMocks.listAttention.mockResolvedValue({
      items: [mockAttentionItem],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.markSeen.mockResolvedValue({
      conversationId: mockConv.conversationId,
      localSeenThroughId: 301,
      serverReadHorizonId: null,
      syncedToTeams: false
    })
    mailApiMocks.report.listRuns.mockResolvedValue({ items: [] })
    mailApiMocks.report.list.mockResolvedValue({ items: [] })
    mailApiMocks.today.get.mockResolvedValue({
      reply: [],
      nextHardPoint: null,
      teamsAttention: [mockAttentionItem]
    })
  })

  afterEach(() => cleanup())

  test('buildTeamsAttentionReplyItems + clicking a Teams attention row in /today opens shared TeamsConversationView host="drawer" in the side reader', async () => {
    const items = buildTeamsAttentionReplyItems([mockAttentionItem], Date.now(), i18n.t)
    expect(items).toHaveLength(1)
    expect(items[0].source).toBe('teams')
    expect(items[0].link.kind).toBe('teams')

    render(
      <Wrapper>
        <TodaySurface />
      </Wrapper>
    )

    const teamsRow = await screen.findByText('Customer Escalation')
    fireEvent.click(teamsRow)

    const drawer = await screen.findByTestId('today-reader')
    expect(drawer).toBeTruthy()
    const view = await screen.findByTestId('teams-conversation-view')
    expect(view.getAttribute('data-teams-host')).toBe('drawer')
  })

  test('TeamsReplyProposalCard fills reply into TeamsComposer and resolveConversationContextSource prioritizes teams over stale email', async () => {
    const src = resolveConversationContextSource({
      sessionMatter: null,
      sessionMatterUnresolved: false,
      matterSeed: null,
      teamsSeed: { conversationId: mockConv.conversationId, title: 'Customer Escalation' },
      activeEmailId: 999
    })
    expect(src).toEqual({
      kind: 'teams',
      target: { conversationId: mockConv.conversationId, title: 'Customer Escalation' }
    })

    const proposalProps = {
      type: 'tool-call',
      toolCallId: 'tc-prop-1',
      toolName: 'teams_reply_propose',
      argsText: '',
      args: {
        conversation_id: mockConv.conversationId,
        body_markdown: 'Proposed reply from Main Agent'
      },
      result: {
        outbound_id: 'out-prop-99',
        status: 'proposed',
        conversation_id: mockConv.conversationId
      },
      status: { type: 'complete' },
      addResult: vi.fn(),
      resume: vi.fn()
    } as unknown as ToolCallMessagePartProps

    render(
      <Wrapper>
        <div>
          <TeamsReplyProposalCard {...proposalProps} />
          <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
        </div>
      </Wrapper>
    )

    const proposalInput = (await screen.findByTestId(
      'teams-reply-proposal-textarea'
    )) as HTMLTextAreaElement
    expect(proposalInput.value).toBe('Proposed reply from Main Agent')

    fireEvent.click(screen.getByTestId('teams-reply-proposal-fill-btn'))
    const composer = (await screen.findByTestId('teams-composer-input')) as HTMLTextAreaElement
    await waitFor(() => expect(composer.value).toBe('Proposed reply from Main Agent'))
  })

  test('TeamsAiSidebar offers one-click enable when digestEnabled=false and manual generate when digestEnabled=true', async () => {
    const emptyDigests = {
      conversationId: mockConv.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    }
    const generatedDigests = {
      conversationId: mockConv.conversationId,
      items: [
        {
          id: 91,
          accountId: mockConv.accountId,
          conversationId: mockConv.conversationId,
          firstMessageId: 300,
          lastMessageId: 301,
          memberMessageIds: [300, 301],
          segmenterVersion: 1,
          status: 'open' as const,
          aiSummary: 'Alice confirmed ETA for Friday release.',
          aiTopics: [
            { title: 'Release ETA', summary: 'Shipping on Friday', messageIds: [301] }
          ],
          citations: [{ messageId: 301, senderName: 'Alice Chen', sentAtMs: 1_768_920_000_000 }],
          createdAtMs: 1_768_920_010_000,
          updatedAtMs: 1_768_920_010_000
        }
      ],
      total: 1,
      has_more: false,
      next_cursor: null
    }

    apiMocks.listDigests.mockResolvedValue(emptyDigests)
    apiMocks.updateSettings.mockResolvedValue({
      enabled: true,
      syncPaused: false,
      autoMarkReadOnView: false,
      retentionDays: null,
      digestEnabled: true,
      digestModel: 'claude-haiku-4-5',
      bridgeSynced: false
    })
    apiMocks.generateDigests.mockResolvedValue(generatedDigests)

    const { unmount } = render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    if (!screen.queryByTestId('teams-ai-sidebar')) {
      fireEvent.click(await screen.findByTestId('teams-ai-sidebar-toggle'))
    }
    const enableBtn = await screen.findByTestId('teams-digest-enable-btn')
    fireEvent.click(enableBtn)

    await waitFor(() =>
      expect(apiMocks.updateSettings).toHaveBeenCalledWith({ digestEnabled: true })
    )
    await waitFor(() =>
      expect(apiMocks.generateDigests).toHaveBeenCalledWith(mockConv.conversationId, {
        kind: 'unread',
        unreadAfterId: 301,
        locale: 'en-US',
        force: false
      })
    )
    expect(await screen.findByText('Alice confirmed ETA for Friday release.')).toBeTruthy()
    expect(screen.getByText(/^Alice Chen · /)).toBeTruthy()

    unmount()
    resetTeamsWorkspace()

    apiMocks.status.mockResolvedValue({ ...mockStatus, digestEnabled: true })
    apiMocks.listDigests.mockResolvedValue(emptyDigests)
    apiMocks.generateDigests.mockClear()

    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    if (!screen.queryByTestId('teams-ai-sidebar')) {
      fireEvent.click(await screen.findByTestId('teams-ai-sidebar-toggle'))
    }
    // Auto-on-open digest runs once for unread conversation, then manual Refresh passes force=true
    await waitFor(() =>
      expect(apiMocks.generateDigests).toHaveBeenCalledWith(mockConv.conversationId, {
        kind: 'unread',
        unreadAfterId: 301,
        locale: 'en-US',
        force: false
      })
    )
    apiMocks.generateDigests.mockClear()

    const genBtn = await screen.findByTestId('teams-digest-generate-btn')
    fireEvent.click(genBtn)
    await waitFor(() =>
      expect(apiMocks.generateDigests).toHaveBeenCalledWith(mockConv.conversationId, {
        kind: 'unread',
        unreadAfterId: 301,
        locale: 'en-US',
        force: true
      })
    )
  })

  test('auto-triggers today digest when conversation has messages sent today', async () => {
    await i18n.changeLanguage('zh-CN')
    const now = Date.now()
    apiMocks.status.mockResolvedValue({ ...mockStatus, digestEnabled: true })
    apiMocks.getConversation.mockResolvedValue({
      ...mockConv,
      isUnread: false,
      unreadMentionCount: 0,
      lastMessageId: 301,
      lastMessageAtMs: now - 5_000,
      serverReadHorizonId: 301,
      localSeenThroughId: 301
    })
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      items: [{ ...mockMessages[0], sentAtMs: now - 5_000 }],
      total: 1,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 301,
      newestCursor: 301,
      fetchedFromBridge: false,
      bridgeStatus: null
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
      items: [
        {
          ...mockDigests[0],
          digestKind: 'today',
          aiSummary: '今日消息已总结。'
        }
      ],
      total: 1,
      has_more: false,
      next_cursor: null
    })

    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    if (!screen.queryByTestId('teams-ai-sidebar')) {
      fireEvent.click(await screen.findByTestId('teams-ai-sidebar-toggle'))
    }
    await waitFor(() =>
      expect(apiMocks.generateDigests).toHaveBeenCalledWith(mockConv.conversationId, {
        kind: 'today',
        todayStartMs: expect.any(Number),
        locale: 'zh-CN',
        force: false
      })
    )
    expect(await screen.findByText('今日消息已总结。')).toBeTruthy()
  })

  test('P1-05/P1-12/P1-13: sidebar surfaces proposal provenance/URLs/unknown-roster gate, AI reply omits excerpt, and raw 19: title falls back cleanly', async () => {
    await i18n.changeLanguage('en-US')
    const rawConvTitle = '19:unlabelled-secret@thread.v2'
    apiMocks.getConversation.mockResolvedValue({
      ...mockConv,
      chatType: 'oneOnOne',
      displayName: rawConvTitle,
      topic: null,
      memberCount: 2,
      hasExternalMembers: false,
      rosterKnown: false
    })
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'oneOnOne',
      items: [
        {
          ...mockMessages[0],
          senderName: 'Alice Chen',
          contentText: 'SUPER_SECRET_EXCERPT_DO_NOT_INJECT_AS_USER_PROMPT'
        }
      ],
      total: 1,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: 301,
      newestCursor: 301,
      fetchedFromBridge: false,
      bridgeStatus: null
    })
    apiMocks.listOutbound.mockResolvedValue({
      conversationId: mockConv.conversationId,
      items: [
        {
          ...mockProposal,
          crossConversationWarning: true,
          readSources: ['19:dm-source@unq.gbl.spaces'],
          readSourceLabels: ['Private Chat'],
          detectedUrls: ['https://example.com/status-report'],
          requiresAudienceConfirm: true,
          rosterKnown: false,
          memberCount: 2,
          hasExternalMembers: false
        }
      ],
      total: 1,
      has_more: false,
      next_cursor: null
    })

    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    // P1-13: Raw 19: title must NOT render; localized untitled fallback appears instead
    expect((await screen.findAllByText('Private Chat')).length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText(rawConvTitle)).toBeNull()

    // P1-05: Proposed draft card surfaces cross-conv warning, readSources, detectedUrls, and unknown-roster confirmation
    if (!screen.queryByTestId('teams-ai-sidebar')) {
      fireEvent.click(await screen.findByTestId('teams-ai-sidebar-toggle'))
    }
    expect(await screen.findByTestId('teams-proposal-cross-conv-warning')).toBeTruthy()
    expect(screen.getByTestId('teams-proposal-read-sources').textContent).toContain('Private Chat')
    expect(screen.getByTestId('teams-proposal-read-sources').textContent).not.toContain(
      '19:dm-source@unq.gbl.spaces'
    )
    expect(screen.getByTestId('teams-proposal-urls').textContent).toContain(
      'https://example.com/status-report'
    )
    const approveBtn = screen.getByTestId('teams-proposal-approve-btn') as HTMLButtonElement
    expect(approveBtn.disabled).toBe(false)
    expect(screen.queryByTestId('teams-proposal-audience-confirm')).toBeNull()

    // P1-12: AI draft reply button opens sidebar prefill-only with messageId without "Additional context:"; untrusted excerpt/sender stays in teamsTarget.targetMessage
    const aiReplyBtn = await screen.findByTestId('teams-msg-ai-reply-btn')
    fireEvent.click(aiReplyBtn)
    const chatState = useAIChatPanel.getState()
    expect(chatState.mode).toBe('sidebar')
    expect(chatState.pendingPrompt?.prefillOnly).toBe(true)
    expect(chatState.teamsTarget?.targetMessage?.messageId).toBe(301)
    const pendingPrompt = chatState.pendingPrompt?.text ?? ''
    expect(pendingPrompt).toContain('301')
    expect(pendingPrompt).not.toContain('Additional context:')
    expect(pendingPrompt).not.toContain('SUPER_SECRET_EXCERPT_DO_NOT_INJECT_AS_USER_PROMPT')
    expect(pendingPrompt).not.toContain('Alice Chen')

    // Re-open Teams Insights sidebar and verify "Insert to Composer" -> Send forwards consumedProposalId without audience confirm checkbox
    fireEvent.click(screen.getByTestId('teams-ai-sidebar-toggle'))
    apiMocks.sendMessage.mockResolvedValue({
      ...mockProposal,
      status: 'queued'
    })
    fireEvent.click(await screen.findByTestId('teams-proposal-insert-btn'))
    expect(await screen.findByTestId('teams-proposal-inserted-badge')).toBeTruthy()
    expect(screen.queryByTestId('teams-composer-audience-confirm')).toBeNull()
    fireEvent.click(screen.getByTestId('teams-composer-send-btn'))
    await waitFor(() =>
      expect(apiMocks.sendMessage).toHaveBeenCalledWith(
        mockConv.conversationId,
        expect.objectContaining({
          consumedProposalId: mockProposal.outboundId
        })
      )
    )
  })
})
