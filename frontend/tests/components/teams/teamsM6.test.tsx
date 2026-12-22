// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import type {
  TeamsConversationDetailDto,
  TeamsConversationSummaryDto,
  TeamsMeetingContextResponse,
  TeamsMessageDto,
  TeamsStatusResponse
} from '@shared/api/teams'

const navigateMock = vi.fn()
const openExternalUrlMock = vi.fn()

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    useNavigate: () => navigateMock,
    useRouter: () => ({ navigate: navigateMock, history: { push: vi.fn() } })
  }
})

vi.mock('@shared/ipc/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/ipc/client')>()
  return {
    ...actual,
    openExternalUrl: (...args: unknown[]) => openExternalUrlMock(...args)
  }
})

const mattersApiMock = {
  list: vi.fn(),
  create: vi.fn(),
  listTags: vi.fn(),
  linkResource: vi.fn(),
  lookupResourceLinks: vi.fn(),
  createStakeholder: vi.fn(),
  duplicateCandidates: vi.fn(),
  get: vi.fn()
}

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApiMock
}))

vi.mock('@shared/components/matters/useMatterUndoToast', () => ({
  useMatterUndoToast: () => vi.fn()
}))

const apiMocks = {
  status: vi.fn(),
  syncNow: vi.fn(),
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
  getMeetingByEvent: vi.fn(),
  linkMeeting: vi.fn(),
  unlinkMeeting: vi.fn(),
  syncMeetings: vi.fn(),
  getTranscript: vi.fn(),
  syncTranscripts: vi.fn(),
  stageAttachment: vi.fn(),
  listChannels: vi.fn(),
  followChannel: vi.fn(),
  getContactDensity: vi.fn(),
  syncContactSuggestions: vi.fn(),
  search: vi.fn(),
  getContactActivity: vi.fn(),
  saveAttachmentToLibrary: vi.fn(),
  getLibraryRef: vi.fn(),
  getMeetingContext: vi.fn(),
  ensureOneOnOne: vi.fn()
}

vi.mock('@shared/api/teams', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/teams')>()
  return {
    ...actual,
    getTeamsApi: () => apiMocks
  }
})

import { TeamsConversationList } from '@shared/components/teams/TeamsConversationList'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { TeamsMessageItem } from '@shared/components/teams/TeamsMessageItem'
import { useCalendarFocus } from '@shared/state/calendar-focus'
import { resetTeamsWorkspace } from '@shared/state/teams'

const mockStatus: TeamsStatusResponse = {
  enabled: true,
  connected: true,
  authState: 'OK',
  syncPaused: false,
  circuitState: 'CLOSED',
  circuitResetAtMs: null,
  autoMarkReadOnView: false,
  messageLayout: 'split',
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
  attentionCount: 1,
  legacyDirExists: false,
  lastSyncAtMs: Date.now() - 5_000,
  bridgePort: 18790,
  queueDepth: { p0: 0, p1: 0, p2: 0 }
}

const mockMeetingConv: TeamsConversationDetailDto = {
  accountId: 't1:8:orgid:me',
  conversationId: '19:meeting_m6@thread.v2',
  chatType: 'meeting',
  topic: 'Q4 Architecture Review',
  displayName: 'Q4 Architecture Review',
  tenantId: 't1',
  teamId: null,
  teamName: null,
  hasExternalMembers: false,
  memberCount: 4,
  serverReadHorizonId: 100,
  localSeenThroughId: 100,
  syncPolicyUser: null,
  syncPolicyEffective: 'full',
  aiPolicy: 'enabled',
  isMuted: false,
  isPinned: false,
  isFavorite: false,
  isUnread: false,
  openAttentionCount: 1,
  unreadMentionCount: 0,
  lastMessageId: 501,
  lastMessageAtMs: 1_768_920_000_000,
  lastMessagePreview: 'Recording uploaded',
  lastSyncedAtMs: Date.now() - 5_000,
  accessStatus: 'ok',
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Ameeting_m6%40thread.v2/0',
  composerDraft: null,
  backfillFloorMs: null,
  members: [
    {
      mri: '8:orgid:alice',
      displayName: 'Alice Chen',
      email: 'alice@example.com',
      role: 'Member',
      isExternal: false,
      isBot: false,
      resolvedAtMs: 1_768_919_000_000
    }
  ]
}

const mockMessageWithFile: TeamsMessageDto = {
  id: 1,
  accountId: 't1:8:orgid:me',
  conversationId: '19:meeting_m6@thread.v2',
  messageId: 501,
  version: 501,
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
  contentText: 'Please review the Q4 spec before tomorrow.',
  contentHtml: null,
  quotedMessageId: null,
  quotedPreview: null,
  mentionsMe: false,
  hasAttachments: true,
  mentions: [],
  attachments: [
    {
      id: 88,
      ordinal: 0,
      kind: 'file',
      name: 'Q4-Spec.pdf',
      mime: 'application/pdf',
      sizeBytes: 20480,
      cacheState: 'remote',
      mediaUrl: null
    }
  ],
  reactions: [],
  replies: [],
  replyCount: 0,
  teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Ameeting_m6%40thread.v2/0?messageId=501'
}

function Wrapper({ children }: { children: React.ReactNode }): React.ReactElement {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nextProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  resetTeamsWorkspace()
  useCalendarFocus.getState().consume()
  vi.clearAllMocks()

  apiMocks.status.mockResolvedValue(mockStatus)
  apiMocks.listConversations.mockResolvedValue({
    items: [mockMeetingConv as unknown as TeamsConversationSummaryDto],
    total: 1,
    has_more: false,
    next_cursor: null
  })
  apiMocks.getConversation.mockResolvedValue(mockMeetingConv)
  apiMocks.listMessages.mockResolvedValue({
    conversationId: mockMeetingConv.conversationId,
    chatType: 'meeting',
    items: [mockMessageWithFile],
    total: 1,
    has_more: false,
    next_cursor: null,
    hasOlder: false,
    hasNewer: false,
    oldestCursor: 501,
    newestCursor: 501,
    fetchedFromBridge: false,
    bridgeStatus: null
  })
  apiMocks.listOutbound.mockResolvedValue({
    conversationId: mockMeetingConv.conversationId,
    items: [],
    total: 0,
    has_more: false,
    next_cursor: null
  })
  apiMocks.listDigests.mockResolvedValue({
    conversationId: mockMeetingConv.conversationId,
    items: [],
    total: 0,
    has_more: false,
    next_cursor: null
  })
  apiMocks.generateDigests.mockResolvedValue({
    conversationId: mockMeetingConv.conversationId,
    items: [],
    total: 0,
    has_more: false,
    next_cursor: null
  })
  apiMocks.listAttention.mockResolvedValue({
    items: [
      {
        id: 11,
        accountId: 't1:8:orgid:me',
        conversationId: mockMeetingConv.conversationId,
        conversationDisplayName: 'Q4 Architecture Review',
        chatType: 'meeting',
        triggerMessageId: 501,
        triggerThreadRootId: null,
        triggerSenderMri: '8:orgid:alice',
        triggerSenderName: 'Alice Chen',
        triggerPreview: 'Please review the Q4 spec before tomorrow.',
        triggerSentAtMs: 1_768_920_000_000,
        reason: 'mention',
        state: 'open',
        answeredByMessageId: null,
        snoozedUntilMs: null,
        updatedAtMs: 1_768_920_000_000,
        teamsWebUrl: mockMessageWithFile.teamsWebUrl
      }
    ],
    total: 1,
    has_more: false,
    next_cursor: null
  })
  const meetingCtx: TeamsMeetingContextResponse = {
    linkedEvent: {
      eventId: 42,
      icalUid: 'ICAL-M6-123',
      summary: 'Q4 Architecture Review',
      dtstart: '2026-12-16T10:00:00Z',
      dtend: '2026-12-16T11:00:00Z',
      organizer: 'alice@example.com'
    },
    transcriptsCount: 1,
    latestTranscriptId: 701
  }
  apiMocks.getMeetingContext.mockResolvedValue(meetingCtx)
  apiMocks.getTranscript.mockResolvedValue({
    id: 701,
    accountId: 't1:8:orgid:me',
    threadId: mockMeetingConv.conversationId,
    recordingStartMs: 1_768_920_000_000,
    recordingEndMs: 1_768_923_600_000,
    meetingTitle: 'Q4 Architecture Review',
    source: 'working_set_files',
    driveId: null,
    meetingCallId: null,
    documentLink: null,
    speakers: ['Alice Chen'],
    entryCount: 1,
    ingestedAtMs: 1_768_923_700_000,
    libraryFileId: 901,
    entries: [
      {
        ordinal: 0,
        startOffsetMs: 1000,
        endOffsetMs: 5000,
        speakerName: 'Alice Chen',
        text: 'Let us review M6 linkage.'
      }
    ]
  })
  apiMocks.saveAttachmentToLibrary.mockResolvedValue({
    fileId: 3001,
    virtualPath: 'my-docs/teams-files/2026-12/Q4-Spec.pdf',
    alreadyArchived: false
  })
  mattersApiMock.list.mockResolvedValue({
    items: [
      {
        public_id: 'MAT-0010',
        title: 'Q4 Architecture Signoff',
        status: 'active',
        version: 2
      }
    ],
    total: 1
  })
  mattersApiMock.listTags.mockResolvedValue({ items: [] })
  mattersApiMock.duplicateCandidates.mockResolvedValue([])
  mattersApiMock.lookupResourceLinks.mockResolvedValue({ results: {} })
  mattersApiMock.linkResource.mockResolvedValue({ matter: { public_id: 'MAT-0010', version: 3 } })
  mattersApiMock.create.mockResolvedValue({
    matter: { public_id: 'MAT-0099', title: 'New Matter', version: 1 }
  })
  mattersApiMock.createStakeholder.mockResolvedValue({ matter: { public_id: 'MAT-0099', version: 3 } })
})

afterEach(() => {
  cleanup()
})

describe('Teams M6 UI deliverables', () => {
  test('TeamsConversationList 不自己铺底，用细线和正文分栏', async () => {
    render(
      <Wrapper>
        <TeamsConversationList />
      </Wrapper>
    )
    const aside = await screen.findByLabelText('Teams')
    expect(aside.className).not.toMatch(/\bbg-/)
    expect(aside.className).toContain('border-[var(--hairline)]')

    const searchInput = screen.getByPlaceholderText('搜索本地 Teams 消息…')
    expect(searchInput.className).toContain('input-surface')
    expect(searchInput.className).toContain('border-ink-border')
  })

  test('TeamsMessageItem omits Save-to-Library button, opens remote files in Teams, and shows in-library badge when archived', async () => {
    const { rerender } = render(
      <Wrapper>
        <TeamsMessageItem message={mockMessageWithFile} isChannelPost={false} />
      </Wrapper>
    )

    expect(screen.queryByTestId('teams-att-save-library-btn')).toBeNull()
    const openTeamsBtn = screen.getByTestId('teams-att-open-teams-btn')
    expect(openTeamsBtn).toBeTruthy()

    const archivedMsg: TeamsMessageDto = {
      ...mockMessageWithFile,
      attachments: [
        {
          ...mockMessageWithFile.attachments[0],
          libraryFileId: 88
        }
      ]
    }
    rerender(
      <Wrapper>
        <TeamsMessageItem message={archivedMsg} isChannelPost={false} />
      </Wrapper>
    )

    const inLibBtn = screen.getByTestId('teams-att-open-library-btn')
    expect(inLibBtn.textContent).toContain('已在资料库')
    fireEvent.click(inLibBtn)
    expect(navigateMock).toHaveBeenCalledWith({ to: '/library', search: { file: '88' } })
  })

  test('TeamsConversationView meeting reverse bar navigates to /admin/calendar and opens TeamsTranscriptViewer', async () => {
    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockMeetingConv.conversationId} />
      </Wrapper>
    )

    const bar = await screen.findByTestId('teams-meeting-reverse-bar')
    expect(bar.textContent).toContain('Q4 Architecture Review')

    fireEvent.click(screen.getByTestId('teams-meeting-view-calendar-btn'))
    expect(useCalendarFocus.getState().pending).toMatchObject({
      icalUid: 'ICAL-M6-123',
      openDrawer: true
    })
    expect(navigateMock).toHaveBeenCalledWith({ to: '/admin/calendar', search: { view: 'today' } })

    fireEvent.click(screen.getByTestId('teams-meeting-view-transcript-btn'))
    await screen.findByTestId('teams-transcript-viewer')
    expect(apiMocks.getTranscript).toHaveBeenCalledWith(701)
  })

  test('TeamsConversationView links message to existing matter and creates new matter with msg anchor + stakeholder', async () => {
    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockMeetingConv.conversationId} />
      </Wrapper>
    )

    // Link from AI sidebar attention item to existing matter
    const attention = await screen.findByTestId('teams-sidebar-attention-item')
    fireEvent.click(attention.querySelector('[aria-haspopup="menu"]')!)
    fireEvent.click(screen.getByTestId('teams-attention-link-matter-btn'))
    await screen.findByTestId('teams-link-existing-matter-dialog')

    const submitLink = await screen.findByTestId('teams-link-existing-matter-submit')
    fireEvent.click(submitLink)
    await waitFor(() => {
      expect(mattersApiMock.linkResource).toHaveBeenCalledWith(
        'MAT-0010',
        expect.objectContaining({
          provider: 'msteams',
          kind: 'doc',
          external_key: 'msg:19:meeting_m6@thread.v2/501',
          confirmed: true
        }),
        expect.anything()
      )
    })

    // Create new matter from message action
    const createBtn = await screen.findByTestId('teams-msg-create-matter-btn')
    fireEvent.click(createBtn)

    await screen.findByDisplayValue('Please review the Q4 spec before tomorrow.')
    const submitButtons = screen.getAllByRole('button', { name: /新建事项/ })
    const submitCreate = submitButtons[submitButtons.length - 1]
    fireEvent.click(submitCreate)

    await waitFor(() => {
      expect(mattersApiMock.create).toHaveBeenCalled()
      expect(mattersApiMock.linkResource).toHaveBeenCalledWith(
        'MAT-0099',
        expect.objectContaining({
          provider: 'msteams',
          kind: 'doc',
          external_key: 'msg:19:meeting_m6@thread.v2/501',
          confirmed: true
        }),
        expect.anything()
      )
      expect(mattersApiMock.createStakeholder).toHaveBeenCalledWith(
        'MAT-0099',
        expect.objectContaining({
          person_key: 'alice@example.com',
          display_name: 'Alice Chen',
          email: 'alice@example.com'
        }),
        expect.anything()
      )
    })
  })
})
