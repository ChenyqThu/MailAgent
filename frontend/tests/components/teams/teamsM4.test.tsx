// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import type {
  TeamsConversationDetailDto,
  TeamsConversationSummaryDto,
  TeamsMeetingByEventResponse,
  TeamsStatusResponse,
  TeamsTranscriptDetailResponse
} from '@shared/api/teams'
import type { CalendarEventOccurrence } from '@shared/api/types'
import { EventDetailDrawer } from '@shared/components/calendar/EventDetailDrawer'

const navigateMock = vi.fn()
const settingsGet = vi.fn()

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    useNavigate: () => navigateMock,
    useRouter: () => ({ navigate: navigateMock, history: { push: vi.fn() } })
  }
})

vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => ({ data: null, isLoading: false, isError: false, refetch: vi.fn() }),
  useCalendarNames: () => ({ data: [], isLoading: false })
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: settingsGet },
    calendar: {
      eventRsvp: vi.fn(),
      eventDelete: vi.fn(),
      eventSourceEmail: vi.fn().mockResolvedValue(null),
      eventCreate: vi.fn(),
      eventUpdate: vi.fn()
    }
  })
}))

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
  search: vi.fn()
}

vi.mock('@shared/api/teams', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/teams')>()
  return {
    ...actual,
    getTeamsApi: () => apiMocks
  }
})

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
  lastSyncAtMs: Date.now() - 5_000,
  bridgePort: 18790,
  queueDepth: { p0: 0, p1: 0, p2: 0 }
}

const mockConvSummary: TeamsConversationSummaryDto = {
  accountId: 't1:8:orgid:me',
  conversationId: '19:meeting_abc@thread.v2',
  chatType: 'meeting',
  topic: 'Weekly Architecture Sync',
  displayName: 'Weekly Architecture Sync',
  tenantId: 't1',
  teamId: null,
  teamName: null,
  hasExternalMembers: false,
  memberCount: 6,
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
  lastMessageId: 101,
  lastMessageAtMs: 1_768_920_000_000,
  lastMessagePreview: 'Notes uploaded',
  lastSyncedAtMs: Date.now() - 5_000,
  accessStatus: 'ok',
  updatedAtMs: 1_768_920_000_000,
  teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Ameeting_abc%40thread.v2'
}

const mockConvDetail: TeamsConversationDetailDto = {
  ...mockConvSummary,
  composerDraft: null,
  backfillFloorMs: null,
  isWatched: false,
  members: []
}

const mockOccurrence: CalendarEventOccurrence = {
  id: 42,
  ical_uid: '040000008200E00074C5B7101A82E00800000000A1B2C3D4',
  recurrence_id: null,
  sequence: 0,
  summary: 'Weekly Architecture Sync',
  occurrence_start_iso: '2026-12-15T16:00:00Z',
  occurrence_end_iso: '2026-12-15T17:00:00Z',
  is_recurrence_instance: false,
  is_all_day: false,
  calendar_name: 'Work',
  organizer: 'me@example.com',
  attendees: [],
  location: 'Microsoft Teams',
  url: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=x',
  status: 'CONFIRMED',
  response_status: 'ACCEPTED',
  source: 'caldav',
  notion_page_id: null,
  related_email_internal_id: null
}

const mockTranscriptDetail: TeamsTranscriptDetailResponse = {
  id: 7,
  accountId: 't1:8:orgid:me',
  threadId: '19:meeting_abc@thread.v2',
  recordingStartMs: 1_768_920_000_000,
  recordingEndMs: 1_768_921_800_000,
  meetingTitle: 'Weekly Architecture Sync',
  source: 'working_set_files',
  driveId: 'drv-1',
  meetingCallId: 'call-1',
  documentLink: null,
  speakers: ['Alice Chen', 'Bob'],
  entryCount: 2,
  ingestedAtMs: 1_768_922_000_000,
  libraryFileId: 99,
  entries: [
    {
      ordinal: 0,
      startOffsetMs: 12_345,
      endOffsetMs: 18_000,
      speakerName: 'Alice Chen',
      text: 'Let us finalize the M4 rollout plan.'
    },
    {
      ordinal: 1,
      startOffsetMs: 65_000,
      endOffsetMs: 70_000,
      speakerName: 'Bob',
      text: 'Agreed, transcript projection is tested.'
    }
  ]
}

function setTeamsPreloadEnabled(enabled: boolean): void {
  ;(window as unknown as { api?: unknown }).api = {
    teams: {
      status: vi.fn().mockResolvedValue({
        enabled,
        running: enabled,
        connected: enabled,
        hasSession: enabled,
        authState: 'OK',
        syncPaused: false,
        circuitState: 'CLOSED',
        circuitResetAtMs: null,
        account: null,
        capabilities: { messaging: true, calendar: true, substrate: true, graph: true },
        lastRefreshAtMs: null,
        nextProactiveRefreshAtMs: null,
        scheme: 'electron-partition',
        legacyDirExists: false,
        bridgePort: 18790
      }),
      login: vi.fn(),
      logout: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cleanupLegacy: vi.fn(),
      setEnabled: vi.fn(),
      onStatusChanged: () => () => {}
    }
  }
}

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

describe('EventDetailDrawer M4 Teams link, shared drawer & structured transcript viewer', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
    settingsGet.mockResolvedValue({ userEmail: 'me@example.com' })
    apiMocks.status.mockResolvedValue(mockStatus)
    apiMocks.getConversation.mockResolvedValue(mockConvDetail)
    apiMocks.listMessages.mockResolvedValue({
      conversationId: mockConvDetail.conversationId,
      chatType: 'meeting',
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
      conversationId: mockConvDetail.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.listDigests.mockResolvedValue({
      conversationId: mockConvDetail.conversationId,
      items: [],
      total: 0,
      has_more: false,
      next_cursor: null
    })
    apiMocks.generateDigests.mockResolvedValue({
      conversationId: mockConvDetail.conversationId,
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
    apiMocks.getTranscript.mockResolvedValue(mockTranscriptDetail)
  })

  afterEach(() => {
    cleanup()
    delete (window as unknown as { api?: unknown }).api
  })

  test('makes ZERO /api/teams/* network calls when Teams is disabled', async () => {
    setTeamsPreloadEnabled(false)

    render(
      <Wrapper>
        <EventDetailDrawer occurrence={mockOccurrence} onClose={vi.fn()} />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getAllByText('Weekly Architecture Sync').length).toBeGreaterThan(0))
    expect(screen.queryByTestId('calendar-teams-section')).toBeNull()
    expect(apiMocks.getMeetingByEvent).not.toHaveBeenCalled()
  })

  test('renders linked meeting chat, opens shared TeamsConversationView host="drawer", opens transcript viewer with speaker filter + library jump, and supports unlink', async () => {
    setTeamsPreloadEnabled(true)
    const linkedResponse: TeamsMeetingByEventResponse = {
      icalUid: mockOccurrence.ical_uid,
      linked: true,
      link: {
        icalUid: mockOccurrence.ical_uid,
        threadId: '19:meeting_abc@thread.v2',
        rootMessageId: null,
        joinUrl: mockOccurrence.url,
        linkSource: 'teams_goid',
        accessStatus: 'external_forbidden',
        linkedAtMs: 1_768_920_000_000
      },
      links: [],
      conversation: mockConvSummary,
      transcripts: [
        {
          id: 7,
          accountId: 't1:8:orgid:me',
          threadId: '19:meeting_abc@thread.v2',
          recordingStartMs: 1_768_920_000_000,
          recordingEndMs: 1_768_921_800_000,
          meetingTitle: 'Weekly Architecture Sync',
          source: 'working_set_files',
          driveId: 'drv-1',
          meetingCallId: 'call-1',
          documentLink: null,
          speakers: ['Alice Chen', 'Bob'],
          entryCount: 2,
          ingestedAtMs: 1_768_922_000_000,
          libraryFileId: 99
        }
      ]
    }
    apiMocks.getMeetingByEvent.mockResolvedValue(linkedResponse)
    apiMocks.unlinkMeeting.mockResolvedValue({
      icalUid: mockOccurrence.ical_uid,
      threadId: '19:meeting_abc@thread.v2',
      unlinked: true
    })

    const onClose = vi.fn()
    render(
      <Wrapper>
        <EventDetailDrawer occurrence={mockOccurrence} onClose={onClose} />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getByTestId('calendar-teams-section')).toBeTruthy())
    await waitFor(() =>
      expect(screen.getByTestId('calendar-teams-external-forbidden')).toBeTruthy()
    )

    // Open shared TeamsConversationView host="drawer"
    fireEvent.click(screen.getByTestId('calendar-teams-open-chat-btn'))
    const drawer = await screen.findByTestId('calendar-teams-chat-drawer')
    expect(drawer).toBeTruthy()
    const sharedView = await screen.findByTestId('teams-conversation-view')
    expect(sharedView.getAttribute('data-teams-host')).toBe('drawer')

    // Open structured transcript viewer
    fireEvent.click(screen.getByTestId('calendar-teams-view-transcript-btn'))
    await waitFor(() => expect(screen.getByTestId('teams-transcript-viewer')).toBeTruthy())
    await waitFor(() => expect(screen.getAllByTestId('teams-transcript-entry')).toHaveLength(2))

    // Speaker filter narrows to Bob (1 entry)
    const speakerChips = screen.getAllByTestId('teams-transcript-speaker-chip')
    fireEvent.click(within(speakerChips[1]).getByRole('button'))
    await waitFor(() => expect(screen.getAllByTestId('teams-transcript-entry')).toHaveLength(1))

    // Open in Library navigates to /library?file=99
    fireEvent.click(screen.getByTestId('teams-transcript-open-library-btn'))
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith({
        to: '/library',
        search: { file: 99 }
      })
    )

    // Unlink meeting
    fireEvent.click(screen.getByTestId('calendar-teams-unlink-btn'))
    await waitFor(() =>
      expect(apiMocks.unlinkMeeting).toHaveBeenCalledWith({
        icalUid: mockOccurrence.ical_uid,
        threadId: '19:meeting_abc@thread.v2'
      })
    )
  })

  test('renders manual Link Teams Chat picker when unlinked and links selected conversation', async () => {
    setTeamsPreloadEnabled(true)
    apiMocks.getMeetingByEvent.mockResolvedValue({
      icalUid: mockOccurrence.ical_uid,
      linked: false,
      link: null,
      links: [],
      conversation: null,
      transcripts: []
    })
    apiMocks.listConversations.mockResolvedValue({
      items: [mockConvSummary],
      total: 1,
      has_more: false,
      next_cursor: null
    })
    apiMocks.linkMeeting.mockResolvedValue({
      icalUid: mockOccurrence.ical_uid,
      threadId: mockConvSummary.conversationId,
      rootMessageId: null,
      joinUrl: mockOccurrence.url,
      linkSource: 'manual',
      accessStatus: 'ok',
      linkedAtMs: Date.now()
    })

    render(
      <Wrapper>
        <EventDetailDrawer occurrence={mockOccurrence} onClose={vi.fn()} />
      </Wrapper>
    )

    const openPickerBtn = await screen.findByTestId('calendar-teams-link-picker-btn')
    fireEvent.click(openPickerBtn)

    const selectBtn = await screen.findByTestId('calendar-teams-picker-select-btn')
    fireEvent.click(selectBtn)

    await waitFor(() =>
      expect(apiMocks.linkMeeting).toHaveBeenCalledWith({
        icalUid: mockOccurrence.ical_uid,
        threadId: mockConvSummary.conversationId,
        joinUrl: mockOccurrence.url
      })
    )
  })
})
