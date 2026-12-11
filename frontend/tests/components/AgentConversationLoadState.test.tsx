// @vitest-environment happy-dom
//
// 对话正文读取失败、加载更早消息、带着邮件的空对话。
//
// runtime provider 打桩成「挂载时记一次 seed」：真 provider 也只在挂载时灌入 initialMessages，
// 所以「重新读到的消息进没进线程」等价于「有没有用新 seed 重挂一次」。

import { useEffect, useRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { ChatMessage, ChatSession, ChatSessionListItem } from '@shared/api/types'
import type { UseGeneralChatReturn } from '@shared/hooks/useGeneralChat'
import i18n from '@shared/i18n'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => null
}))

const { stableMailApi, capture } = vi.hoisted(() => ({
  stableMailApi: {
    settings: { secretsStatus: vi.fn(async () => ({ llmApiKey: true })) },
    chat: {
      newSession: vi.fn(),
      markSessionRead: vi.fn(async () => {}),
      onTurnPersisted: vi.fn(() => () => {}),
      onSessionUpdated: vi.fn(() => () => {}),
      listMessages: vi.fn(async () => []),
      updateSessionModel: vi.fn(async () => {})
    },
    email: {
      get: vi.fn(async (id: number) => ({ internal_id: id, subject: `邮件 ${id}` })),
      body: vi.fn(async () => ({ content: '' }))
    },
    llm: { upstreamModels: vi.fn(async () => []), enabledModels: vi.fn(async () => []) }
  },
  capture: {
    seeds: [] as string[][],
    setRunning: null as ((running: boolean) => void) | null,
    onSettled: null as (() => void) | null,
    welcome: undefined as { title: string; hint: string } | undefined
  }
}))

vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => stableMailApi }))
vi.mock('@shared/hooks/useLlmModels', () => ({
  fetchChatConfigModelsProbe: async () => ({ enabledModels: [], providerRegistryEnabled: false }),
  useEnabledModels: () => ({ models: ['claude-sonnet-4-6'] }),
  resolveApiBaseUrl: () => ''
}))
vi.mock('@shared/assistant/runtime/AiSdkRuntimeProvider', () => ({
  AiSdkRuntimeProvider: ({
    children,
    initialMessages
  }: {
    children: React.ReactNode
    initialMessages?: Array<{ parts?: Array<{ type: string; text?: string }> }>
  }) => {
    const seed = useRef(
      (initialMessages ?? []).map((m) => m.parts?.find((p) => p.type === 'text')?.text ?? '')
    )
    useEffect(() => {
      capture.seeds.push(seed.current)
    }, [])
    return <div>{children}</div>
  }
}))
vi.mock('@shared/assistant/runtime/ThreadRunningBridge', () => ({
  ThreadRunningBridge: ({
    runningRef,
    onRunningChange
  }: {
    runningRef: { current: boolean }
    onRunningChange: (running: boolean) => void
  }) => {
    capture.setRunning = (running) => {
      runningRef.current = running
      onRunningChange(running)
    }
    return null
  }
}))
vi.mock('@shared/assistant/runtime/useBackgroundChatRun', () => ({
  useBackgroundChatRun: (opts: { onSettled: () => void }) => {
    capture.onSettled = opts.onSettled
    return { backgroundActive: false, backgroundStartedAt: null, backgroundLiveStage: null }
  }
}))
vi.mock('@shared/components/agents/AgentRecordView', () => ({
  AgentRecordConversation: () => null
}))
vi.mock('@shared/assistant/components/ComposerDraftBridge', () => ({
  ComposerDraftBridge: () => null
}))
vi.mock('@shared/assistant/components/ChatPromptDispatcher', () => ({
  ChatPromptDispatcher: () => null
}))
vi.mock('@shared/assistant/inspector/SessionInspectorBridge', () => ({
  SessionInspectorBridge: () => null
}))
vi.mock('@shared/components/agents/AgentThread', () => ({
  AgentThread: ({
    headerSlot,
    welcomeOverride
  }: {
    headerSlot?: React.ReactNode
    welcomeOverride?: { title: string; hint: string }
  }) => {
    capture.welcome = welcomeOverride
    return <div data-testid="thread">{headerSlot}</div>
  }
}))
vi.mock('@shared/assistant/components/QueuedInputBar', () => ({ QueuedInputBar: () => null }))
vi.mock('@shared/assistant/context/useAgentContextSnapshot', () => ({
  useAgentContextSnapshot: () => ({ snapshot: null })
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({}),
  useMatterChatApi: () => ({
    contextSnapshot: vi.fn(async () => {
      throw new Error('not needed')
    }),
    applyUndo: vi.fn(async () => ({}))
  }),
  useMattersEnabled: () => true
}))

const { AgentConversation } = await import('@shared/components/agents/AgentConversation')
type Props = React.ComponentProps<typeof AgentConversation>

function session(id: number): ChatSessionListItem {
  return {
    id,
    email_id: null,
    anchor_type: 'general',
    anchor_id: null,
    backend_kind: 'ai-sdk',
    backend_model: null,
    backend_agent_page_id: null,
    title: null,
    archived: false,
    created_at: 1,
    updated_at: 1
  } as ChatSessionListItem
}

function message(id: number, text: string): ChatMessage {
  return {
    id,
    session_id: 10,
    role: 'user',
    content: text,
    thinking: null,
    model: null,
    tokens_input: null,
    tokens_output: null,
    ui_message_json: JSON.stringify({ id: `m${id}`, role: 'user', parts: [{ type: 'text', text }] })
  } as ChatMessage
}

function fakeChat(over: Partial<UseGeneralChatReturn> = {}): UseGeneralChatReturn {
  return {
    messages: [message(5, '第五条')],
    error: null,
    activeSessionId: 10,
    messagesSessionId: 10,
    navEpoch: 0,
    sessions: [session(10) as ChatSession],
    clearError: vi.fn(),
    newSession: vi.fn(),
    selectSession: vi.fn(async () => {}),
    adoptSession: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
    reloadActiveSession: vi.fn(async () => true),
    ...over
  }
}

function mount(
  chat: UseGeneralChatReturn,
  props: Partial<Props> = {}
): { update: (next: UseGeneralChatReturn) => void } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (current: UseGeneralChatReturn): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <AgentConversation
        chat={current}
        activeItem={current.activeSessionId === null ? null : session(current.activeSessionId)}
        {...props}
      />
    </QueryClientProvider>
  )
  const view = render(tree(chat))
  return { update: (next) => view.rerender(tree(next)) }
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  vi.clearAllMocks()
  capture.seeds = []
  capture.setRunning = null
  capture.welcome = undefined
  vi.stubEnv('VITE_BUILD_TARGET', 'web')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/approval/pending')
        ? { ok: false, status: 404, json: async () => ({}) }
        : { ok: true, json: async () => ({ status: 'ok' }) }
    )
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const LOAD_ERROR = { code: 'E_LOAD', message: 'database is locked' }

describe('AgentConversation —— 正文读取失败', () => {
  test('切换对话没读到正文 → 正文区说清楚并给「重新加载」，不停在骨架屏', () => {
    const retryLoad = vi.fn(async () => true)
    mount(
      fakeChat({
        messages: [],
        messagesSessionId: null,
        error: { ...LOAD_ERROR, op: 'select' },
        retryLoad
      })
    )
    expect(screen.getAllByText('对话内容没有加载出来')).toHaveLength(1)
    expect(screen.queryByText(/上游|AI 模型没有响应/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(retryLoad).toHaveBeenCalledTimes(1)
  })

  // 会话行不知道时正文要先等它：历史列表没读到、对话在别处被删，都不能一直停在骨架屏。
  const unknownRow = { sessions: [] }
  const lookup = (over: Partial<NonNullable<Props['itemLookup']>>): Partial<Props> => ({
    activeItem: null,
    itemLookup: {
      data: undefined,
      error: null,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
      ...over
    } as NonNullable<Props['itemLookup']>
  })

  test('会话行没读到 → 说清楚并能重新加载', () => {
    const refetch = vi.fn()
    mount(fakeChat(unknownRow), lookup({ isError: true, error: new Error('down'), refetch }))
    expect(screen.getByText('对话内容没有加载出来')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test('对话已被删除 → 说明不存在', () => {
    mount(fakeChat(unknownRow), lookup({ data: null }))
    expect(screen.getByText('对话不存在')).toBeTruthy()
  })

  test('重试进行中按钮禁用', () => {
    mount(
      fakeChat({
        messages: [],
        messagesSessionId: null,
        error: { ...LOAD_ERROR, op: 'select' },
        retryLoad: vi.fn(async () => true),
        retryingLoad: true
      })
    )
    const button = screen.getByRole('button', { name: '正在加载…' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  test('更早的消息没读到 → 横条写明原因，重试读到后重新灌入线程', async () => {
    const older = fakeChat({ messages: [message(4, '第四条'), message(5, '第五条')] })
    let view: { update: (next: UseGeneralChatReturn) => void } | null = null
    const retryLoad = vi.fn(async () => {
      view!.update(older)
      return true
    })
    const clearError = vi.fn()
    view = mount(fakeChat({ error: { ...LOAD_ERROR, op: 'older' }, retryLoad, clearError }))
    const notice = screen.getByRole('alert')
    expect(notice.textContent).toContain('更早的消息没有加载出来')
    expect(notice.textContent).not.toContain('database is locked')

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(clearError).toHaveBeenCalledTimes(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    })
    expect(capture.seeds).toEqual([['第五条'], ['第四条', '第五条']])
  })

  test('后台那一轮结束后没读到新消息 → 不拿旧消息重挂', async () => {
    mount(fakeChat({ reloadActiveSession: vi.fn(async () => false) }))
    await act(async () => capture.onSettled!())
    expect(capture.seeds).toEqual([['第五条']])
  })
})

describe('AgentConversation —— 加载更早消息', () => {
  test('这一屏刚聊完的一轮不会被重新灌入冲掉', async () => {
    const calls: string[] = []
    const loadOlderMessages = vi.fn(async () => {
      calls.push('older')
      return true
    })
    const reloadActiveSession = vi.fn(async () => {
      calls.push('reload')
      return true
    })
    mount(fakeChat({ hasOlderMessages: true, loadOlderMessages, reloadActiveSession }))
    act(() => capture.setRunning!(true))
    act(() => capture.setRunning!(false))
    await act(async () => {
      fireEvent.click(screen.getByTestId('chat-load-older'))
    })
    expect(calls).toEqual(['older', 'reload'])
    expect(capture.seeds).toHaveLength(2)
  })

  test('没有新一轮时不多读一次', async () => {
    const reloadActiveSession = vi.fn(async () => true)
    mount(
      fakeChat({
        hasOlderMessages: true,
        loadOlderMessages: vi.fn(async () => true),
        reloadActiveSession
      })
    )
    await act(async () => {
      fireEvent.click(screen.getByTestId('chat-load-older'))
    })
    expect(reloadActiveSession).not.toHaveBeenCalled()
    expect(capture.seeds).toHaveLength(2)
  })

  test('回复进行中按钮禁用并说明原因', () => {
    mount(fakeChat({ hasOlderMessages: true, loadOlderMessages: vi.fn(async () => true) }))
    act(() => capture.setRunning!(true))
    const button = screen.getByTestId('chat-load-older') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.mouseEnter(button.parentElement!)
    expect(screen.getByRole('tooltip').textContent).toBe('回复结束后可加载')
  })

  test('读取途中开始了新一轮 → 不中断它；结束后再点一次就显示，不重复读取', async () => {
    let land: (landed: boolean) => void = () => {}
    const loadOlderMessages = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          land = resolve
        })
    )
    const chat = fakeChat({ hasOlderMessages: true, loadOlderMessages })
    const view = mount(chat)
    fireEvent.click(screen.getByTestId('chat-load-older'))
    act(() => capture.setRunning!(true))
    await act(async () => land(true))
    expect(capture.seeds).toHaveLength(1)

    // 已经到头了，按钮仍在：那一页还没显示出来。
    view.update({ ...chat, hasOlderMessages: false })
    act(() => capture.setRunning!(false))
    await act(async () => {
      fireEvent.click(screen.getByTestId('chat-load-older'))
    })
    expect(loadOlderMessages).toHaveBeenCalledTimes(1)
    expect(chat.reloadActiveSession).toHaveBeenCalled()
    expect(capture.seeds).toHaveLength(2)
    expect(screen.queryByTestId('chat-load-older')).toBeNull()
  })
})

describe('AgentConversation —— 带着一封邮件的空对话', () => {
  const empty = { messages: [], activeSessionId: null, messagesSessionId: null }

  test('欢迎语围绕这封邮件', async () => {
    mount(fakeChat(empty), { initialMentionEmailId: 7 })
    await waitFor(() => expect(capture.welcome?.title).toBe('想让 AI 帮这封邮件做什么？'))
  })

  test('没带邮件 → 通用欢迎语', async () => {
    mount(fakeChat(empty))
    await waitFor(() => expect(screen.getByTestId('thread')).toBeTruthy())
    expect(capture.welcome).toBeUndefined()
  })
})
