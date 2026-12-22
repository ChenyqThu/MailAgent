// @vitest-environment happy-dom
//
// AI 对话里写了没发的字：打第一个字标签就锁上，清空就解锁；关掉再 ⌘⇧T 找回来，字一个不少。

import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ComposerDraftBridgeProps } from '@shared/assistant/components/ComposerDraftBridge'

vi.mock('@shared/hooks/useMailApi', () => {
  const mailApi = {
    chat: {
      listAllSessions: async () => [],
      getSession: async () => ({ id: 7, title: '周报整理' })
    }
  }
  return { useMailApi: () => mailApi }
})
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/hooks/useGeneralChat', () => {
  const chat = {
    activeSessionId: null,
    sessions: [],
    selectSession: async () => {},
    adoptSession: () => {}
  }
  return { useGeneralChat: () => chat }
})
vi.mock('@shared/components/agents/AgentThreadList', () => ({ AgentThreadList: () => null }))
vi.mock('@shared/components/agents/AgentChatHeaderBar', () => ({ AgentChatHeaderBar: () => null }))
vi.mock('@shared/components/agents/AgentConversation', () => ({
  AgentConversation: ({ composerDraft }: { composerDraft: ComposerDraftBridgeProps }) => {
    const [text, setText] = useState(composerDraft.restore)
    return (
      <textarea
        aria-label="输入框"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          composerDraft.onChange(e.target.value)
        }}
      />
    )
  }
}))
vi.mock('@shared/components/browser/ManagedBrowserPane', () => ({
  ManagedBrowserPane: () => null
}))
vi.mock('@shared/assistant/inspector/InspectorProvider', () => ({
  InspectorProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
vi.mock('@shared/assistant/inspector/SessionInspectorPane', () => ({
  SessionInspectorPane: () => null
}))
vi.mock('@shared/assistant/inspector/inspectorContext', () => ({
  useSessionInspector: () => null
}))

import i18n from '@shared/i18n'
import { AgentViewLayout } from '@shared/components/agents/AgentViewLayout'
import { openChatTab } from '@shared/state/active-chat'
import { closeActiveTab, reopenClosedTab } from '@shared/state/tab-commands'
import { useTabWorkspace } from '@shared/state/tab-workspace'

await i18n.changeLanguage('zh-CN')

const input = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: '输入框' })
const type = (value: string): void => void fireEvent.change(input(), { target: { value } })
const tab = (): { locked?: boolean; draft?: unknown } =>
  useTabWorkspace.getState().tabs.find((t) => t.id === 'chat:7') ?? {}

beforeEach(() => {
  vi.useFakeTimers()
  useTabWorkspace.setState({ tabs: [], domain: 'chats', selected: {}, closedStack: [] })
  act(() => openChatTab(7, '周报整理'))
  render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <AgentViewLayout />
      </QueryClientProvider>
    </StrictMode>
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('AI 对话 —— 写了没发的字', () => {
  test('打第一个字就锁上，不用等离开；清空立刻解锁', () => {
    expect(tab().locked).toBe(false)
    type('这')
    expect(tab().locked).toBe(true)
    type('')
    expect(tab()).toMatchObject({ locked: false })
    expect(tab().draft).toBeUndefined()
  })

  test('停笔后写进标签：不等离开，直接退出应用也丢不了几个字', () => {
    type('这')
    type('这周')
    type('这周的周报')
    expect(tab().draft).toEqual({ text: '这' })
    act(() => void vi.advanceTimersByTime(500))
    expect(tab().draft).toEqual({ text: '这周的周报' })
  })

  test('⌘W 关掉再 ⌘⇧T：字一个不少，标签仍锁着', () => {
    type('这')
    type('这周的周报')
    act(() => void closeActiveTab())
    expect(useTabWorkspace.getState().tabs).toEqual([])
    act(() => void vi.advanceTimersByTime(500))
    act(() => void reopenClosedTab())
    expect(input().value).toBe('这周的周报')
    expect(tab().locked).toBe(true)
  })
})
