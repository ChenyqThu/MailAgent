// @vitest-environment happy-dom
//
// redesign Phase 2 — useGeneralChat.adoptSession contract (the ai-sdk eager-session adopt the MailAgent
// view's onEnsureSession relies on). Mirrors the useEmailChat.adoptSession test for the GENERAL anchor.
// useMailApi is mocked as a stable singleton (the hook's effects have mailApi in their deps, so a fresh
// literal per render would loop). We assert the pure state fold: active + messagesSessionId + sessions,
// no IPC (the gateway persists the first turn itself).

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import {
  INITIAL_MESSAGE_WINDOW,
  useGeneralChat
} from '../../src/shared/hooks/useGeneralChat'
import type { ChatMessage, ChatSession } from '../../src/shared/api/types'

const { stableMailApi, mockListGeneralSessions, mockListMessages, mockNewSession } = vi.hoisted(
  () => {
    const mockListGeneralSessions = vi.fn<() => Promise<ChatSession[]>>()
    const mockListMessages = vi.fn<
      (id: number, opts?: { limit?: number; beforeId?: number }) => Promise<ChatMessage[]>
    >(async () => [])
    const mockNewSession = vi.fn()
    const stableMailApi = {
      chat: {
        listGeneralSessions: mockListGeneralSessions,
        listMessages: mockListMessages,
        newSession: mockNewSession
      }
    }
    return { stableMailApi, mockListGeneralSessions, mockListMessages, mockNewSession }
  }
)

vi.mock('../../src/shared/hooks/useMailApi', () => ({
  useMailApi: () => stableMailApi
}))

function fakeSession(over: Partial<ChatSession>): ChatSession {
  return {
    id: 1,
    email_id: null,
    anchor_type: 'general',
    anchor_id: null,
    backend_kind: 'ai-sdk',
    backend_model: 'claude-sonnet-4-6',
    backend_agent_page_id: null,
    title: null,
    archived: false,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...over
  }
}

function fakeMessage(id: number, sessionId = 10): ChatMessage {
  return {
    id,
    session_id: sessionId,
    role: id % 2 === 1 ? 'user' : 'assistant',
    content: `msg-${id}`,
    tokens_input: null,
    tokens_output: null,
    cost_usd: null,
    model: null,
    status: 'complete',
    error_message: null,
    metadata: null,
    thinking: null,
    ui_message_json: null,
    created_at: 1_700_000_000_000 + id,
    updated_at: 1_700_000_000_000 + id
  }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('useGeneralChat — adoptSession (ai-sdk eager general session)', () => {
  test('folds an out-of-band ai-sdk general session into state: active + messagesSessionId + sessions, no IPC', async () => {
    mockListGeneralSessions.mockResolvedValue([]) // a fresh account, no prior general sessions
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(mockListGeneralSessions).toHaveBeenCalled())
    expect(result.current.activeSessionId).toBeNull()

    const created = fakeSession({ id: 4242, backend_kind: 'ai-sdk' })
    act(() => {
      result.current.adoptSession(created)
    })

    expect(result.current.activeSessionId).toBe(4242)
    // 0-row session → messagesSessionId = id makes the AI SDK reload gate read "ready".
    expect(result.current.messagesSessionId).toBe(4242)
    expect(result.current.messages).toEqual([])
    expect(result.current.sessions.map((s) => s.id)).toContain(4242)
    // adoptSession runs NO IPC — the gateway persists the first turn itself.
    expect(mockNewSession).not.toHaveBeenCalled()
  })

  test('adopting a session already in the list does not duplicate it', async () => {
    const existing = fakeSession({ id: 9, backend_kind: 'ai-sdk' })
    mockListGeneralSessions.mockResolvedValue([existing])
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions.length).toBe(1))

    act(() => {
      result.current.adoptSession(existing)
    })
    expect(result.current.sessions.filter((s) => s.id === 9)).toHaveLength(1)
  })
})

describe('useGeneralChat — 读取失败', () => {
  test('已经切到别的对话后，前一个对话的读取失败不会报到当前对话上', async () => {
    mockListGeneralSessions.mockResolvedValue([fakeSession({ id: 10 }), fakeSession({ id: 20 })])
    let rejectFirst!: (err: Error) => void
    mockListMessages.mockImplementation((id) =>
      id === 10
        ? new Promise<ChatMessage[]>((_, reject) => (rejectFirst = reject))
        : Promise.resolve([fakeMessage(1, 20)])
    )
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(2))

    let first!: Promise<void>
    act(() => {
      first = result.current.selectSession(10)
    })
    await act(async () => {
      await result.current.selectSession(20)
    })
    await act(async () => {
      rejectFirst(new Error('offline'))
      await first
    })
    expect(result.current.activeSessionId).toBe(20)
    expect(result.current.error).toBeNull()
  })

  test('当前对话读取失败仍然报 E_LOAD', async () => {
    mockListGeneralSessions.mockResolvedValue([fakeSession({ id: 10 })])
    mockListMessages.mockRejectedValue(new Error('offline'))
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(1))
    await act(async () => {
      await result.current.selectSession(10)
    })
    expect(result.current.error?.code).toBe('E_LOAD')
  })
})

describe('useGeneralChat — 失败后重新加载', () => {
  test('切换对话失败：再 select 同一个 id 不会重发，retryLoad 会重新读取并清掉错误', async () => {
    mockListGeneralSessions.mockResolvedValue([fakeSession({ id: 10 })])
    mockListMessages.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(1))
    await act(async () => {
      await result.current.selectSession(10)
    })
    expect(result.current.error).toMatchObject({ code: 'E_LOAD', op: 'select' })
    expect(result.current.messagesSessionId).toBeNull()

    mockListMessages.mockResolvedValueOnce([fakeMessage(1, 10)])
    await act(async () => {
      await result.current.retryLoad?.()
    })
    expect(result.current.messagesSessionId).toBe(10)
    expect(result.current.messages.map((m) => m.id)).toEqual([1])
    expect(result.current.error).toBeNull()
    expect(result.current.retryingLoad).toBe(false)
  })

  test('重新加载又失败：保留错误并更新原因', async () => {
    mockListGeneralSessions.mockResolvedValue([fakeSession({ id: 10 })])
    mockListMessages.mockRejectedValueOnce(new Error('first'))
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(1))
    await act(async () => {
      await result.current.selectSession(10)
    })
    mockListMessages.mockRejectedValueOnce(new Error('second'))
    await act(async () => {
      await result.current.retryLoad?.()
    })
    expect(result.current.error?.message).toContain('second')
    expect(result.current.retryingLoad).toBe(false)
  })

  test('对话列表读取失败：retryLoad 重新读列表，再失败也会继续报错', async () => {
    mockListGeneralSessions.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.error?.op).toBe('list'))

    mockListGeneralSessions.mockRejectedValueOnce(new Error('still offline'))
    await act(async () => {
      await result.current.retryLoad?.()
    })
    expect(result.current.error?.message).toContain('still offline')

    mockListGeneralSessions.mockResolvedValueOnce([fakeSession({ id: 10 })])
    await act(async () => {
      await result.current.retryLoad?.()
    })
    expect(result.current.sessions.map((s) => s.id)).toEqual([10])
    expect(result.current.error).toBeNull()
  })

  test('加载更早消息失败：retryLoad 重新加载那一页', async () => {
    mockListGeneralSessions.mockResolvedValue([fakeSession({ id: 10 })])
    mockListMessages
      .mockResolvedValueOnce(
        Array.from({ length: INITIAL_MESSAGE_WINDOW }, (_, idx) => fakeMessage(idx + 51, 10))
      )
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([fakeMessage(50, 10)])
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(1))
    await act(async () => {
      await result.current.selectSession(10)
    })
    let loaded: boolean | undefined
    await act(async () => {
      loaded = await result.current.loadOlderMessages?.()
    })
    expect(loaded).toBe(false)
    expect(result.current.error?.op).toBe('older')
    await act(async () => {
      await result.current.retryLoad?.()
    })
    expect(result.current.messages[0]?.id).toBe(50)
    expect(result.current.error).toBeNull()
  })

  test('重新加载途中切到别的对话：结果不会落到新对话上，新对话也能自己重新加载', async () => {
    mockListGeneralSessions.mockResolvedValue([fakeSession({ id: 10 }), fakeSession({ id: 20 })])
    mockListMessages.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(2))
    await act(async () => {
      await result.current.selectSession(10)
    })
    let resolveRetry!: (rows: ChatMessage[]) => void
    mockListMessages.mockImplementationOnce(
      () => new Promise<ChatMessage[]>((resolve) => (resolveRetry = resolve))
    )
    let retry!: Promise<unknown> | undefined
    act(() => {
      retry = result.current.retryLoad?.()
    })
    expect(result.current.retryingLoad).toBe(true)
    mockListMessages.mockResolvedValueOnce([fakeMessage(1, 20)])
    await act(async () => {
      await result.current.selectSession(20)
    })
    expect(result.current.retryingLoad).toBe(false)
    await act(async () => {
      resolveRetry([fakeMessage(9, 10)])
      await retry
    })
    expect(result.current.messagesSessionId).toBe(20)
    expect(result.current.messages.map((m) => m.id)).toEqual([1])
  })
})

describe('useGeneralChat — tail-window pagination', () => {
  test('selectSession requests INITIAL_MESSAGE_WINDOW and sets hasOlderMessages from page size', async () => {
    const sFull = fakeSession({ id: 10 })
    const sShort = fakeSession({ id: 20 })
    mockListGeneralSessions.mockResolvedValue([sFull, sShort])
    mockListMessages.mockImplementation(async (id) =>
      id === 10
        ? Array.from({ length: INITIAL_MESSAGE_WINDOW }, (_, idx) => fakeMessage(idx + 51, 10))
        : [fakeMessage(1, 20), fakeMessage(2, 20)]
    )

    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(2))

    await act(async () => {
      await result.current.selectSession(10)
    })
    expect(mockListMessages).toHaveBeenCalledWith(10, { limit: INITIAL_MESSAGE_WINDOW })
    expect(result.current.messages).toHaveLength(INITIAL_MESSAGE_WINDOW)
    expect(result.current.hasOlderMessages).toBe(true)

    await act(async () => {
      await result.current.selectSession(20)
    })
    expect(mockListMessages).toHaveBeenCalledWith(20, { limit: INITIAL_MESSAGE_WINDOW })
    expect(result.current.messages.map((m) => m.id)).toEqual([1, 2])
    expect(result.current.hasOlderMessages).toBe(false)
  })

  test('loadOlderMessages requests beforeId=oldestId, prepends deduplicated rows, and clears hasOlderMessages on partial page', async () => {
    const s1 = fakeSession({ id: 10 })
    mockListGeneralSessions.mockResolvedValue([s1])
    const tailRows = Array.from({ length: INITIAL_MESSAGE_WINDOW }, (_, idx) =>
      fakeMessage(idx + 51, 10)
    )
    const olderRows = [fakeMessage(48, 10), fakeMessage(49, 10), fakeMessage(50, 10), fakeMessage(51, 10)]
    mockListMessages.mockResolvedValueOnce(tailRows).mockResolvedValueOnce(olderRows)

    const { result } = renderHook(() => useGeneralChat())
    await waitFor(() => expect(result.current.sessions).toHaveLength(1))

    await act(async () => {
      await result.current.selectSession(10)
    })
    expect(result.current.hasOlderMessages).toBe(true)
    expect(result.current.messages[0]?.id).toBe(51)

    await act(async () => {
      await result.current.loadOlderMessages?.()
    })

    expect(mockListMessages).toHaveBeenNthCalledWith(2, 10, {
      limit: INITIAL_MESSAGE_WINDOW,
      beforeId: 51
    })
    expect(result.current.messages).toHaveLength(INITIAL_MESSAGE_WINDOW + 3)
    expect(result.current.messages.slice(0, 5).map((m) => m.id)).toEqual([48, 49, 50, 51, 52])
    expect(result.current.hasOlderMessages).toBe(false)
    expect(result.current.loadingOlderMessages).toBe(false)
  })
})
