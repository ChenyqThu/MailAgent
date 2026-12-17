// @vitest-environment happy-dom
//
// codex r2 [D] (task 07-15 harness-chat) — sendDisabled must gate the composer's REAL submit path,
// not just the Send button: assistant-ui's ComposerPrimitive.Input Enter requestSubmit()s the Root
// form, whose composed handler calls send() unless the user onSubmit prevented default. Pins, on
// the real AI SDK runtime + real ThreadComposer:
//   1. busy → the Input textarea is disabled and the Send button is disabled.
//   2. busy → a form submit (the Enter path's landing point) sends NOTHING (no /api/ai/chat POST).
//   3. not busy → the same form submit sends (control assertion: the gate, not the harness,
//      blocked it).
//
// codex r3 P2 — the AGENT composer's real interaction paths, which all bypass the Root form:
//   4. Lexical Enter (submitMode 'none' while busy — the Enter path calls aui.composer().send()
//      directly).
//   5. slash-command execute (the '/' trigger popover appends straight through the thread).
//   6. follow-up chips (ThreadPrimitive.Suggestion autoSend in AgentThread).
// Each pinned busy→nothing / unblocked→sends on the real runtime + real components.

import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAui } from '@assistant-ui/react'

import type { ChatMessage } from '@shared/api/types'
import i18n from '@shared/i18n'

// AgentMessage renders assistant prose through TranslatedBody (markdown + translate machinery) —
// mock it to a plain div, mirroring AgentView.test.tsx (its internals have their own tests).
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div data-testid="md">{text}</div>
}))

import { AiSdkRuntimeProvider } from '@shared/assistant/runtime/AiSdkRuntimeProvider'
import { chatMessageToUIMessage } from '@shared/assistant/uiMessage'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import { type ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { ThreadComposer } from '@shared/assistant/components/composer'
import { ComposerDraftBridge } from '@shared/assistant/components/ComposerDraftBridge'
import { selectPaletteGroups, useCommandContext } from '@shared/state/command-context'
import { ChatSurfaceVisibleContext } from '@shared/assistant/chatSurfaceVisible'
import { AgentComposer } from '@shared/components/agents/AgentComposer'
import { AgentThread } from '@shared/components/agents/AgentThread'
import { SUGGEST_FOLLOWUPS_TOOL_NAME } from '@shared/assistant/followups'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  // assistant-ui Viewport / lexical rely on observers happy-dom lacks; stub them.
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
  if (!('IntersectionObserver' in globalThis)) {
    ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): [] {
        return []
      }
    }
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = (): void => {}
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function stubControls(over: Partial<ChatComposerControls> = {}): ChatComposerControls {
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
    onRemoveAttachment: vi.fn(),
    ...over
  }
}

const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })

function Harness({
  sendDisabled,
  controls = {}
}: {
  sendDisabled: boolean
  controls?: Partial<ChatComposerControls>
}): React.ReactElement {
  return (
    <QueryClientProvider client={qc}>
      <AiSdkRuntimeProvider gatewayBaseUrl="http://127.0.0.1:1" sessionId={7}>
        <ChatComposerControlsProvider value={stubControls({ sendDisabled, ...controls })}>
          <ThreadComposer />
        </ChatComposerControlsProvider>
      </AiSdkRuntimeProvider>
    </QueryClientProvider>
  )
}

function chatPosts(fetchMock: ReturnType<typeof vi.fn>): number {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/ai/chat')).length
}

describe('codex r2 [D] — sendDisabled gates the whole composer, not just the Send button', () => {
  test('busy → Input disabled + Send disabled; form submit sends nothing; unblocked submit sends', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
    )
    vi.stubGlobal('fetch', fetchMock)

    const { rerender, container } = render(<Harness sendDisabled={false} />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)

    // type while enabled (a disabled textarea can't be typed into — that's part of the fence)
    fireEvent.change(textarea, { target: { value: 'hello there' } })

    // flip busy → the Input is disabled and Send is disabled
    rerender(<Harness sendDisabled={true} />)
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true)
    const send = screen.getByRole('button', { name: /send|发送/i }) as HTMLButtonElement
    expect(send.disabled).toBe(true)

    // the Enter path lands here: a form submit while busy must NOT send
    const form = container.querySelector('form')!
    fireEvent.submit(form)
    await new Promise((r) => setTimeout(r, 80))
    expect(chatPosts(fetchMock)).toBe(0)

    // control assertion: unblock → the SAME submit path sends (so the gate did the blocking above)
    rerender(<Harness sendDisabled={false} />)
    fireEvent.submit(container.querySelector('form')!)
    await waitFor(() => expect(chatPosts(fetchMock)).toBe(1))
  })

  test('/compact exact submit runs the action without sending and clears the composer', async () => {
    const fetchMock = stubChatFetch()
    const onCompact = vi.fn()
    const { container } = render(
      <Harness sendDisabled={false} controls={{ compactEnabled: true, onCompact }} />
    )
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: ' /compact ' } })
    fireEvent.submit(container.querySelector('form')!)

    expect(onCompact).toHaveBeenCalledOnce()
    await waitFor(() => expect(textarea.value).toBe(''))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(chatPosts(fetchMock)).toBe(0)
  })
})

describe('P5 queued input submit gate', () => {
  test('flag on + queue mode enqueues text, clears composer, and disables attachment dropzone', async () => {
    const fetchMock = stubChatFetch()
    const onEnqueueQueuedInput = vi.fn(async () => true)
    const { container } = render(
      <Harness
        sendDisabled={false}
        controls={{ queuedInputEnabled: true, queueModeActive: true, onEnqueueQueuedInput }}
      />
    )
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    fireEvent.change(textarea, { target: { value: 'follow up' } })
    fireEvent.submit(container.querySelector('form')!)

    expect(onEnqueueQueuedInput).toHaveBeenCalledWith('follow up')
    await waitFor(() => expect(textarea.value).toBe(''))
    expect(container.querySelector('[aria-disabled="true"]')).toBeTruthy()
    expect(chatPosts(fetchMock)).toBe(0)
  })

  test('empty text does not enqueue', () => {
    const onEnqueueQueuedInput = vi.fn(async () => true)
    const { container } = render(
      <Harness
        sendDisabled={false}
        controls={{ queuedInputEnabled: true, queueModeActive: true, onEnqueueQueuedInput }}
      />
    )
    fireEvent.submit(container.querySelector('form')!)
    expect(onEnqueueQueuedInput).not.toHaveBeenCalled()
  })

  test('sendDisabled takes precedence and blocks enqueue', () => {
    const onEnqueueQueuedInput = vi.fn(async () => true)
    const { container } = render(
      <Harness
        sendDisabled={true}
        controls={{ queuedInputEnabled: true, queueModeActive: true, onEnqueueQueuedInput }}
      />
    )
    fireEvent.submit(container.querySelector('form')!)
    expect(onEnqueueQueuedInput).not.toHaveBeenCalled()
  })

  test('flag off keeps the legacy send path even when queueModeActive is true', async () => {
    const fetchMock = stubChatFetch()
    const onEnqueueQueuedInput = vi.fn(async () => true)
    const { container } = render(
      <Harness
        sendDisabled={false}
        controls={{ queuedInputEnabled: false, queueModeActive: true, onEnqueueQueuedInput }}
      />
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'send normally' } })
    fireEvent.submit(container.querySelector('form')!)
    await waitFor(() => expect(chatPosts(fetchMock)).toBe(1))
    expect(onEnqueueQueuedInput).not.toHaveBeenCalled()
  })

  test('/compact interception takes precedence over enqueue', async () => {
    const fetchMock = stubChatFetch()
    const onCompact = vi.fn()
    const onEnqueueQueuedInput = vi.fn(async () => true)
    const { container } = render(
      <Harness
        sendDisabled={false}
        controls={{
          compactEnabled: true,
          onCompact,
          queuedInputEnabled: true,
          queueModeActive: true,
          onEnqueueQueuedInput
        }}
      />
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/compact' } })
    fireEvent.submit(container.querySelector('form')!)
    expect(onCompact).toHaveBeenCalledOnce()
    expect(onEnqueueQueuedInput).not.toHaveBeenCalled()
    expect(chatPosts(fetchMock)).toBe(0)
  })
})

// ── codex r3 P2 — the AGENT composer's real interaction paths ────────────────────────────────────

function fakeMessage(over: Partial<ChatMessage>): ChatMessage {
  return {
    id: 1,
    session_id: 10,
    role: 'assistant',
    content: '',
    tokens_input: null,
    tokens_output: null,
    cost_usd: null,
    model: null,
    status: 'complete',
    error_message: null,
    metadata: null,
    thinking: null,
    ui_message_json: null,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...over
  }
}

/** Captures the aui client from inside the runtime provider so the test can drive composer state
 *  through the REAL runtime (lexical mirrors composer text via its SyncPlugin). */
let capturedAui: ReturnType<typeof useAui> | null = null
function AuiProbe(): null {
  capturedAui = useAui()
  return null
}

function AgentHarness({
  sendDisabled,
  controls = {},
  initialMessages = [],
  children
}: {
  sendDisabled: boolean
  controls?: Partial<ChatComposerControls>
  initialMessages?: ChatMessage[]
  children: React.ReactNode
}): React.ReactElement {
  return (
    <QueryClientProvider client={qc}>
      <ChatComposerControlsProvider value={stubControls({ sendDisabled, ...controls })}>
        <AiSdkRuntimeProvider
          gatewayBaseUrl="http://127.0.0.1:1"
          sessionId={7}
          initialMessages={initialMessages.map(chatMessageToUIMessage)}
        >
          <AuiProbe />
          {children}
        </AiSdkRuntimeProvider>
      </ChatComposerControlsProvider>
    </QueryClientProvider>
  )
}

function stubChatFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(
    async () =>
      new Response('data: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('codex r3 P2 — sendDisabled gates the agent composer paths (Lexical Enter / slash / follow-up)', () => {
  afterEach(() => {
    capturedAui = null
  })

  test('Lexical Enter — busy sends nothing (submitMode none); unblocked Enter sends', async () => {
    const fetchMock = stubChatFetch()
    const { rerender, container } = render(
      <AgentHarness sendDisabled={true}>
        <AgentComposer />
      </AgentHarness>
    )
    const editable = container.querySelector('[contenteditable="true"]')!
    expect(editable).toBeTruthy()

    // put text in the composer through the real runtime (SyncPlugin mirrors it into lexical)
    act(() => capturedAui!.composer().setText('hello there'))
    // the Lexical Enter path calls aui.composer().send() directly — busy turns it off entirely
    fireEvent.keyDown(editable, { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 80))
    expect(chatPosts(fetchMock)).toBe(0)

    // control assertion: unblock → the SAME Enter path sends
    rerender(
      <AgentHarness sendDisabled={false}>
        <AgentComposer />
      </AgentHarness>
    )
    act(() => capturedAui!.composer().setText('hello there'))
    fireEvent.keyDown(editable, { key: 'Enter' })
    await waitFor(() => expect(chatPosts(fetchMock)).toBe(1))
  })

  test('⌘↩ — 与 ↩ 一样发送，禁发时同样不发', async () => {
    const fetchMock = stubChatFetch()
    const { rerender, container } = render(
      <AgentHarness sendDisabled={true}>
        <AgentComposer />
      </AgentHarness>
    )
    const editable = container.querySelector('[contenteditable="true"]')!
    act(() => capturedAui!.composer().setText('hello there'))
    await new Promise((r) => setTimeout(r, 20))
    fireEvent.keyDown(editable, { key: 'Enter', metaKey: true })
    await new Promise((r) => setTimeout(r, 80))
    expect(chatPosts(fetchMock)).toBe(0)

    rerender(
      <AgentHarness sendDisabled={false}>
        <AgentComposer />
      </AgentHarness>
    )
    fireEvent.keyDown(editable, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(chatPosts(fetchMock)).toBe(1))
  })

  test('斜杠提问只填进输入框，已有的文字留着，一条都不发', async () => {
    const fetchMock = stubChatFetch()
    const label = i18n.t('agentView.quickActions.summarize.label')
    const prompt = i18n.t('agentView.quickActions.summarize.options.unread')
    render(
      <AgentHarness sendDisabled={false}>
        <AgentComposer />
      </AgentHarness>
    )

    await act(async () => {
      capturedAui!.composer().setText('/')
    })
    fireEvent.click(await screen.findByText(label))
    await waitFor(() => expect(capturedAui!.composer().getState().text).toBe(prompt))

    await act(async () => {
      capturedAui!.composer().setText('只看今天的 /')
    })
    fireEvent.click(await screen.findByText(label))
    await waitFor(() =>
      expect(capturedAui!.composer().getState().text).toBe(`只看今天的 ${prompt}`)
    )
    await new Promise((r) => setTimeout(r, 80))
    expect(chatPosts(fetchMock)).toBe(0)
  })

  test('/new 只在宿主给了 onNewChat 时出现，选中即新建', async () => {
    const label = i18n.t('agentView.newSession')
    const onNewChat = vi.fn()
    const { unmount } = render(
      <AgentHarness sendDisabled={false}>
        <AgentComposer />
      </AgentHarness>
    )
    await act(async () => {
      capturedAui!.composer().setText('/')
    })
    await screen.findByText(i18n.t('agentView.quickActions.summarize.label'))
    expect(screen.queryByText(label)).toBeNull()
    unmount()

    render(
      <AgentHarness sendDisabled={false} controls={{ onNewChat }}>
        <AgentComposer />
      </AgentHarness>
    )
    await act(async () => {
      capturedAui!.composer().setText('/')
    })
    fireEvent.click(await screen.findByText(label))
    await waitFor(() => expect(onNewChat).toHaveBeenCalledTimes(1))
  })

  test.each([
    ['email', 'chat.quickActions.summarize', 'chat.quickActions.summarizePrompt'],
    [
      'matter',
      'agentView.matterQuickActions.progress.label',
      'agentView.matterQuickActions.progress.prompt'
    ]
  ] as const)(
    '%s 对话里 / 提问跟着这个对象走，不出现收件箱那套',
    async (context, labelKey, promptKey) => {
      render(
        <AgentHarness sendDisabled={false} controls={{ conversationContext: context }}>
          <AgentComposer />
        </AgentHarness>
      )
      await act(async () => {
        capturedAui!.composer().setText('/')
      })
      fireEvent.click(await screen.findByText(i18n.t(labelKey)))
      await waitFor(() => expect(capturedAui!.composer().getState().text).toBe(i18n.t(promptKey)))
      await act(async () => {
        capturedAui!.composer().setText('/')
      })
      await screen.findByText(i18n.t(labelKey))
      expect(screen.queryByText(i18n.t('agentView.quickActions.summarize.label'))).toBeNull()
    }
  )

  test('/ 切换模型：不填文字，直接打开模型菜单', async () => {
    render(
      <AgentHarness
        sendDisabled={false}
        controls={{
          availableModels: [
            {
              ref: 'claude-sonnet-4-6',
              providerId: 'default',
              providerLabel: null,
              protocol: null,
              modelId: 'claude-sonnet-4-6',
              displayName: 'claude-sonnet-4-6',
              capabilities: null,
              maxOutput: null,
              contextWindow: null,
              catalogMeta: null
            }
          ]
        }}
      >
        <AgentComposer />
      </AgentHarness>
    )
    await act(async () => {
      capturedAui!.composer().setText('/')
    })
    fireEvent.click(await screen.findByText(i18n.t('chat.palette.switchModel')))
    await waitFor(() =>
      expect(screen.getByRole('menu', { name: i18n.t('chat.composer.model') })).toBeTruthy()
    )
    expect(capturedAui!.composer().getState().text).toBe('')
  })

  test('/new 换掉当前输入框时，留给旧对话的草稿里没有「/new」', async () => {
    stubChatFetch()
    let draft = ''
    function Host(): React.ReactElement {
      const [open, setOpen] = useState(true)
      if (!open) return <div data-testid="next-chat" />
      return (
        <AgentHarness sendDisabled={false} controls={{ onNewChat: () => setOpen(false) }}>
          <ComposerDraftBridge
            restore={() => draft}
            onChange={(text) => {
              draft = text
            }}
          />
          <AgentComposer />
        </AgentHarness>
      )
    }
    render(<Host />)
    await act(async () => {
      capturedAui!.composer().setText('还没写完 /new')
    })
    expect(draft).toBe('还没写完 /new')
    await waitFor(
      () => {
        if (!screen.queryByTestId('next-chat')) {
          fireEvent.click(screen.getByText(i18n.t('agentView.newSession')))
        }
        expect(screen.getByTestId('next-chat')).toBeTruthy()
      },
      { timeout: 5000 }
    )
    expect(draft.trim()).toBe('还没写完')
  })

  test('⌘K 的「停止回复」写清是哪段对话，并排在眼前对象的命令后面', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {}))
    )
    const view = render(
      <AgentHarness sendDisabled={false} controls={{ sessionTitle: '周报' }}>
        <AgentComposer />
      </AgentHarness>
    )
    const commandIds = (): string[] =>
      useCommandContext.getState().registrations.flatMap((r) => r.commands.map((c) => c.id))
    expect(commandIds()).not.toContain('chatStop')
    act(() => capturedAui!.thread().append('hi'))
    await waitFor(() => expect(commandIds()).toContain('chatStop'))
    expect(useCommandContext.getState().registrations).toHaveLength(1)
    const [group] = useCommandContext.getState().registrations
    expect(group!.level).toBe('page')
    expect(group!.title).toBe(i18n.t('palette.context.chat', { title: '周报' }))
    view.unmount()
  })

  test('对话窗收起（还挂着）时 ⌘K 里没有这段对话的命令', async () => {
    const seeded = [
      fakeMessage({ id: 1, role: 'user', content: '总结一下' }),
      fakeMessage({ id: 2, role: 'assistant', content: '好的。' })
    ]
    const host = (visible: boolean): React.JSX.Element => (
      <ChatSurfaceVisibleContext.Provider value={visible}>
        <AgentHarness sendDisabled={false} controls={{ onNewChat: vi.fn() }} initialMessages={seeded}>
          <AgentComposer />
        </AgentHarness>
      </ChatSurfaceVisibleContext.Provider>
    )
    const view = render(host(true))
    const ids = (): string[] =>
      useCommandContext.getState().registrations.flatMap((r) => r.commands.map((c) => c.id))
    await waitFor(() => expect(ids()).toContain('regenerate'))
    view.rerender(host(false))
    await waitFor(() => expect(ids()).not.toContain('regenerate'))
    expect(ids()).not.toContain('newChat')
    view.unmount()
  })

  test('⌘K 一打开就回车不会重新生成或新建对话：这两条排在最后', async () => {
    const seeded = [
      fakeMessage({ id: 1, role: 'user', content: '总结一下' }),
      fakeMessage({ id: 2, role: 'assistant', content: '好的。' })
    ]
    const view = render(
      <AgentHarness sendDisabled={false} controls={{ onNewChat: vi.fn() }} initialMessages={seeded}>
        <AgentComposer />
      </AgentHarness>
    )
    const ids = (): string[] =>
      useCommandContext.getState().registrations.flatMap((r) => r.commands.map((c) => c.id))
    await waitFor(() => expect(ids()).toContain('regenerate'))
    expect(ids().slice(-2)).toEqual(['newChat', 'regenerate'])
    expect(ids()[0]).not.toBe('regenerate')
    view.unmount()
  })

  test('⌘K 里只有一条「新建对话」：对话窗随 ⌥⌘N 登记的那条让给页级这条，仍排在最后', async () => {
    const view = render(
      <AgentHarness sendDisabled={false} controls={{ onNewChat: vi.fn() }}>
        <AgentComposer />
      </AgentHarness>
    )
    await waitFor(() =>
      expect(
        useCommandContext.getState().registrations.some((r) => r.commands.some((c) => c.id === 'newChat'))
      ).toBe(true)
    )
    // 对话窗、独立窗口里 useKeymapAction('chatNew') 登记的那条（object 级，会排到页级前面）。
    useCommandContext.getState().register({
      key: 'keymap:chat:chatNew',
      level: 'object',
      title: '对话',
      source: 'keymap',
      commands: [{ id: 'chatNew', label: i18n.t('palette.keymap.chatNew'), shortcut: 'chatNew', run: vi.fn() }]
    })
    const commands = selectPaletteGroups(useCommandContext.getState().registrations).flatMap(
      (r) => r.commands
    )
    const newChats = commands.filter((c) => c.shortcut === 'chatNew')
    expect(newChats.map((c) => c.id)).toEqual(['newChat'])
    expect(newChats[0]!.label).toBe(i18n.t('palette.keymap.chatNew'))
    useCommandContext.getState().unregister('keymap:chat:chatNew')
    view.unmount()
  })

  test('follow-up chip — busy: chip disabled + click sends nothing; unblocked: click sends', async () => {
    const fetchMock = stubChatFetch()
    const followUp = '接下来需要我做什么？'
    // W6 — chips 不再由 `followUps` prop 喂：FollowupSuggestions 从最后一条 assistant 消息的
    // suggest_followups tool part 里提取。按持久化 SSoT（ui_message_json）的形状 seed 一个完成态
    // tool part，chip 行就会自己出现；sendDisabled 语义仍走 useChatComposerControls（本 harness 的
    // ChatComposerControlsProvider），所以这条用例钉的那道闸原封不动。
    const seeded = [
      fakeMessage({
        id: 2,
        role: 'assistant',
        content: '已经总结完了。',
        ui_message_json: JSON.stringify({
          id: 'a2',
          role: 'assistant',
          parts: [
            { type: 'text', text: '已经总结完了。' },
            {
              type: `tool-${SUGGEST_FOLLOWUPS_TOOL_NAME}`,
              toolCallId: 'tc1',
              state: 'output-available',
              input: { prompts: [followUp] },
              output: { prompts: [followUp], count: 1 }
            }
          ]
        })
      })
    ]
    const { rerender } = render(
      <AgentHarness sendDisabled={true} initialMessages={seeded}>
        <AgentThread />
      </AgentHarness>
    )
    const chip = (await screen.findByText(followUp)).closest('button')!
    expect(chip.disabled).toBe(true)
    fireEvent.click(chip)
    await new Promise((r) => setTimeout(r, 80))
    expect(chatPosts(fetchMock)).toBe(0)

    // control assertion: unblock → the SAME chip autoSends through the runtime
    rerender(
      <AgentHarness sendDisabled={false} initialMessages={seeded}>
        <AgentThread />
      </AgentHarness>
    )
    const enabledChip = (await screen.findByText(followUp)).closest('button')!
    expect(enabledChip.disabled).toBe(false)
    fireEvent.click(enabledChip)
    await waitFor(() => expect(chatPosts(fetchMock)).toBe(1))
  })
})

describe('审批处理期间不能编辑后重发', () => {
  const user = fakeMessage({ id: 1, role: 'user', content: '原来的问题' })

  test('处理期间编辑按钮不可点；已打开的编辑框回车、提交都不发，结束后能发', async () => {
    const fetchMock = stubChatFetch()
    const ui = (sendDisabled: boolean): React.ReactElement => (
      <AgentHarness sendDisabled={sendDisabled} initialMessages={[user]}>
        <AgentThread />
      </AgentHarness>
    )
    const { rerender } = render(ui(true))
    await screen.findByText('原来的问题')
    const edit = (): HTMLButtonElement =>
      screen.getByRole('button', { name: i18n.t('chat.message.edit') }) as HTMLButtonElement
    fireEvent.mouseEnter(screen.getByText('原来的问题'))
    await waitFor(() => expect(edit().disabled).toBe(true))

    rerender(ui(false))
    fireEvent.click(edit())
    const input = await screen.findByDisplayValue('原来的问题')
    fireEvent.change(input, { target: { value: '改过的问题' } })

    rerender(ui(true))
    const form = input.closest('form')!
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.submit(form)
    await new Promise((r) => setTimeout(r, 80))
    expect(chatPosts(fetchMock)).toBe(0)

    rerender(ui(false))
    fireEvent.submit(form)
    await waitFor(() => expect(chatPosts(fetchMock)).toBe(1))
  })
})
