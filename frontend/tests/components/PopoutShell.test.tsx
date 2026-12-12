// @vitest-environment happy-dom
//
// 独立对话窗口：接着带来的那场聊（或带着这封邮件新开一场），没有应用路由也不崩，
// 对话里要跳到别的页面的按钮给一句说明。

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { AgentConversationProps } from '@shared/components/agents/AgentConversation'

const { chat, mailApi, seen } = vi.hoisted(() => ({
  chat: {
    activeSessionId: null as number | null,
    sessions: [],
    newSession: vi.fn(),
    selectSession: vi.fn(async () => {})
  },
  mailApi: {
    chat: {
      listAllSessions: vi.fn(async (): Promise<unknown[]> => []),
      getSession: vi.fn(async (): Promise<unknown> => null)
    }
  },
  seen: { props: null as unknown }
}))

vi.mock('@shared/hooks/useGeneralChat', () => ({ useGeneralChat: () => chat }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/components/agents/AgentConversation', () => ({
  AgentConversation: (props: AgentConversationProps) => {
    const navigate = useNavigate()
    seen.props = props
    return <button onClick={() => void navigate({ to: '/agents' })}>去团队</button>
  }
}))

const { PopoutShell } = await import('@shared/components/chat/PopoutShell')
const { usePopoutMode } = await import('@shared/state/popout-mode')
const { useToastStore } = await import('@shared/state/toast')

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})
beforeEach(() => {
  vi.clearAllMocks()
  useToastStore.setState({ items: [] })
})
afterEach(() => {
  cleanup()
  chat.activeSessionId = null
  usePopoutMode.setState({ isPopout: false, emailId: null, sessionId: null })
})

function mount(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PopoutShell />
    </QueryClientProvider>
  )
}

describe('PopoutShell', () => {
  test('带 session → 打开那场对话；邮件作为上下文传给正文', async () => {
    usePopoutMode.setState({ isPopout: true, emailId: 88, sessionId: 7 })
    mount()
    await waitFor(() => expect(chat.selectSession).toHaveBeenCalledWith(7))
    expect((seen.props as AgentConversationProps).initialMentionEmailId).toBe(88)
  })

  test('历史列表没读到 → 按 id 直取这一场，正文照常打开', async () => {
    usePopoutMode.setState({ isPopout: true, emailId: 88, sessionId: 7 })
    chat.activeSessionId = 7
    mailApi.chat.listAllSessions.mockRejectedValueOnce(new Error('down'))
    mailApi.chat.getSession.mockResolvedValueOnce({ id: 7, title: '合同', backend_kind: 'ai-sdk' })
    mount()
    await waitFor(() =>
      expect((seen.props as AgentConversationProps).activeItem?.title).toBe('合同')
    )
    expect(mailApi.chat.getSession).toHaveBeenCalledWith(7)
    expect(
      screen.getByRole('button', { name: i18n.t('chat.modal.history') }).textContent
    ).toContain('合同')
  })

  test('不带 session → 停在空的新对话', async () => {
    usePopoutMode.setState({ isPopout: true, emailId: 88, sessionId: null })
    mount()
    await waitFor(() => expect(mailApi.chat.listAllSessions).toHaveBeenCalled())
    expect(chat.selectSession).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('chat.modal.newSession') }))
    expect(chat.newSession).toHaveBeenCalled()
  })

  test('⌥⌘N 新建对话，焦点在输入框里也算', async () => {
    usePopoutMode.setState({ isPopout: true, emailId: 88, sessionId: null })
    mount()
    const input = document.createElement('textarea')
    document.body.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: 'n', code: 'KeyN', metaKey: true, altKey: true })
    expect(chat.newSession).toHaveBeenCalledTimes(1)
    input.remove()
  })

  test('正文里跳到别的页面 → 说明要到主窗口，而不是抛错', async () => {
    usePopoutMode.setState({ isPopout: true, emailId: 88, sessionId: null })
    mount()
    fireEvent.click(screen.getByText('去团队'))
    await waitFor(() =>
      expect(useToastStore.getState().items[0]?.title).toBe(i18n.t('chat.popout.mainWindowOnly'))
    )
  })
})
