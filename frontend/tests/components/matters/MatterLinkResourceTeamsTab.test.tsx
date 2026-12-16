// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import type { Matter } from '@shared/api/types/matter'

const { teamsEnabledFlag, mattersApi, mailApi, teamsApi } = vi.hoisted(() => ({
  teamsEnabledFlag: { value: true },
  mattersApi: {
    listResourceCandidates: vi.fn(),
    listResourceAttachments: vi.fn(),
    listStakeholders: vi.fn(),
    linkResource: vi.fn(),
    get: vi.fn()
  },
  mailApi: { email: { list: vi.fn(), search: vi.fn() } },
  teamsApi: {
    listConversations: vi.fn(),
    getContactActivity: vi.fn(),
    search: vi.fn()
  }
}))

vi.mock('@shared/components/matters/hooks', () => ({ useMattersApi: () => mattersApi }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/hooks/useConnectorQuickRows', () => ({
  useConnectorQuickRows: () => ({ rows: [], available: false, anyActive: false })
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  fetchConnectorToolsEnabled: vi.fn(async () => false),
  resolveApiBaseUrl: () => 'http://127.0.0.1:8765/api'
}))
vi.mock('@shared/components/matters/useMatterUndoToast', () => ({
  useMatterUndoToast: () => vi.fn()
}))
vi.mock('@shared/components/teams/hooks', () => ({
  useTeamsEnabled: () => teamsEnabledFlag.value
}))
vi.mock('@shared/api/teams', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/teams')>()
  return {
    ...actual,
    getTeamsApi: () => teamsApi
  }
})

const { MatterLinkResourceModal } =
  await import('@shared/components/matters/MatterLinkResourceModal')

const matter = {
  public_id: 'MAT-0010',
  version: 5,
  title: 'Omada Firmware Rollout'
} as unknown as Matter

function renderModal(initialTab: 'mail' | 'teams' = 'mail'): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>
        <MatterLinkResourceModal
          matter={matter}
          resources={[]}
          open
          initialTab={initialTab}
          onOpenChange={vi.fn()}
          onChanged={vi.fn()}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  teamsEnabledFlag.value = true
  vi.clearAllMocks()

  mattersApi.listResourceCandidates.mockResolvedValue({ items: [], local_candidate_count: 0 })
  mattersApi.listStakeholders.mockResolvedValue([
    {
      id: 1,
      matter_id: 10,
      person_key: 'alice@example.com',
      display_name: 'Alice Chen',
      email_normalized: 'alice@example.com',
      contact_id: 1
    }
  ])
  mattersApi.linkResource.mockResolvedValue({ matter: { public_id: 'MAT-0010', version: 6 } })
  mailApi.email.list.mockResolvedValue([])
  teamsApi.listConversations.mockResolvedValue({
    items: [
      {
        conversationId: '19:fw-group@thread.v2',
        chatType: 'group',
        displayName: 'Omada Firmware Taskforce',
        topic: 'Firmware',
        lastMessageAtMs: 1_768_920_000_000,
        lastMessagePreview: 'Release checklist ready',
        teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Afw-group%40thread.v2/0'
      },
      {
        conversationId: '19:lunch@thread.v2',
        chatType: 'group',
        displayName: 'Lunch Club',
        topic: null,
        lastMessageAtMs: 1_768_910_000_000,
        lastMessagePreview: 'Sushi today?',
        teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Alunch%40thread.v2/0'
      }
    ],
    total: 2,
    has_more: false,
    next_cursor: null
  })
  teamsApi.getContactActivity.mockResolvedValue({
    contactId: 1,
    emails: ['alice@example.com'],
    primaryMri: '8:orgid:alice',
    totalMessageCount: 3,
    lastMessageAtMs: 1_768_920_000_000,
    oneOnOneConversationId: null,
    conversations: []
  })
  teamsApi.search.mockResolvedValue({
    query: 'rollout',
    items: [
      {
        conversationId: '19:fw-group@thread.v2',
        conversationDisplayName: 'Omada Firmware Taskforce',
        chatType: 'group',
        messageId: 777,
        threadRootId: null,
        senderMri: '8:orgid:alice',
        senderName: 'Alice Chen',
        sentAtMs: 1_768_920_000_000,
        subject: null,
        contentText: 'Rollout target is Friday',
        snippet: 'Rollout target is Friday',
        source: 'local',
        teamsWebUrl: 'https://teams.microsoft.com/l/chat/19%3Afw-group%40thread.v2/0?messageId=777'
      }
    ],
    total: 1,
    totalIndexed: 1,
    has_more: false,
    next_cursor: null,
    warnings: [],
    remoteIncluded: false,
    remoteStatus: null
  })
})

afterEach(() => {
  cleanup()
})

describe('MatterLinkResourceModal Teams 5th tab', () => {
  test('hides Teams tab and makes zero Teams requests when disabled', () => {
    teamsEnabledFlag.value = false
    renderModal('mail')
    expect(screen.queryByRole('button', { name: 'Teams' })).toBeNull()
    expect(teamsApi.listConversations).not.toHaveBeenCalled()
    expect(teamsApi.search).not.toHaveBeenCalled()
  })

  test('suggests matching conversations and searches local FTS to link conv and msg anchors', async () => {
    renderModal('teams')
    await screen.findByTestId('matter-link-teams-tab')
    await screen.findByText('Omada Firmware Taskforce')
    expect(screen.getByText('建议的 Teams 会话')).toBeTruthy()

    // Check suggested conversation conv:...
    fireEvent.click(screen.getByText('Omada Firmware Taskforce'))

    // Search local FTS for message hit
    const searchInput = screen.getByTestId('matter-link-teams-search')
    fireEvent.change(searchInput, { target: { value: 'rollout' } })

    await screen.findByText('Rollout target is Friday')
    fireEvent.click(screen.getByText('Rollout target is Friday'))

    // Submit both conv: (thread) and msg: (doc)
    fireEvent.click(screen.getByRole('button', { name: '关联' }))

    await waitFor(() => {
      expect(mattersApi.linkResource).toHaveBeenCalledTimes(2)
    })
    expect(mattersApi.linkResource).toHaveBeenNthCalledWith(
      1,
      'MAT-0010',
      expect.objectContaining({
        provider: 'msteams',
        kind: 'thread',
        external_key: 'conv:19:fw-group@thread.v2',
        confirmed: true
      }),
      expect.anything()
    )
    expect(mattersApi.linkResource).toHaveBeenNthCalledWith(
      2,
      'MAT-0010',
      expect.objectContaining({
        provider: 'msteams',
        kind: 'doc',
        external_key: 'msg:19:fw-group@thread.v2/777',
        confirmed: true
      }),
      expect.anything()
    )
  })
})
