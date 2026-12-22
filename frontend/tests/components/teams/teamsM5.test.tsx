// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import type {
  TeamsChannelDto,
  TeamsConversationDetailDto,
  TeamsOutboundItemDto,
  TeamsStatusResponse
} from '@shared/api/teams'
import { TeamsConversationList } from '@shared/components/teams/TeamsConversationList'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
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
  attentionCount: 0,
  legacyDirExists: false,
  lastSyncAtMs: Date.now() - 4_000,
  bridgePort: 18790,
  queueDepth: { p0: 0, p1: 0, p2: 0 }
}

const mockConv: TeamsConversationDetailDto = {
  accountId: 't1:8:orgid:me',
  conversationId: '19:group-m5@thread.v2',
  chatType: 'group',
  topic: 'Attachment & Channel Test',
  displayName: 'Attachment & Channel Test',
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
  openAttentionCount: 0,
  unreadMentionCount: 0,
  lastMessageId: 100,
  lastMessageAtMs: 1_768_920_000_000,
  lastMessagePreview: 'Ready',
  lastSyncedAtMs: Date.now() - 4_000,
  accessStatus: 'ok',
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Agroup-m5%40thread.v2',
  composerDraft: null,
  backfillFloorMs: null,
  isWatched: false,
  members: []
}

const mockChannel: TeamsChannelDto = {
  accountId: 't1:8:orgid:me',
  conversationId: '19:chan-m5@thread.tacv2',
  teamId: 'team-1',
  teamName: 'Core Eng',
  topic: 'Production Releases',
  displayName: 'Releases',
  isFavorite: false,
  followed: false,
  syncPolicyUser: null,
  syncPolicyEffective: 'mentions_only',
  accessStatus: 'ok',
  lastMessageAtMs: 1_768_920_000_000,
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/channel/19%3Achan-m5%40thread.tacv2'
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
  getMeetingByEvent: vi.fn(),
  linkMeeting: vi.fn(),
  unlinkMeeting: vi.fn(),
  syncMeetings: vi.fn(),
  getTranscript: vi.fn(),
  syncTranscripts: vi.fn(),
  stageAttachment: vi.fn(),
  stageExistingFile: vi.fn(),
  listChannels: vi.fn(),
  followChannel: vi.fn(),
  getContactDensity: vi.fn(),
  syncContactSuggestions: vi.fn(),
  search: vi.fn()
}

const pickedLibraryFiles = vi.hoisted(() => ({ current: [] as unknown[] }))
vi.mock('@shared/navigation/useNavGates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/navigation/useNavGates')>()),
  desktopMacEnabled: () => true
}))
vi.mock('@shared/components/library/LibraryFilePickerDialog', () => ({
  LibraryFilePickerDialog: ({
    open,
    onConfirm
  }: {
    open: boolean
    onConfirm: (files: unknown[]) => void
  }) =>
    open ? (
      <button data-testid="pick-library-files" onClick={() => onConfirm(pickedLibraryFiles.current)} />
    ) : null
}))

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

describe('M5 Staged Attachment Picker in TeamsComposer', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    resetTeamsWorkspace()
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.getConversation.mockResolvedValue(mockConv)
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConv.conversationId,
      chatType: 'group',
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null,
      hasOlder: false,
      hasNewer: false,
      oldestCursor: null,
      newestCursor: null,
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
  })

  afterEach(() => cleanup())

  test('rejects >15MB file client-side, stages valid file via POST /attachments/stage, and sends { stageId }', async () => {
    const stagedResult = {
      stageId: 'a'.repeat(32),
      filename: 'spec.txt',
      size: 11,
      mime: 'text/plain',
      sha256: 'b'.repeat(64)
    }
    apiMocks.stageAttachment.mockResolvedValue(stagedResult)

    const queuedOutbound: TeamsOutboundItemDto = {
      outboundId: 'out-att-1',
      clientMessageId: '1768920100000111222',
      conversationId: mockConv.conversationId,
      replyRootId: null,
      quotedMessageId: null,
      bodyMarkdown: 'Please review spec',
      mentions: [],
      attachments: [stagedResult],
      origin: 'user',
      status: 'queued',
      sendAtMs: Date.now() + 10_000,
      serverMessageId: null,
      errorCode: null,
      errorMessage: null,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now()
    }
    apiMocks.sendMessage.mockImplementation(async () => {
      apiMocks.listOutbound.mockResolvedValue({
        conversationId: mockConv.conversationId,
        items: [queuedOutbound],
        total: 1,
        has_more: false,
        next_cursor: null
      })
      return queuedOutbound
    })

    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )

    const fileInput = (await screen.findByTestId('teams-composer-file-input')) as HTMLInputElement

    // 1. Oversized (> 15 MB) is rejected client-side without staging call
    const tooBigFile = new File(['x'], 'huge.bin', { type: 'application/octet-stream' })
    Object.defineProperty(tooBigFile, 'size', { value: 16 * 1024 * 1024 })
    fireEvent.change(fileInput, { target: { files: [tooBigFile] } })
    expect(apiMocks.stageAttachment).not.toHaveBeenCalled()

    // 2. Valid small file stages cleanly
    const validFile = new File(['hello world'], 'spec.txt', { type: 'text/plain' })
    Object.defineProperty(validFile, 'arrayBuffer', {
      value: async () => new TextEncoder().encode('hello world').buffer
    })
    fireEvent.change(fileInput, { target: { files: [validFile] } })

    await waitFor(() =>
      expect(apiMocks.stageAttachment).toHaveBeenCalledWith({
        filename: 'spec.txt',
        contentBase64: btoa('hello world')
      })
    )
    const chip = await screen.findByTestId('teams-staged-attachment-chip')
    expect(chip.textContent).toContain('spec.txt')

    // 3. Enter message body and submit -> passes attachments: [{ stageId }]
    const textarea = screen.getByTestId('teams-composer-input')
    fireEvent.change(textarea, { target: { value: 'Please review spec' } })
    fireEvent.click(screen.getByTestId('teams-composer-send-btn'))

    await waitFor(() =>
      expect(apiMocks.sendMessage).toHaveBeenCalledWith(mockConv.conversationId, {
        bodyMarkdown: 'Please review spec',
        replyRootId: undefined,
        quotedMessageId: undefined,
        mentions: undefined,
        attachments: [{ stageId: 'a'.repeat(32) }]
      })
    )
    await waitFor(() =>
      expect(screen.getByTestId('teams-outbound-attachment-chip').textContent).toContain('spec.txt')
    )
  })

  const renderConversation = (): ReturnType<typeof render> =>
    render(
      <Wrapper>
        <TeamsConversationView host="tab" conversationId={mockConv.conversationId} />
      </Wrapper>
    )
  const pickFromLibrary = async (files: unknown[]): Promise<void> => {
    pickedLibraryFiles.current = files
    fireEvent.click(await screen.findByTestId('teams-composer-library-btn'))
    fireEvent.click(await screen.findByTestId('pick-library-files'))
  }
  const stageFromLibrary = (body: { libraryFileId?: number; emailAttachmentId?: number }) =>
    Promise.resolve({
      stageId: String(body.libraryFileId ?? body.emailAttachmentId).repeat(32),
      filename: body.libraryFileId ? 'chart.png' : 'quote.pdf',
      size: 10,
      mime: body.libraryFileId ? 'image/png' : 'application/pdf',
      sha256: 'c'.repeat(64)
    })
  const libraryImage = { id: 3, mime: 'image/png' }
  const mailAttachment = { id: null, attachment_id: 7, mime: 'application/pdf' }

  test('library picks are attached, and survive leaving and reopening the conversation', async () => {
    apiMocks.stageExistingFile.mockImplementation(stageFromLibrary)
    const view = renderConversation()
    await pickFromLibrary([libraryImage, mailAttachment])
    await waitFor(() =>
      expect(screen.getAllByTestId('teams-staged-attachment-chip')).toHaveLength(2)
    )
    expect(apiMocks.stageExistingFile.mock.calls).toEqual([
      [{ libraryFileId: 3 }],
      [{ emailAttachmentId: 7 }]
    ])

    view.unmount()
    renderConversation()
    for (const chip of await screen.findAllByTestId('teams-staged-attachment-chip')) {
      fireEvent.click(within(chip).getByRole('button', { name: /^Remove attachment/ }))
    }
    expect(screen.queryByTestId('teams-staged-attachment-chip')).toBeNull()
  })

  test('a channel accepts images and refuses other files', async () => {
    apiMocks.getConversation.mockResolvedValue({ ...mockConv, chatType: 'channel' })
    apiMocks.stageExistingFile.mockImplementation(stageFromLibrary)
    renderConversation()
    await waitFor(() =>
      expect(screen.getByTestId('teams-composer-file-input').getAttribute('accept')).toContain(
        'image/png'
      )
    )
    await waitFor(() =>
      expect(screen.getByTestId('teams-composer-file-input').getAttribute('accept')).not.toContain(
        '.pdf'
      )
    )
    await pickFromLibrary([libraryImage, mailAttachment])
    const chip = await screen.findByTestId('teams-staged-attachment-chip')
    expect(chip.textContent).toContain('chart.png')
    expect(apiMocks.stageExistingFile).toHaveBeenCalledTimes(1)
    fireEvent.click(within(chip).getByRole('button', { name: /^Remove attachment/ }))
  })

  test('text typed right before leaving the conversation is still saved', async () => {
    apiMocks.saveDraft.mockResolvedValue(undefined)
    const view = renderConversation()
    fireEvent.change(await screen.findByTestId('teams-composer-input'), {
      target: { value: 'half a thought' }
    })
    view.unmount()
    expect(apiMocks.saveDraft).toHaveBeenCalledWith(mockConv.conversationId, 'half a thought')
  })
})

describe('M5 Channel Follow Manager in TeamsConversationList', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    resetTeamsWorkspace()
    vi.clearAllMocks()
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.listConversations.mockResolvedValue({
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listChannels.mockResolvedValue({
      items: [mockChannel],
      syncedRemote: false,
      bridgeStatus: null,
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.followChannel.mockResolvedValue({
      conversationId: mockChannel.conversationId,
      followed: true,
      isFavorite: true,
      syncPolicyUser: 'full',
      syncPolicyEffective: 'full'
    })
  })

  afterEach(() => cleanup())

  test('opens Channels manager, lists channels, toggles follow -> full sync, and triggers remote channel sync', async () => {
    render(
      <Wrapper>
        <TeamsConversationList />
      </Wrapper>
    )

    fireEvent.click(await screen.findByTestId('teams-channels-manage-btn'))
    await waitFor(() => expect(screen.getByTestId('teams-channels-popover')).toBeTruthy())
    const channelRow = await screen.findByTestId('teams-channel-row')
    expect(channelRow.textContent).toContain('Core Eng / Releases')

    // Toggle follow
    fireEvent.click(screen.getByTestId('teams-channel-follow-toggle'))
    await waitFor(() =>
      expect(apiMocks.followChannel).toHaveBeenCalledWith(mockChannel.conversationId, true)
    )

    // Remote sync button
    fireEvent.click(screen.getByTestId('teams-channels-sync-remote-btn'))
    await waitFor(() =>
      expect(apiMocks.listChannels).toHaveBeenCalledWith({ syncRemote: true, limit: 200 })
    )
  })
})
