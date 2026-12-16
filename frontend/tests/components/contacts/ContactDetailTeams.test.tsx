// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import type { ContactDetailDto } from '@shared/api/types/contact'

const { navigateMock, teamsEnabledFlag, apiGet, apiListMails, apiListMatters, teamsApi } =
  vi.hoisted(() => ({
    navigateMock: vi.fn(),
    teamsEnabledFlag: { value: true },
    apiGet: vi.fn(),
    apiListMails: vi.fn(),
    apiListMatters: vi.fn(),
    teamsApi: {
      getContactActivity: vi.fn(),
      ensureOneOnOne: vi.fn()
    }
  }))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigateMock }))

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

vi.mock('@shared/api/contacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/api/contacts')>()
  const named: Record<string, unknown> = {
    get: apiGet,
    listMails: apiListMails,
    listMatters: apiListMatters
  }
  return {
    ...actual,
    createContactsApi: () =>
      new Proxy(named, {
        get: (target, prop: string) => {
          if (!(prop in target)) target[prop] = vi.fn(async () => ({ items: [], total: 0 }))
          return target[prop]
        }
      })
  }
})

vi.mock('@shared/state/toast', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn()
}))

vi.mock('@shared/state/active-email', () => ({
  useActiveEmail: (selector: (s: { setActive: () => void }) => unknown) =>
    selector({ setActive: vi.fn() })
}))

import { ContactDetail } from '@shared/components/contacts/ContactDetail'
import { resetTeamsWorkspace, useTeamsWorkspace } from '@shared/state/teams'

const sampleDetail: ContactDetailDto = {
  id: 7,
  display_name: 'Alice Chen',
  formal_name: null,
  organization: 'Contoso',
  department: 'Platform',
  role_title: 'Staff Engineer',
  function: null,
  seniority: null,
  gender: null,
  kind: 'person',
  kind_locked_at: null,
  is_self: false,
  hidden_at: null,
  merged_into: null,
  notes: null,
  phone: null,
  contact_info: {},
  name_variants: [],
  identity_locks: {},
  mail_count: 5,
  sent_to_count: 2,
  first_seen_at: null,
  last_seen_at: null,
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_000,
  emails: [
    {
      address: 'alice@example.com',
      is_primary: true,
      former_at: null,
      mail_count: 5,
      first_seen_at: null,
      last_seen_at: null
    }
  ],
  manager: null,
  manager_src: null,
  reports: [],
  peers: [],
  profile: {
    profile_updated_at: null,
    profile_mail_count: 0,
    profile_model: null,
    profile_status: null,
    profile_attempted_at: null,
    profile_error: null,
    attempted_mail_count: null,
    status: 'unconfigured',
    profile_min: 50,
    eligible: false,
    needed_mail_count: 45,
    suggestions: [],
    document: null,
    profile_json: null
  }
}

function renderContactDetail(): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>
        <ContactDetail
          contactId={7}
          showBack={false}
          actions={{
            onSetKind: vi.fn(),
            onToggleSelf: vi.fn(),
            onToggleHidden: vi.fn()
          }}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  resetTeamsWorkspace()
  teamsEnabledFlag.value = true
  vi.clearAllMocks()

  apiGet.mockResolvedValue(sampleDetail)
  apiListMails.mockResolvedValue({ items: [], total: 0, next_cursor: null })
  apiListMatters.mockResolvedValue({ items: [], total: 0 })
})

afterEach(() => {
  cleanup()
})

describe('ContactDetail Teams linkage', () => {
  test('hides Teams activity section and DM button when Teams is disabled', async () => {
    teamsEnabledFlag.value = false
    renderContactDetail()
    await screen.findByText('身份信息')
    expect(screen.queryByTestId('contact-teams-section')).toBeNull()
    expect(screen.queryByTestId('contact-teams-dm-btn')).toBeNull()
    expect(teamsApi.getContactActivity).not.toHaveBeenCalled()
  })

  test('renders Teams activity list and jumps to /teams on row click or existing 1:1 DM button', async () => {
    teamsApi.getContactActivity.mockResolvedValue({
      contactId: 7,
      emails: ['alice@example.com'],
      primaryMri: '8:orgid:alice',
      totalMessageCount: 4,
      lastMessageAtMs: 1_768_920_000_000,
      oneOnOneConversationId: '19:me_alice@unq.gbl.spaces',
      conversations: [
        {
          conversationId: '19:group-eng@thread.v2',
          displayName: 'Core Engineering',
          chatType: 'group',
          messageCount: 4,
          lastMessageAtMs: 1_768_920_000_000,
          lastMessagePreview: 'PR merged',
          memberCount: 5
        }
      ]
    })

    renderContactDetail()
    await screen.findByTestId('contact-teams-section')
    expect(screen.getByText('Teams 往来')).toBeTruthy()
    expect(screen.getByText('Core Engineering')).toBeTruthy()

    // Click conversation row -> selectConversation + navigate /teams
    fireEvent.click(screen.getByTestId('contact-teams-conv-row'))
    expect(useTeamsWorkspace.getState().selectedConversationId).toBe('19:group-eng@thread.v2')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/teams' })

    // Click header Teams 私聊 button with existing 1:1
    fireEvent.click(await screen.findByTestId('contact-teams-dm-btn'))
    await waitFor(() => {
      expect(useTeamsWorkspace.getState().selectedConversationId).toBe('19:me_alice@unq.gbl.spaces')
    })
    expect(teamsApi.ensureOneOnOne).not.toHaveBeenCalled()
  })

  test('calls ensureOneOnOne when no existing 1:1 conversation exists', async () => {
    teamsApi.getContactActivity.mockResolvedValue({
      contactId: 7,
      emails: ['alice@example.com'],
      primaryMri: '8:orgid:alice',
      totalMessageCount: 0,
      lastMessageAtMs: null,
      oneOnOneConversationId: null,
      conversations: []
    })
    teamsApi.ensureOneOnOne.mockResolvedValue({
      conversationId: '19:created_dm@unq.gbl.spaces',
      created: true,
      conversation: null
    })

    renderContactDetail()
    const dmBtn = await screen.findByTestId('contact-teams-dm-btn')
    fireEvent.click(dmBtn)

    await waitFor(() => {
      expect(teamsApi.ensureOneOnOne).toHaveBeenCalledWith({
        contactId: 7,
        mri: '8:orgid:alice',
        email: 'alice@example.com',
        displayName: 'Alice Chen'
      })
      expect(useTeamsWorkspace.getState().selectedConversationId).toBe('19:created_dm@unq.gbl.spaces')
      expect(navigateMock).toHaveBeenCalledWith({ to: '/teams' })
    })
  })
})
