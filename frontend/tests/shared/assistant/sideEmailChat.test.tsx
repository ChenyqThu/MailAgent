// @vitest-environment happy-dom
//
// AI 对话默认带哪封邮件：今日页侧边开着信时是侧边里那封，没开时是邮件页选中的那封。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

const { chat, mailApi } = vi.hoisted(() => ({
  chat: {
    messages: [],
    error: null,
    activeSessionId: null,
    messagesSessionId: null,
    navEpoch: 0,
    sessions: [],
    clearError: vi.fn(),
    newSession: vi.fn(),
    selectSession: vi.fn(async () => {}),
    adoptSession: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
    reloadActiveSession: vi.fn(async () => true)
  },
  mailApi: { chat: { listAllSessions: vi.fn(async () => []), getSession: vi.fn(async () => null) } }
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/hooks/useGeneralChat', () => ({ useGeneralChat: () => chat }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/components/agents/AgentConversation', () => ({
  AgentConversation: ({ initialMentionEmailId }: { initialMentionEmailId?: number }) => (
    <div data-testid="conversation">{initialMentionEmailId ?? 'none'}</div>
  )
}))

import { AssistantChatModal } from '@shared/assistant/modal/AssistantChatModal'
import { useActiveEmail } from '@shared/state/active-email'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useShowSideEmail } from '@shared/state/side-email'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

function Side({ id }: { id: number | null }): null {
  useShowSideEmail(id)
  return null
}

const ui = (side?: number | null): React.ReactElement => (
  <QueryClientProvider client={client}>
    {side !== undefined && <Side id={side} />}
    <AssistantChatModal />
  </QueryClientProvider>
)
const carried = (): string | null => screen.getByTestId('conversation').textContent

beforeEach(() => {
  useAIChatPanel.setState({ visible: true, matterTarget: null, teamsTarget: null })
  useActiveEmail.setState({ activeInternalId: 11 })
})
afterEach(cleanup)

test('侧边没开：带邮件页选中的那封；没有选中就不带', async () => {
  const view = render(ui())
  await waitFor(() => expect(carried()).toBe('11'))
  useActiveEmail.setState({ activeInternalId: null })
  view.rerender(ui())
  await waitFor(() => expect(carried()).toBe('none'))
})

test('侧边开着：带侧边里那封，换信跟着换；侧边清空或卸载后回到邮件页那封', async () => {
  const view = render(ui(22))
  await waitFor(() => expect(carried()).toBe('22'))
  view.rerender(ui(33))
  await waitFor(() => expect(carried()).toBe('33'))
  view.rerender(ui(null))
  await waitFor(() => expect(carried()).toBe('11'))
  view.rerender(ui(33))
  await waitFor(() => expect(carried()).toBe('33'))
  view.rerender(ui())
  await waitFor(() => expect(carried()).toBe('11'))
  expect(useActiveEmail.getState().activeInternalId).toBe(11)
})
