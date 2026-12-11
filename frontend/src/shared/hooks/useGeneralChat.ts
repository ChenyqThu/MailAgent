// P3 (task 06-18-custom-ai-harness-agent Phase 3) — General Agent session hook.
//
// This hook does not drive chat turns (the embedded AI SDK Gateway owns the live
// stream). It is the session facade shared by AgentViewLayout / AgentConversation /
// AssistantChatModal / PopoutShell:
//
//   - anchor_type='general' session list (chat.listGeneralSessions)
//   - message history loading (reload seed + D6 read-only legacy rendering)
//   - selectSession / newSession / adoptSession + navEpoch
//     (the AI SDK runtime keys on navEpoch so "new chat" / "switch session"
//     remount the thread)

import { useCallback, useEffect, useRef, useState } from 'react'

import { useMailApi } from './useMailApi'
import { errorMessage } from '@shared/lib/ipcErrors'
import type { ChatMessage, ChatSession } from '../api/types'

export const INITIAL_MESSAGE_WINDOW = 50

/** 哪一步读取失败了 —— retryLoad 据此重做同一步。 */
export type ChatLoadOp = 'list' | 'select' | 'reload' | 'older'

export interface ChatError {
  code: string
  message: string
  op?: ChatLoadOp
  /** 原始错误，界面用 describeError 从它取原因和「复制详情」。 */
  cause?: unknown
}

/** 0813 dogfood 轮 4（在对话中跟进「运行完回到默认首页」的病根）—— 用服务端列表替换本地 sessions 时，
 *  **绝不驱逐当前活跃会话的那一行**。
 *
 *  `listGeneralSessions` 只返回 `anchor_type='general'`，而「在对话中跟进 / 事项对话」经 adoptSession
 *  收进来的是 **matter-anchored** 行 —— 它在这份服务端列表里**结构性缺席**。run 结束的
 *  `chat:turn-persisted` 广播会触发 refreshSessions，若在这里整表覆盖，活跃 matter 会话的行
 *  就地蒸发 → AgentConversation 的 `knownKind`（activeItem ?? chat.sessions 兜底）瞬间读不到 →
 *  `metadataPending` 翻真 → **runtime provider 被卸载**（正在收尾的线程连 UI 带
 *  TurnCompleteWatcher 一起消失：对话画面清空 = 「回到默认 ai chat 首页」，标题生成的
 *  running→idle 边沿也永远不会到来）。保留活跃行（服务端已含则以服务端为准）即从根上拆掉
 *  这个竞态；非活跃的 matter 行照旧不进 general 列表（它们的宿主是历史下拉/事项页）。 */
function mergeKeepingActive(
  current: ChatSession[],
  fresh: ChatSession[],
  activeId: number | null
): ChatSession[] {
  if (activeId == null || fresh.some((s) => s.id === activeId)) return fresh
  const active = current.find((s) => s.id === activeId)
  return active ? [active, ...fresh] : fresh
}

export interface UseGeneralChatReturn {
  messages: ChatMessage[]
  error: ChatError | null
  activeSessionId: number | null
  /** The session id `messages` currently reflect (set only after a load lands). Guards the AI SDK
   *  reload race: activeSessionId flips on select BEFORE refresh reloads, so the MailAgent view defers
   *  the runtime mount until messagesSessionId === activeSessionId. */
  messagesSessionId: number | null
  /** Monotonic thread-reset epoch — bumps on newSession / selectSession, NOT on
   *  the first-send adoptSession. The AI SDK agent view keys its runtime on this so "new chat" / "switch
   *  session" remount the thread (clearing / reloading it), while a brand-new chat getting its real id on
   *  the FIRST send does NOT remount mid-stream. */
  navEpoch: number
  /** All general sessions, newest-first (history list). */
  sessions: ChatSession[]
  clearError: () => void
  newSession: () => void
  selectSession: (sessionId: number) => Promise<void>
  /** Adopt an ai-sdk session created out-of-band (the MailAgent view's onEnsureSession) into the hook
   *  state — insert it, make it active, empty messages, point messagesSessionId at it. No IPC/refresh
   *  (the row is freshly created + empty; the gateway dual-write persists turns; a later refreshSessions
   *  reconciles). */
  adoptSession: (session: ChatSession) => void
  /** Re-pull the general sessions list (after delete / external change). */
  refreshSessions: () => Promise<void>
  /** S6 W2 — re-load the ACTIVE session's messages from ai_chat.db (no session switch). The record view
   *  calls it after an in-record /decide (or on the chat:session-updated broadcast) so the resumed turn's
   *  rows reach the read-only thread — selectSession no-ops for the same id, so this is the way to re-seed
   *  WITHOUT a nav. Resolves true only when the rows landed on the conversation still being shown. */
  reloadActiveSession: () => Promise<boolean>
  hasOlderMessages?: boolean
  loadingOlderMessages?: boolean
  /** Resolves true only when the page landed on the conversation still being shown. */
  loadOlderMessages?: () => Promise<boolean>
  /** Redo the read that produced `error` (see ChatLoadOp). selectSession is no substitute: it returns
   *  early for the conversation that is already active. Resolves true when message rows landed on the
   *  conversation still being shown. */
  retryLoad?: () => Promise<boolean>
  retryingLoad?: boolean
}

export function useGeneralChat(): UseGeneralChatReturn {
  const mailApi = useMailApi()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null)
  const [messagesSessionId, setMessagesSessionId] = useState<number | null>(null)
  const [hasOlderMessages, setHasOlderMessages] = useState(false)
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  const [error, setError] = useState<ChatError | null>(null)
  const [sessions, setSessions] = useState<ChatSession[]>([])
  // Reactive mirror of navGenerationRef for the AI SDK runtime key (see UseGeneralChatReturn.navEpoch).
  // A ref alone can't drive a React `key`; this state bumps in lock-step on every thread reset.
  const [navEpoch, setNavEpoch] = useState(0)
  // The navEpoch a retryLoad is running for, so a retry left behind never disables the button of the
  // conversation the user moved on to.
  const [retryEpoch, setRetryEpoch] = useState<number | null>(null)

  const mountedRef = useRef(true)
  const activeSessionRef = useRef<number | null>(null)
  const messagesRef = useRef<ChatMessage[]>([])
  const hasOlderRef = useRef(false)
  const loadingOlderRef = useRef(false)
  const errorRef = useRef<ChatError | null>(null)
  const retryEpochRef = useRef<number | null>(null)
  // Navigation generation — a listMessages/listGeneralSessions still in flight
  // for a session the user has left must not clobber the switched-to session.
  const navGenerationRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return (): void => {
      mountedRef.current = false
    }
  }, [])

  // Keep the active session ref in lock-step with state for async closures.
  useEffect(() => {
    activeSessionRef.current = activeSessionId
  }, [activeSessionId])

  useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  useEffect(() => {
    hasOlderRef.current = hasOlderMessages
  }, [hasOlderMessages])

  useEffect(() => {
    errorRef.current = error
  }, [error])

  const refresh = useCallback(
    async (sessionId: number, opts?: { limit?: number }): Promise<boolean> => {
      const gen = navGenerationRef.current
      const limit = opts?.limit ?? INITIAL_MESSAGE_WINDOW
      let fresh: ChatMessage[]
      try {
        fresh = await mailApi.chat.listMessages(sessionId, { limit })
      } catch (err) {
        // 已经切走或卸载：这次失败不属于现在显示的对话，不能把错误横幅挂上去。
        if (!mountedRef.current || gen !== navGenerationRef.current) return false
        throw err
      }
      if (!mountedRef.current || gen !== navGenerationRef.current) return false
      const hasMore = fresh.length >= limit
      messagesRef.current = fresh
      hasOlderRef.current = hasMore
      loadingOlderRef.current = false
      setMessagesSessionId(sessionId)
      setMessages(fresh)
      setHasOlderMessages(hasMore)
      setLoadingOlderMessages(false)
      // 对话列表的错误不归这里管：消息读到了不代表列表也读到了。
      setError((cur) => (cur !== null && cur.op !== 'list' ? null : cur))
      return true
    },
    [mailApi]
  )

  const refreshSessions = useCallback(async (): Promise<void> => {
    const gen = navGenerationRef.current
    try {
      const fresh = await mailApi.chat.listGeneralSessions()
      if (!mountedRef.current || gen !== navGenerationRef.current) return
      // 轮 4 —— 活跃会话的行必须存活（见 mergeKeepingActive 的注释：general-only 服务端列表
      // 会驱逐 adopt 进来的 matter 行，正是「跟进 run 结束回到默认首页」的病根）。
      setSessions((cur) => mergeKeepingActive(cur, fresh, activeSessionRef.current))
      setError((cur) => (cur?.op === 'list' ? null : cur))
    } catch {
      // History list is non-critical — swallow.
    }
  }, [mailApi])

  // --- initial load: general sessions list ONLY → default to a NEW empty chat -------------
  // ⌘O / ⌘J / clicking the MailAgent entry must open a FRESH chat, not resume the most recent
  // historical session. So we load the sessions list (history stays reachable via the left list /
  // title dropdown + it feeds per-session backend_kind routing) but DO NOT auto-select the latest one —
  // activeSessionId stays null (a brand-new chat). The activeSessionRef guard skips seeding the default
  // if a session was already selected out-of-band before this async settled.
  useEffect(() => {
    let cancelled = false
    void (async (): Promise<void> => {
      try {
        const fetched = await mailApi.chat.listGeneralSessions()
        if (cancelled || !mountedRef.current) return
        // 轮 4 —— 首次加载与 refreshSessions 同一条纪律：dock 一唤出就自动发送（在对话中跟进）时，
        // adoptSession 可能抢在这次异步落地之前，整表覆盖会驱逐刚 adopt 的 matter 行（流中途
        // 卸载 runtime，同款竞态的开场版）。
        setSessions((cur) => mergeKeepingActive(cur, fetched, activeSessionRef.current))
        if (activeSessionRef.current === null) {
          setActiveSessionId(null)
          messagesRef.current = []
          hasOlderRef.current = false
          loadingOlderRef.current = false
          setMessages([])
          setMessagesSessionId(null)
          setHasOlderMessages(false)
          setLoadingOlderMessages(false)
        }
      } catch (err) {
        // 已经选中了某个对话：它的正文由自己的读取负责，列表失败不该压到它头上。
        if (cancelled || activeSessionRef.current !== null) return
        setError({ code: 'E_LOAD', message: errorMessage(err), op: 'list', cause: err })
      }
    })()
    return (): void => {
      cancelled = true
    }
  }, [mailApi])

  // --- public actions ------------------------------------------------------

  const clearError = useCallback(() => setError(null), [])

  const newSession = useCallback(() => {
    setActiveSessionId(null)
    activeSessionRef.current = null
    messagesRef.current = []
    hasOlderRef.current = false
    loadingOlderRef.current = false
    setMessages([])
    setMessagesSessionId(null)
    setHasOlderMessages(false)
    setLoadingOlderMessages(false)
    setError(null)
    navGenerationRef.current += 1
    setNavEpoch((n) => n + 1)
  }, [])

  // Adopt an ai-sdk session created out-of-band (the MailAgent view's onEnsureSession). No IPC/refresh
  // — the row is freshly created + empty; the gateway dual-write persists turns; messagesSessionId = id
  // makes the reload gate read "ready" without a listMessages round-trip.
  const adoptSession = useCallback((session: ChatSession): void => {
    setSessions((cur) => (cur.some((s) => s.id === session.id) ? cur : [session, ...cur]))
    setActiveSessionId(session.id)
    activeSessionRef.current = session.id
    messagesRef.current = []
    hasOlderRef.current = false
    loadingOlderRef.current = false
    setMessages([])
    setMessagesSessionId(session.id)
    setHasOlderMessages(false)
    setLoadingOlderMessages(false)
    setError(null)
  }, [])

  const selectSession = useCallback(
    async (sessionId: number): Promise<void> => {
      if (sessionId === activeSessionRef.current) return
      navGenerationRef.current += 1
      setNavEpoch((n) => n + 1)
      hasOlderRef.current = false
      loadingOlderRef.current = false
      setHasOlderMessages(false)
      setLoadingOlderMessages(false)
      setError(null)
      setActiveSessionId(sessionId)
      activeSessionRef.current = sessionId
      try {
        await refresh(sessionId)
      } catch (err) {
        setError({ code: 'E_LOAD', message: errorMessage(err), op: 'select', cause: err })
      }
    },
    [refresh]
  )

  // S6 W2 — reload the active session's messages in place (no session switch, no navEpoch bump). The
  // record view uses it after an in-record /decide / on chat:session-updated to re-seed the read-only
  // thread with the resumed turn.
  const reloadActiveSession = useCallback(async (): Promise<boolean> => {
    const sid = activeSessionRef.current
    if (sid === null) return false
    try {
      const limit = Math.min(500, Math.max(INITIAL_MESSAGE_WINDOW, messagesRef.current.length + 2))
      return await refresh(sid, { limit })
    } catch (err) {
      setError({ code: 'E_LOAD', message: errorMessage(err), op: 'reload', cause: err })
      return false
    }
  }, [refresh])

  const loadOlderMessages = useCallback(async (): Promise<boolean> => {
    const sid = activeSessionRef.current
    if (
      sid === null ||
      loadingOlderRef.current ||
      !hasOlderRef.current ||
      messagesRef.current.length === 0
    ) {
      return false
    }
    const oldestId = messagesRef.current[0]?.id
    if (oldestId == null) return false
    const gen = navGenerationRef.current
    loadingOlderRef.current = true
    setLoadingOlderMessages(true)
    try {
      const older = await mailApi.chat.listMessages(sid, {
        limit: INITIAL_MESSAGE_WINDOW,
        beforeId: oldestId
      })
      if (
        !mountedRef.current ||
        gen !== navGenerationRef.current ||
        activeSessionRef.current !== sid
      ) {
        return false
      }
      const prev = messagesRef.current
      const prevSeen = new Set(prev.map((m) => m.id))
      const prevUniqueOlder = older.filter((m) => !prevSeen.has(m.id))
      if (prevUniqueOlder.length > 0) {
        messagesRef.current = [...prevUniqueOlder, ...prev]
      }
      setMessages((cur) => {
        const seen = new Set(cur.map((m) => m.id))
        const uniqueOlder = older.filter((m) => !seen.has(m.id))
        return uniqueOlder.length > 0 ? [...uniqueOlder, ...cur] : cur
      })
      const hasMore = older.length >= INITIAL_MESSAGE_WINDOW
      hasOlderRef.current = hasMore
      setHasOlderMessages(hasMore)
      setError((cur) => (cur?.op === 'older' ? null : cur))
      return true
    } catch (err) {
      if (
        !mountedRef.current ||
        gen !== navGenerationRef.current ||
        activeSessionRef.current !== sid
      ) {
        return false
      }
      setError({ code: 'E_LOAD', message: errorMessage(err), op: 'older', cause: err })
      return false
    } finally {
      if (
        mountedRef.current &&
        gen === navGenerationRef.current &&
        activeSessionRef.current === sid
      ) {
        loadingOlderRef.current = false
        setLoadingOlderMessages(false)
      }
    }
  }, [mailApi])

  const retryLoad = useCallback(async (): Promise<boolean> => {
    const op = errorRef.current?.op
    const epoch = navGenerationRef.current
    if (op === undefined || retryEpochRef.current === epoch) return false
    retryEpochRef.current = epoch
    setRetryEpoch(epoch)
    try {
      if (op === 'older') return await loadOlderMessages()
      if (op === 'list') {
        try {
          const fresh = await mailApi.chat.listGeneralSessions()
          if (!mountedRef.current || epoch !== navGenerationRef.current) return false
          setSessions((cur) => mergeKeepingActive(cur, fresh, activeSessionRef.current))
          setError((cur) => (cur?.op === 'list' ? null : cur))
        } catch (err) {
          if (!mountedRef.current || epoch !== navGenerationRef.current) return false
          setError({ code: 'E_LOAD', message: errorMessage(err), op: 'list', cause: err })
        }
        return false
      }
      return await reloadActiveSession()
    } finally {
      if (retryEpochRef.current === epoch) {
        retryEpochRef.current = null
        if (mountedRef.current) setRetryEpoch(null)
      }
    }
  }, [mailApi, loadOlderMessages, reloadActiveSession])

  return {
    messages,
    error,
    activeSessionId,
    messagesSessionId,
    navEpoch,
    sessions,
    clearError,
    newSession,
    selectSession,
    adoptSession,
    refreshSessions,
    reloadActiveSession,
    hasOlderMessages,
    loadingOlderMessages,
    loadOlderMessages,
    retryLoad,
    // navGenerationRef and navEpoch bump together, so this reads "a retry for what is on screen".
    retryingLoad: retryEpoch !== null && retryEpoch === navEpoch
  }
}
