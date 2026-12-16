// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { teamsState, httpMocks, navigateSpy, teamsApiMock } = vi.hoisted(() => ({
  teamsState: { enabled: true },
  httpMocks: {
    request: vi.fn()
  },
  navigateSpy: vi.fn(),
  teamsApiMock: {
    getTranscript: vi.fn()
  }
}))

vi.mock('@shared/components/teams/hooks', () => ({
  useTeamsEnabled: () => teamsState.enabled
}))

vi.mock('@shared/api/http_client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  request: (...args: unknown[]) => httpMocks.request(...args)
}))

vi.mock('@shared/api/teams', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTeamsApi: () => teamsApiMock
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => navigateSpy,
  useRouter: () => ({ navigate: navigateSpy })
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({
    list: vi.fn(() => Promise.resolve({ items: [] })),
    lookupResourceLinks: vi.fn(() => Promise.resolve({ results: {} }))
  }),
  useMattersEnabled: () => false,
  useMatterChatApi: () => ({ applyUndo: vi.fn() })
}))

import i18n from '@shared/i18n'
import type { LibraryFileDetail } from '@shared/api/types/library'
import { TeamsProvenanceBar } from '@shared/components/library/TeamsProvenanceBar'
import { resetTeamsWorkspace, useTeamsWorkspace } from '@shared/state/teams'

await i18n.changeLanguage('zh-CN')

function makeFile(over: Partial<LibraryFileDetail> = {}): LibraryFileDetail {
  return {
    id: 10,
    mount_id: 0,
    rel_path: 'teams-files/2026-02/budget.pdf',
    path: 'my-docs/teams-files/2026-02/budget.pdf',
    parent_path: 'my-docs/teams-files/2026-02',
    filename: 'budget.pdf',
    kind: 'pdf',
    mime: 'application/pdf',
    size_bytes: 2048,
    mtime: 1_770_000_000,
    content_hash: 'abc123',
    source: 'chat',
    source_ref: 'msteams:attachment:42',
    created_by: 'teams_sync',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_770_000_000,
    updated_at: 1_770_000_000,
    content: null,
    ...over
  }
}

function renderBar(file: LibraryFileDetail): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <TeamsProvenanceBar file={file} />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  resetTeamsWorkspace()
  teamsState.enabled = true
})

afterEach(() => {
  cleanup()
  resetTeamsWorkspace()
})

describe('Library TeamsProvenanceBar', () => {
  test('renders nothing and makes 0 requests when !useTeamsEnabled()', async () => {
    teamsState.enabled = false
    renderBar(makeFile({ source_ref: 'msteams:transcript:77' }))
    await new Promise((r) => setTimeout(r, 20))
    expect(httpMocks.request).not.toHaveBeenCalled()
    expect(screen.queryByTestId('library-teams-provenance')).toBeNull()
  })

  test('renders nothing and makes 0 requests for non-Teams source_ref', async () => {
    renderBar(makeFile({ source_ref: '123:msg-1' }))
    await new Promise((r) => setTimeout(r, 20))
    expect(httpMocks.request).not.toHaveBeenCalled()
    expect(screen.queryByTestId('library-teams-provenance')).toBeNull()
  })

  test('renders attachment provenance, selects conversation with focusMessageId, and navigates to /teams', async () => {
    httpMocks.request.mockResolvedValue({
      provenance: {
        kind: 'attachment',
        sourceRef: 'msteams:attachment:42',
        conversationId: '19:group_abc@thread.v2',
        conversationTitle: 'Q4 Launch Team',
        chatType: 'group',
        messageId: 9001,
        transcriptId: null,
        attachmentId: 42
      }
    })

    const selectSpy = vi.spyOn(useTeamsWorkspace.getState(), 'selectConversation')
    renderBar(makeFile({ source_ref: 'msteams:attachment:42' }))

    const bar = await screen.findByTestId('library-teams-provenance')
    expect(bar.textContent).toContain('Q4 Launch Team')
    expect(httpMocks.request).toHaveBeenCalledWith(
      expect.any(String),
      'GET',
      '/teams/library-ref',
      { query: { sourceRef: 'msteams:attachment:42' } }
    )
    expect(screen.queryByTestId('library-teams-view-transcript')).toBeNull()

    fireEvent.click(screen.getByTestId('library-teams-open-conversation'))
    expect(selectSpy).toHaveBeenCalledWith('19:group_abc@thread.v2', {
      title: 'Q4 Launch Team',
      focusMessageId: 9001
    })
    expect(navigateSpy).toHaveBeenCalledWith({ to: '/teams' })
  })

  test('renders transcript provenance with structured transcript viewer and cleans raw 19: title fallback', async () => {
    httpMocks.request.mockResolvedValue({
      provenance: {
        kind: 'transcript',
        sourceRef: 'msteams:transcript:77',
        conversationId: '19:meeting_xyz@thread.v2',
        conversationTitle: '19:meeting_xyz@thread.v2',
        chatType: 'meeting',
        messageId: null,
        transcriptId: 77,
        attachmentId: null
      }
    })
    teamsApiMock.getTranscript.mockResolvedValue({
      id: 77,
      accountId: 'tid-1:8:orgid:1111',
      threadId: '19:meeting_xyz@thread.v2',
      recordingStartMs: 1_770_000_000_000,
      recordingEndMs: 1_770_001_800_000,
      meetingTitle: 'Design Review',
      source: 'working_set_files',
      driveId: null,
      meetingCallId: null,
      documentLink: null,
      speakers: ['Alice'],
      entryCount: 1,
      libraryFileId: 10,
      ingestedAtMs: 1_770_000_000_000,
      entries: [
        {
          ordinal: 0,
          startOffsetMs: 5000,
          endOffsetMs: 9000,
          speakerName: 'Alice',
          text: 'Transcript line one.'
        }
      ]
    })

    renderBar(makeFile({ source_ref: 'msteams:transcript:77' }))

    const bar = await screen.findByTestId('library-teams-provenance')
    expect(bar.textContent).not.toContain('19:meeting_xyz@thread.v2')
    expect(bar.textContent).toContain('Teams 会话')

    const viewBtn = screen.getByTestId('library-teams-view-transcript')
    expect(viewBtn.textContent).toContain('查看结构化逐字稿')
    fireEvent.click(viewBtn)

    await waitFor(() => {
      expect(screen.getByTestId('teams-transcript-viewer')).toBeTruthy()
    })
    expect(await screen.findByText('Transcript line one.')).toBeTruthy()
  })
})
