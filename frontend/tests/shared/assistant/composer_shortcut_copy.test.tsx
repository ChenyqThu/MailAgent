// @vitest-environment happy-dom
//
// 对话输入框和编辑消息里提示的键位，要和键位表里真实的键一致，并按平台显示：
// 发送是 ↩（不是 ⌘↩），Windows 上写 Enter，不出现 ⌘。文案里不写死键位符号。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { useAISDKRuntime } from '@assistant-ui/react-ai-sdk'

import i18n from '@shared/i18n'
import zhChat from '@shared/i18n/locales/zh-CN/chat.json'
import enChat from '@shared/i18n/locales/en-US/chat.json'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import { type ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { ThreadComposer } from '@shared/assistant/components/composer'

const platformHost = window as unknown as { electron?: { process: { platform: string } } }

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
})

afterEach(() => {
  cleanup()
  delete platformHost.electron
})

function stubControls(): ChatComposerControls {
  return {
    model: 'claude-sonnet-4-6',
    availableModels: [],
    onModelChange: vi.fn(),
    modelPickerDisabled: false,
    mentions: [],
    onAddMention: vi.fn(),
    onRemoveMention: vi.fn(),
    agentMentions: [],
    onAddAgentMention: vi.fn(),
    onRemoveAgentMention: vi.fn(),
    attachments: [],
    onAddAttachment: vi.fn(),
    onRemoveAttachment: vi.fn()
  }
}

const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })

function Harness(): React.JSX.Element {
  const runtime = useAISDKRuntime({
    status: 'ready',
    messages: [],
    error: undefined,
    setMessages: () => {},
    sendMessage: async () => {},
    regenerate: async () => {},
    stop: () => {},
    addToolResult: () => {},
    addToolOutput: () => {},
    addToolApprovalResponse: () => {},
    id: 'test-chat'
  } as unknown as Parameters<typeof useAISDKRuntime>[0])
  return (
    <QueryClientProvider client={qc}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ChatComposerControlsProvider value={stubControls()}>
          <ThreadComposer />
        </ChatComposerControlsProvider>
      </AssistantRuntimeProvider>
    </QueryClientProvider>
  )
}

describe('对话输入框的发送键提示', () => {
  test('macOS：提示的是键位表里的 ↩', () => {
    platformHost.electron = { process: { platform: 'darwin' } }
    render(<Harness />)
    const input = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(input.placeholder).toBe('/命令 或对这封邮件提问…（↩ 发送）')
  })

  test('Windows：写 Enter，不出现 ⌘', () => {
    platformHost.electron = { process: { platform: 'win32' } }
    render(<Harness />)
    const input = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(input.placeholder).toContain('Enter')
    expect(input.placeholder).not.toMatch(/[⌘↩]/)
  })
})

describe('chat.json 里界面在用的文案不写死键位符号', () => {
  const KEY_GLYPHS = /[⌘⌥⇧⌃↩]|\bEsc\b/
  test.each([
    ['fab.label', (c: typeof zhChat) => c.chat.fab.label],
    ['message.save', (c: typeof zhChat) => c.chat.message.save],
    ['message.cancel', (c: typeof zhChat) => c.chat.message.cancel],
    ['composer.placeholder', (c: typeof zhChat) => c.chat.composer.placeholder]
  ])('%s', (_key, pick) => {
    expect(pick(zhChat)).not.toMatch(KEY_GLYPHS)
    expect(pick(enChat as typeof zhChat)).not.toMatch(KEY_GLYPHS)
  })
})
