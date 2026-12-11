// @vitest-environment happy-dom
//
// dock 标题旁的历史菜单和右上角的显示方式菜单：键盘能进能出，「没有对话」「只剩归档的」
// 「没读到」各说各的；以及「在独立窗口打开」只对邮件的对话开放。

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { UseGeneralChatReturn } from '@shared/hooks/useGeneralChat'

const { chat, mailApi, navigate, canOpen } = vi.hoisted(() => ({
  chat: {
    messages: [],
    error: null,
    activeSessionId: 5 as number | null,
    messagesSessionId: 5,
    navEpoch: 0,
    sessions: [],
    clearError: vi.fn(),
    newSession: vi.fn(),
    selectSession: vi.fn(async () => {}),
    adoptSession: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
    reloadActiveSession: vi.fn(async () => true)
  },
  mailApi: {
    chat: {
      listAllSessions: vi.fn(async (): Promise<unknown[]> => []),
      getSession: vi.fn(async (): Promise<unknown> => null),
      openPopout: vi.fn()
    }
  },
  navigate: vi.fn(),
  canOpen: { value: true }
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('@shared/hooks/useGeneralChat', () => ({
  useGeneralChat: () => chat as unknown as UseGeneralChatReturn
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/state/detached-mode', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canOpenDetachedWindow: () => canOpen.value
}))
vi.mock('@shared/components/agents/AgentConversation', () => ({
  AgentConversation: () => <div data-testid="conversation" />
}))

const { AssistantChatModal } = await import('@shared/assistant/modal/AssistantChatModal')
const { useAIChatPanel } = await import('@shared/state/ai-chat-panel')
const { CHAT_SESSION_HIDE_SCOPE } = await import('@shared/state/active-chat')
const { setDeferredHidden } = await import('@shared/lib/deferredCommit')
const { useActiveEmail } = await import('@shared/state/active-email')

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

function session(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 5,
    email_id: null,
    anchor_type: 'general',
    backend_kind: 'ai-sdk',
    title: '周报怎么写',
    archived: false,
    updated_at: Date.now(),
    last_read_at: Date.now(),
    ...over
  }
}

let queryClient: QueryClient
function mount(): void {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AssistantChatModal />
    </QueryClientProvider>
  )
}

const historyButton = (): HTMLElement =>
  screen.getByRole('button', { name: i18n.t('chat.modal.history') })
const modeButton = (): HTMLElement =>
  screen.getByRole('button', { name: i18n.t('chat.modal.switchMode') })

beforeEach(() => {
  vi.clearAllMocks()
  canOpen.value = true
  chat.activeSessionId = 5
  mailApi.chat.listAllSessions.mockResolvedValue([session({}), session({ id: 6, title: '报销' })])
  useActiveEmail.setState({ activeInternalId: null })
  useAIChatPanel.setState({
    visible: true,
    mode: 'floating',
    matterTarget: null,
    pendingArchivedSessions: false
  })
})

afterEach(cleanup)

describe('历史菜单', () => {
  test('打开后焦点进菜单，↑↓ 走行，回车选中；Esc 关掉并把焦点还给标题按钮', async () => {
    mount()
    await waitFor(() => expect(historyButton().textContent).toContain('周报怎么写'))
    fireEvent.click(historyButton())
    const rows = await screen.findAllByRole('menuitemradio')
    expect(rows.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    await waitFor(() => expect(document.activeElement).toBe(rows[0]))
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[1])

    fireEvent.keyDown(rows[1]!, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(historyButton()))
    expect(historyButton().getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(historyButton())
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /报销/ }))
    expect(chat.selectSession).toHaveBeenCalledWith(6)
  })

  test('一场对话都没有 → 「还没有对话」，没有去看归档的入口', async () => {
    mailApi.chat.listAllSessions.mockResolvedValue([])
    mount()
    await waitFor(() => expect(mailApi.chat.listAllSessions).toHaveBeenCalled())
    fireEvent.click(historyButton())
    expect(await screen.findByText(i18n.t('agentView.emptyHistory'))).toBeTruthy()
    expect(screen.queryByRole('menuitem')).toBeNull()
  })

  test('只剩归档的 → 说清楚，并能去对话页看已归档的', async () => {
    mailApi.chat.listAllSessions.mockResolvedValue([session({ archived: true })])
    mount()
    fireEvent.click(historyButton())
    expect(await screen.findByText(i18n.t('agentView.emptyActiveHistory'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('agentView.emptyHistory'))).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: i18n.t('agentView.viewArchived') }))
    expect(navigate).toHaveBeenCalledWith({ to: '/sessions' })
    expect(useAIChatPanel.getState().pendingArchivedSessions).toBe(true)
    expect(useAIChatPanel.getState().visible).toBe(false)
  })

  test('打开着的这场在对话页被删：撤销窗口里不动，真删掉后回到新对话', async () => {
    mount()
    await waitFor(() => expect(historyButton().textContent).toContain('周报怎么写'))
    act(() => setDeferredHidden(CHAT_SESSION_HIDE_SCOPE, [5], true))
    fireEvent.click(historyButton())
    expect(await screen.findAllByRole('menuitemradio')).toHaveLength(1)
    expect(chat.newSession).not.toHaveBeenCalled()

    // 撤销：还在原来那场。
    act(() => setDeferredHidden(CHAT_SESSION_HIDE_SCOPE, [5], false))
    expect(chat.newSession).not.toHaveBeenCalled()

    act(() => setDeferredHidden(CHAT_SESSION_HIDE_SCOPE, [5], true))
    mailApi.chat.listAllSessions.mockResolvedValue([session({ id: 6, title: '报销' })])
    await act(() => queryClient.invalidateQueries())
    act(() => setDeferredHidden(CHAT_SESSION_HIDE_SCOPE, [5], false))
    expect(chat.newSession).toHaveBeenCalledTimes(1)
  })

  test('没读到 → 不说成没有对话，可以重新加载', async () => {
    mailApi.chat.listAllSessions.mockRejectedValue(new Error('down'))
    mount()
    fireEvent.click(historyButton())
    const reload = await screen.findByRole('menuitem', { name: i18n.t('common.reload') })
    const calls = mailApi.chat.listAllSessions.mock.calls.length
    fireEvent.click(reload)
    await waitFor(() =>
      expect(mailApi.chat.listAllSessions.mock.calls.length).toBeGreaterThan(calls)
    )
  })
})

describe('显示方式菜单', () => {
  test('两种停靠方式是单选，选中后切换；Esc 后焦点回到按钮', async () => {
    mount()
    fireEvent.click(modeButton())
    const [floating, sidebar] = await screen.findAllByRole('menuitemradio')
    expect(floating!.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(sidebar!)
    expect(useAIChatPanel.getState().mode).toBe('sidebar')

    fireEvent.click(modeButton())
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitemradio'))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(modeButton()))
  })

  const popoutLabel = (): string => i18n.t('chat.modal.modePopout')

  test('邮件的对话 → 在独立窗口接着聊，dock 收起；快捷键同效', async () => {
    mailApi.chat.listAllSessions.mockResolvedValue([
      session({ anchor_type: 'email', email_id: 88 })
    ])
    mount()
    await waitFor(() => expect(historyButton().textContent).toContain('周报怎么写'))
    fireEvent.click(modeButton())
    fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(popoutLabel()) }))
    expect(mailApi.chat.openPopout).toHaveBeenCalledWith(88, 5)
    expect(useAIChatPanel.getState().visible).toBe(false)

    useAIChatPanel.setState({ visible: true })
    await waitFor(() => expect(modeButton()).toBeTruthy())
    // macOS 上 ⇧⌥W 的 key 是「„」。
    fireEvent.keyDown(document.body, { key: '„', code: 'KeyW', altKey: true, shiftKey: true })
    expect(mailApi.chat.openPopout).toHaveBeenCalledTimes(2)
  })

  test('没有邮件、事项的对话、开不了第二个窗口时都不给这一项', async () => {
    mount()
    await waitFor(() => expect(historyButton().textContent).toContain('周报怎么写'))
    fireEvent.click(modeButton())
    await screen.findAllByRole('menuitemradio')
    expect(screen.queryByText(popoutLabel())).toBeNull()
    cleanup()

    useActiveEmail.setState({ activeInternalId: 88 })
    mailApi.chat.listAllSessions.mockResolvedValue([session({ anchor_type: 'matter' })])
    mount()
    await waitFor(() => expect(historyButton().textContent).toContain('周报怎么写'))
    fireEvent.click(modeButton())
    await screen.findAllByRole('menuitemradio')
    expect(screen.queryByText(popoutLabel())).toBeNull()
    cleanup()

    canOpen.value = false
    mailApi.chat.listAllSessions.mockResolvedValue([
      session({ anchor_type: 'email', email_id: 88 })
    ])
    mount()
    await waitFor(() => expect(historyButton().textContent).toContain('周报怎么写'))
    fireEvent.click(modeButton())
    await screen.findAllByRole('menuitemradio')
    expect(screen.queryByText(popoutLabel())).toBeNull()
  })
})
