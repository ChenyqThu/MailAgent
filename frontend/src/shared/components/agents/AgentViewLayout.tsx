// redesign — MailAgent general-agent VIEW shell (renders at /sessions). Two-pane: LEFT =
// AgentThreadList (session history, collapsible), RIGHT = one ChatTabHost (the live general-agent
// thread; ai-sdk gateway with a legacy degrade fallback).
//
// 09-02 对话域拆分 — 「AI｜群聊」分段没有了：群聊升一级域（`/groups` + GroupsLayout），
// 本组件只剩主 agent 会话这一半；一个会话 = 一个顶栏标签：
//   - 点左列某行 / 「新会话」= 开（或激活）一个 chat 标签（active-chat 的 openChatTab /
//     openNewChatTab；⌘O 与原生菜单走同一个入口）；没停在任何标签上时是一张新对话，发出第一条
//     才有标签；
//   - 详情区**单挂载**：ChatTabHost 按 `useActiveChat().mountKey` keyed，切标签 = 重挂
//     （标签框架红线：不做多实例常驻；切走的在途 run 由 useBackgroundChatRun 兜底）；
//   - 会话引擎 useGeneralChat 住在宿主实例内（团队页 TeamChatHost 同款），不再是本层的共享态。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { ChatSession, ChatSessionListItem } from '@shared/api/types'
import type { ComposerDraftBridgeProps } from '@shared/assistant/components/ComposerDraftBridge'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useKeymapAction } from '@shared/hooks/useKeymapShortcut'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { useGeneralChat, type UseGeneralChatReturn } from '@shared/hooks/useGeneralChat'
import { useSidePanelPlacement } from '@shared/hooks/useSidePanelPlacement'
import { cn } from '@shared/lib/cn'
import { toastInfo, toastSuccess } from '@shared/state/toast'
import { deferCommit, offerUndo, useDeferredHidden } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import { listStatusOf } from '@shared/lib/listStatus'
import { qk } from '@shared/lib/queryKeys'
import {
  CHAT_SESSION_HIDE_SCOPE,
  adoptChatSession,
  openChatTab,
  openNewChatTab,
  readChatTabDraft,
  saveChatTabDraft,
  syncChatTabDraft,
  useActiveChat
} from '@shared/state/active-chat'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { useDomainCollapsed, useNavShell } from '@shared/state/nav-shell'
import { MIN_BROWSER_SIDEBAR_WIDTH, useManagedBrowserUi } from '@shared/state/managed-browser-ui'
import { canOpenDetachedWindow } from '@shared/state/detached-mode'
import { selectActiveTab, useTabWorkspace } from '@shared/state/tab-workspace'
import {
  closeObjectTab,
  getObjectTab,
  openBrowserTab,
  setObjectTabTitle
} from '@shared/state/tab-workspace-bridge'
import { ManagedBrowserPane } from '@shared/components/browser/ManagedBrowserPane'
import { ChatPanelBoundary } from '@shared/components/chat/ChatPanelBoundary'
import { InspectorProvider } from '@shared/assistant/inspector/InspectorProvider'
import { SessionInspectorPane } from '@shared/assistant/inspector/SessionInspectorPane'
import { INSPECTOR_PREVIEW_WIDTH, INSPECTOR_WIDTH } from '@shared/assistant/inspector/inspectorSize'
import { useSessionInspector } from '@shared/assistant/inspector/inspectorContext'
import { formatSessionTranscriptMarkdown } from '@shared/assistant/formatSessionMarkdown'

import { AgentThreadList } from './AgentThreadList'
import { AgentChatHeaderBar } from './AgentChatHeaderBar'
import { AgentConversation } from './AgentConversation'
import { useNarrow, useReportConfig } from './hooks'
import { titleOf } from './sessionTitle'

const ALL_SESSIONS_KEY = [...qk.chat.allSessions(), 'interactive'] as const
/** 不在列表里的会话（Agent 运行记录等）按 id 单独读的那一份。 */
const sessionKey = (id: number | null): readonly unknown[] => ['chat', 'session', id]

/** 对话列至少留这么宽，不够时右边的面板浮起来。 */
const CHAT_MIN_WIDTH = 420

/** 提示里的标题最多留 30 个字。 */
const shortTitle = (title: string): string =>
  title.length > 30 ? `${title.slice(0, 30)}…` : title

/** 会话行上的一次改动：先改缓存，再写服务端。 */
interface SessionWrite {
  id: number
  patch: Partial<Pick<ChatSession, 'title' | 'archived' | 'pinned_at' | 'starred'>>
  write: () => Promise<unknown>
  /** 有它就在成功后给「撤销」。 */
  undo?: { title: string; write: () => Promise<unknown> }
  onRollback?: () => void
}

export function AgentViewLayout(): React.ReactElement {
  const mountKey = useActiveChat((s) => s.mountKey)
  const modalVisible = useAIChatPanel((s) => s.visible)
  // 工作区放得下才自动展开：浮着的会盖住正在看的对话，留给用户自己打开。
  const [inspectorFits, setInspectorFits] = useState(false)
  return (
    <InspectorProvider
      sessionKey={String(mountKey ?? 'none')}
      shortcutEnabled={!modalVisible}
      autoOpenWhenPopulated={inspectorFits}
    >
      <AgentViewLayoutInner onInspectorFitsChange={setInspectorFits} />
    </InspectorProvider>
  )
}

function AgentViewLayoutInner({
  onInspectorFitsChange
}: {
  onInspectorFitsChange: (fits: boolean) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const narrow = useNarrow()
  const inspector = useSessionInspector()
  // 会话列 = 对话域的「二级栏」（registry second:'page'）：折叠读 nav-shell store（09-01 侧栏批，
  // 按域一份）。窄窗（<780）单栏由 useNarrow 自治，列是整页，不藏。
  const navHidden = useDomainCollapsed('chats')
  // Narrow single-pane back-stack: the list and the conversation alternate (a row tap / "New" pushes
  // the conversation; the back arrow returns to the list).
  const [mobileDetail, setMobileDetail] = useState(false)
  const activeChatTargetId = useActiveChat((s) => s.activeChatTargetId)
  const mountKey = useActiveChat((s) => s.mountKey)

  const activeTabKind = useTabWorkspace((s) => selectActiveTab(s)?.kind ?? null)
  const sidebarOpen = useManagedBrowserUi((s) => s.sidebarOpen)
  const sidebarWidth = useManagedBrowserUi((s) => s.sidebarWidth)
  const toggleBrowserSidebar = useManagedBrowserUi((s) => s.toggleSidebar)
  const closeBrowserSidebar = useManagedBrowserUi((s) => s.closeSidebar)
  const setBrowserSidebarWidth = useManagedBrowserUi((s) => s.setSidebarWidth)
  const cuActivity = useManagedBrowserUi((s) => s.activity)
  const effectiveSidebarOpen = sidebarOpen && activeTabKind !== 'browser'
  const browserActive = cuActivity.active && cuActivity.surface === 'browser'

  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanupRef.current?.(), [])
  const chatPanelRef = useRef<HTMLDivElement>(null)
  const workAreaRef = useRef<HTMLDivElement>(null)

  // 浏览器和工作区各自看剩下的宽度够不够：不够就浮在对话上，从操作条下面开始，开关始终点得到。
  const { floating: browserFloating } = useSidePanelPlacement(workAreaRef, !narrow, {
    width: MIN_BROWSER_SIDEBAR_WIDTH,
    minContent: CHAT_MIN_WIDTH
  })
  const inspectorOpen = Boolean(inspector?.open)
  const { floating: inspectorFloating } = useSidePanelPlacement(chatPanelRef, !narrow, {
    width: inspector?.previewArtifactId != null ? INSPECTOR_PREVIEW_WIDTH : INSPECTOR_WIDTH,
    minContent: CHAT_MIN_WIDTH
  })
  useEffect(() => {
    onInspectorFitsChange(!narrow && !inspectorFloating)
  }, [narrow, inspectorFloating, onInspectorFitsChange])

  // 网页是原生视图，永远画在最上面：两个都浮着时后打开的留下，另一个收起。
  useEffect(() => {
    if (inspectorOpen && browserFloating) closeBrowserSidebar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorOpen])
  const handleToggleBrowser = (): void => {
    if (!sidebarOpen && browserFloating) inspector?.setOpen(false)
    toggleBrowserSidebar()
  }

  const startResizeDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      e.preventDefault()
      dragCleanupRef.current?.()
      const onMove = (moveEvt: PointerEvent): void => {
        setBrowserSidebarWidth(window.innerWidth - moveEvt.clientX)
      }
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        dragCleanupRef.current = null
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      dragCleanupRef.current = onUp
    },
    [setBrowserSidebarWidth]
  )

  const handleOpenConnectors = useCallback((): void => {
    void navigate({
      to: '/settings',
      search: { tab: 'connectors', item: 'connector:browser_use' }
    })
  }, [navigate])

  const handlePopOutBrowserTab = useCallback((): void => {
    closeBrowserSidebar()
    openBrowserTab()
  }, [closeBrowserSidebar])

  // Phase 9 — UNIFIED history (email + general) for the left list, from listAllSessions (same query key
  // as ChatsTab → shared cache). Each row carries its own title (email subject / first user message).
  const sessionsQ = useQuery({
    queryKey: ALL_SESSIONS_KEY,
    // dogfood-3 — include archived sessions so the left list can render the bottom "归档" group
    // (active vs archived are split client-side in AgentThreadList).
    queryFn: () => mailApi.chat.listAllSessions({ includeArchived: true, origin: 'interactive' }),
    staleTime: 10_000
  })
  // 撤销窗口里待删除的对话先不显示。只靠改缓存不够：窗口内任何一次重拉都会让它重新出现。
  const pendingDelete = useDeferredHidden(CHAT_SESSION_HIDE_SCOPE)
  const items = useMemo(() => {
    const all = sessionsQ.data ?? []
    return pendingDelete.size === 0 ? all : all.filter((s) => !pendingDelete.has(String(s.id)))
  }, [sessionsQ.data, pendingDelete])
  const invalidateSessions = useCallback((): void => {
    void qc.invalidateQueries({ queryKey: ALL_SESSIONS_KEY })
  }, [qc])

  // assistant-modal P6 — consume a fullscreen-jump request: the floating modal（and the peek list /
  // notification deeplink / run-history jump）parked a session id (requestOpenAgentSession) then
  // navigated here; open its tab so the agent view lands on that exact chat.
  const pendingAgentSessionId = useAIChatPanel((s) => s.pendingAgentSessionId)
  const consumeOpenAgentSession = useAIChatPanel((s) => s.consumeOpenAgentSession)
  useEffect(() => {
    if (pendingAgentSessionId == null) return
    openChatTab(pendingAgentSessionId)
    consumeOpenAgentSession()
  }, [pendingAgentSessionId, consumeOpenAgentSession])

  // dock 的历史菜单递来的「查看已归档」：把列表露出来，由 AgentThreadList 展开那一组。
  const revealArchived = useAIChatPanel((s) => s.pendingArchivedSessions)
  const consumeArchivedSessions = useAIChatPanel((s) => s.consumeArchivedSessions)
  useEffect(() => {
    if (!revealArchived) return
    useNavShell.getState().setCollapsed('chats', false)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMobileDetail(false)
  }, [revealArchived])

  const activeSessionId =
    activeChatTargetId !== null && activeChatTargetId > 0 ? activeChatTargetId : null
  const listedHeaderSession =
    activeSessionId != null ? (items.find((s) => s.id === activeSessionId) ?? null) : null
  const directHeaderSessionQ = useQuery({
    queryKey: sessionKey(activeSessionId),
    queryFn: () => mailApi.chat.getSession(activeSessionId as number),
    enabled: activeSessionId != null && listedHeaderSession == null,
    staleTime: 10_000
  })
  const activeHeaderSession = listedHeaderSession ?? directHeaderSessionQ.data ?? null
  const activeHeaderTitle = activeHeaderSession !== null ? titleOf(activeHeaderSession, t) : null

  const { agents } = useReportConfig()
  const agentNames = useMemo(
    () => Object.fromEntries(agents.map((a) => [a.id, a.title || a.id])),
    [agents]
  )

  const { mutate: writeSession } = useOptimisticMutation<unknown, SessionWrite>({
    mutationFn: ({ write }) => write(),
    optimistic: ({ id, patch }) => [
      patchCache<ChatSessionListItem[]>(
        ALL_SESSIONS_KEY,
        (rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
        { exact: true }
      ),
      patchCache<ChatSession | null>(
        sessionKey(id),
        (row) => (row === null ? null : { ...row, ...patch }),
        { exact: true }
      )
    ],
    errorTitle: t('agentView.actionFail'),
    onSuccess: (_data, { undo: reverse }, { undo }) => {
      if (reverse !== undefined) {
        offerUndo({ title: reverse.title, undo: () => undo(reverse.write) })
      }
    },
    onError: (_err, { onRollback }) => onRollback?.()
  })

  const handleNewSession = useCallback((): void => {
    openNewChatTab()
    if (narrow) setMobileDetail(true)
  }, [narrow])
  const modalVisible = useAIChatPanel((s) => s.visible)
  useKeymapAction('chatNew', handleNewSession, { enabled: !modalVisible, allowInEditable: true })

  const handleDeleteSession = useCallback(
    (id: number): void => {
      const item = items.find((s) => s.id === id)
      const title =
        item !== undefined
          ? titleOf(item, t)
          : ((id === activeSessionId ? activeHeaderTitle : null) ?? t('sessions.untitled'))
      const wasActive = useActiveChat.getState().activeChatTargetId === id
      // 标签先收（指着已删行的标签重启后是死标签；激活的那张被关 → 宿主随 key 卸载）。
      closeObjectTab('chat', id)
      // 服务端删除会连带清空消息、没有反向接口 → 延迟提交：撤销窗口结束才真正发请求。
      deferCommit({
        title: t('agentView.deleted', {
          title: shortTitle(title)
        }),
        hide: { scope: CHAT_SESSION_HIDE_SCOPE, ids: [id] },
        commit: async () => {
          await mailApi.chat.deleteSession(id)
          // 等列表重拉完再放开隐藏，否则旧缓存里的那一行会闪回来一下。
          await qc.invalidateQueries({ queryKey: ALL_SESSIONS_KEY })
        },
        undo: () => {
          if (wasActive) openChatTab(id, title)
        },
        onError: (error) => toastFailure({ title: t('agentView.deleteFailed'), error, t })
      })
    },
    [activeHeaderTitle, activeSessionId, items, mailApi.chat, qc, t]
  )

  const handleRenameSession = useCallback(
    (id: number, title: string): void => {
      // 标签标题跟着立刻变；没保存上时，只在标签还停在这次的名字上才改回去。
      const before = getObjectTab('chat', id)?.title
      setObjectTabTitle('chat', id, title)
      writeSession({
        id,
        patch: { title },
        write: () => mailApi.chat.updateSessionTitle(id, title),
        onRollback: () => {
          if (before != null && getObjectTab('chat', id)?.title === title) {
            setObjectTabTitle('chat', id, before)
          }
        }
      })
    },
    [mailApi.chat, writeSession]
  )

  const handleArchiveSession = useCallback(
    (id: number): void => {
      const item = items.find((s) => s.id === id)
      const title =
        item !== undefined
          ? titleOf(item, t)
          : ((id === activeSessionId ? activeHeaderTitle : null) ?? t('sessions.untitled'))
      writeSession({
        id,
        patch: { archived: true },
        write: () => mailApi.chat.updateSessionArchived(id, true),
        undo: {
          title: t('agentView.archived', { title: shortTitle(title) }),
          write: () => mailApi.chat.updateSessionArchived(id, false)
        }
      })
    },
    [activeHeaderTitle, activeSessionId, items, mailApi.chat, t, writeSession]
  )

  const handleRestoreSession = useCallback(
    (id: number): void => {
      writeSession({
        id,
        patch: { archived: false },
        write: () => mailApi.chat.updateSessionArchived(id, false)
      })
    },
    [mailApi.chat, writeSession]
  )

  const handlePinSession = useCallback(
    (id: number, pinned: boolean): void => {
      writeSession({
        id,
        patch: { pinned_at: pinned ? Date.now() : null },
        write: () => mailApi.chat.updateSessionPinned(id, pinned)
      })
    },
    [mailApi.chat, writeSession]
  )

  const handleStarSession = useCallback(
    (id: number, starred: boolean): void => {
      writeSession({
        id,
        patch: { starred },
        write: () => mailApi.chat.updateSessionStarred(id, starred)
      })
    },
    [mailApi.chat, writeSession]
  )

  const handleShareActive = useCallback((): void => {
    if (activeSessionId == null || !navigator.clipboard?.writeText) return
    void mailApi.chat
      .listMessages(activeSessionId)
      .then((rows) => {
        if (rows.length === 0) {
          toastInfo(t('agentView.shareEmpty'))
          return
        }
        const md = formatSessionTranscriptMarkdown(activeHeaderTitle ?? t('chat.tabs.newChat'), rows)
        return navigator.clipboard.writeText(md).then(() => {
          toastSuccess(t('agentView.shareCopied'))
        })
      })
      .catch((error: unknown) => toastFailure({ title: t('agentView.shareFailed'), error, t }))
  }, [activeHeaderTitle, activeSessionId, mailApi.chat, t])

  const list = (
    <AgentThreadList
      items={items}
      status={listStatusOf(sessionsQ)}
      error={sessionsQ.error}
      onRetry={() => void sessionsQ.refetch()}
      // 临时负 id 还不是列表里的行，高亮只认真 id。
      activeSessionId={activeSessionId}
      onSelect={(id) => {
        const item = items.find((s) => s.id === id)
        openChatTab(id, item === undefined ? undefined : titleOf(item, t))
        if (narrow) setMobileDetail(true)
      }}
      onNew={handleNewSession}
      onDelete={handleDeleteSession}
      onRename={handleRenameSession}
      onArchive={handleArchiveSession}
      onRestore={handleRestoreSession}
      onPin={handlePinSession}
      onStar={handleStarSession}
      agentNames={agentNames}
      fluid={narrow}
      navHidden={navHidden}
      revealArchived={revealArchived}
      onArchivedRevealed={consumeArchivedSessions}
    />
  )

  // mountKey === null = 已经离开 AI 对话、本页还没卸载的那一帧。
  const conversation =
    mountKey === null ? null : (
      <ChatTabHost
        key={mountKey}
        targetId={mountKey}
        items={items}
        sessionsReady={sessionsQ.isSuccess}
        invalidateSessions={invalidateSessions}
        onNewChat={handleNewSession}
      />
    )

  // 独立窗口按邮件装载，别的对话没有可以带过去的东西。
  const popoutEmailId =
    activeHeaderSession?.anchor_type === 'email' && canOpenDetachedWindow()
      ? activeHeaderSession.email_id
      : null
  const onActive = (run: (id: number) => void) => (): void => {
    if (activeSessionId != null) run(activeSessionId)
  }
  const headerProps = {
    sessionId: activeSessionId,
    sessionTitle: activeHeaderTitle,
    agentName: activeHeaderSession?.agent_id
      ? (agentNames[activeHeaderSession.agent_id] ?? t('common.unknownAgent'))
      : null,
    isPinned: activeHeaderSession?.pinned_at != null,
    isStarred: Boolean(activeHeaderSession?.starred),
    isArchived: Boolean(activeHeaderSession?.archived),
    browserActive,
    panelRef: chatPanelRef,
    onNew: handleNewSession,
    onShare: handleShareActive,
    ...(popoutEmailId == null
      ? {}
      : { onPopout: onActive((id) => mailApi.chat.openPopout(popoutEmailId, id)) }),
    onTogglePin: onActive((id) => handlePinSession(id, activeHeaderSession?.pinned_at == null)),
    onToggleStar: onActive((id) => handleStarSession(id, !activeHeaderSession?.starred)),
    onRename: (title: string) => onActive((id) => handleRenameSession(id, title))(),
    onArchive: onActive(handleArchiveSession),
    onRestore: onActive(handleRestoreSession),
    onDelete: onActive(handleDeleteSession)
  }

  if (narrow) {
    return mobileDetail ? (
      // tabIndex：点在对话正文上也让焦点落进这里，操作条的单键才有作用范围。
      <div
        ref={chatPanelRef}
        tabIndex={-1}
        className="relative flex h-full w-full flex-col outline-none"
      >
        <AgentChatHeaderBar
          {...headerProps}
          browserOpen={false}
          narrow
          onBack={() => setMobileDetail(false)}
          onToggleBrowser={() => openBrowserTab()}
        />
        <div className="flex min-h-0 flex-1 flex-col">{conversation}</div>
        <SessionInspectorPane presentation="overlay" overlayClassName="top-11" />
      </div>
    ) : (
      <div className="h-full w-full">{list}</div>
    )
  }

  return (
    <div className="flex h-full min-h-0">
      {list}
      <div className="relative flex min-w-0 flex-1">
        <div ref={workAreaRef} className="relative flex min-w-0 flex-1">
          <div
            ref={chatPanelRef}
            tabIndex={-1}
            className="flex min-w-0 flex-1 flex-col outline-none"
          >
            <AgentChatHeaderBar
              {...headerProps}
              browserOpen={effectiveSidebarOpen}
              onToggleBrowser={handleToggleBrowser}
            />
            <div className="flex min-h-0 flex-1 flex-col">{conversation}</div>
          </div>
          <SessionInspectorPane
            presentation={inspectorFloating ? 'overlay' : 'push'}
            overlayClassName="top-11"
          />
        </div>
        {effectiveSidebarOpen && (
          <aside
            aria-label={t('browserPane.title')}
            data-floating={browserFloating || undefined}
            style={{
              width: sidebarWidth,
              maxWidth: `calc(100% - ${browserFloating ? 48 : CHAT_MIN_WIDTH}px)`
            }}
            className={cn(
              'flex min-h-0 shrink-0 flex-col border-l border-[var(--hairline)]',
              browserFloating
                ? 'absolute bottom-0 right-0 top-11 z-30 bg-ink-1 [box-shadow:var(--pop-shadow)]'
                : 'relative'
            )}
          >
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('browserPane.title')}
              onPointerDown={startResizeDrag}
              className="absolute inset-y-0 -left-1 z-10 w-1 cursor-col-resize transition-colors duration-fast hover:bg-coral/40"
            />
            <ManagedBrowserPane
              mode="sidebar"
              onClose={closeBrowserSidebar}
              onPopOutTab={handlePopOutBrowserTab}
              onOpenConnectors={handleOpenConnectors}
            />
          </aside>
        )}
      </div>
    </div>
  )
}

/** 停笔多久后把输入框里的字写进标签。 */
const DRAFT_SAVE_DELAY_MS = 400

/** 一张 chat 标签的宿主：会话引擎 + 换锚 + 标题回填 + 草稿快照 + 「会话不存在」空态。
 *  宿主按 mountKey keyed，`targetId` 视为 mount 常量（真 id > 0 = 既有会话；负 = 新会话）。 */
function ChatTabHost({
  targetId,
  items,
  sessionsReady,
  invalidateSessions,
  onNewChat
}: {
  targetId: number
  items: ChatSessionListItem[]
  sessionsReady: boolean
  invalidateSessions: () => void
  onNewChat: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const chat = useGeneralChat()

  // 既有会话：挂载即一次性 select（对同 id no-op，effect 幂等）。临时负 id = 新会话，引擎的
  // activeSessionId 保持 null，首发经 onEnsureSession 懒建。
  const selectSession = chat.selectSession
  useEffect(() => {
    if (targetId > 0) void selectSession(targetId)
  }, [targetId, selectSession])

  // 本标签当前指着的会话（首发换锚后是真 id）—— 卸载时写草稿快照用，读 ref 不读 prop。
  const tabTargetRef = useRef(targetId)

  // 首发换锚：把引擎的 adoptSession 包一层，同步调 adoptChatSession。它在 ensureSession 的
  // `.then(adopt)` 里被调，宿主已被切走（卸载）时也照样换锚 —— 用 effect 盯 activeSessionId
  // 的写法在那种时序下会漏掉，标签就永远停在临时 id。
  const chatAdoptSession = chat.adoptSession
  const adoptSession = useCallback(
    (session: ChatSession): void => {
      chatAdoptSession(session)
      if (targetId < 0) {
        adoptChatSession(targetId, session.id)
        tabTargetRef.current = session.id
      }
    },
    [chatAdoptSession, targetId]
  )
  const chatForTab: UseGeneralChatReturn = { ...chat, adoptSession }

  // A new general session created via send / adoptSession grows useGeneralChat.sessions — mirror it
  // into the unified list so the fresh chat shows up promptly (message_count freshness rides staleTime).
  useEffect(() => {
    invalidateSessions()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.sessions])

  // The active session's unified item (anchor_type / email_id / backend_kind) drives the conversation's
  // runtime + context routing (email vs general). null for a brand-new chat → general default.
  const sid = chat.activeSessionId
  const listedActiveItem = items.find((s) => s.id === sid) ?? null
  const directSessionQ = useQuery({
    queryKey: sessionKey(sid),
    queryFn: () => mailApi.chat.getSession(sid as number),
    enabled: sid != null && listedActiveItem == null,
    staleTime: 10_000
  })
  // Agent-run records are intentionally absent from the interactive sidebar, but a run-history jump
  // still needs the exact row metadata so AgentConversation enters locked record mode.
  const activeItem = listedActiveItem ?? directSessionQ.data ?? null
  // 重启恢复 / 在别处删除：标签指着的会话已不存在（列表里没有、按 id 直取也是 null）→ 空态并
  // 允许关标签；不静默移除，免得用户困惑「标签哪去了」。
  const missing =
    targetId > 0 &&
    sid === targetId &&
    sessionsReady &&
    listedActiveItem === null &&
    directSessionQ.isSuccess &&
    directSessionQ.data === null

  // 标签标题随会话标题（手动改名 / 自动标题 / 首条用户消息）。「未命名」兜底不写：标签条对空
  // 标题自有 i18n 兜底，写死一份会在切语言后过时。
  const title = activeItem === null ? null : titleOf(activeItem, t)
  useEffect(() => {
    if (sid == null || title === null || title === t('sessions.untitled')) return
    setObjectTabTitle('chat', sid, title)
  }, [sid, title, t])

  // 草稿快照：挂载时从标签读一次初值；输入框文本经 ComposerDraftBridge 同步进 ref。有字和没字之间
  // 一变就写，标签跟着锁定或解锁；其余等停笔再写（updateTab 每次落 localStorage），卸载时补一次。
  const [initialDraft] = useState(() => readChatTabDraft(targetId))
  const draftTextRef = useRef(initialDraft)
  const draftTimerRef = useRef<number | undefined>(undefined)
  const composerDraft = useMemo<ComposerDraftBridgeProps>(
    () => ({
      restore: () => draftTextRef.current,
      onChange: (text) => {
        const flipped = (text.trim() === '') !== (draftTextRef.current.trim() === '')
        draftTextRef.current = text
        window.clearTimeout(draftTimerRef.current)
        const sync = (): void => syncChatTabDraft(tabTargetRef.current, draftTextRef.current)
        if (flipped) sync()
        else draftTimerRef.current = window.setTimeout(sync, DRAFT_SAVE_DELAY_MS)
      }
    }),
    []
  )
  useEffect(
    () => (): void => {
      window.clearTimeout(draftTimerRef.current)
      saveChatTabDraft(tabTargetRef.current, draftTextRef.current)
    },
    []
  )

  // 只挡打开既有会话、从没读到过它的情形：新对话首发后列表还没刷新时绝不能把正在输出的正文换掉。
  if (
    targetId > 0 &&
    sid === targetId &&
    listedActiveItem === null &&
    directSessionQ.isError &&
    directSessionQ.data === undefined
  ) {
    return (
      <QueryErrorState
        fill
        title={t('agentView.messagesLoadFailed')}
        error={directSessionQ.error}
        retrying={directSessionQ.isFetching}
        onRetry={() => void directSessionQ.refetch()}
      />
    )
  }

  if (missing) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="text-aux text-ink-fg-2">{t('chat.tabs.missing')}</div>
        <button
          type="button"
          onClick={() => closeObjectTab('chat', targetId)}
          className="rounded-md border border-ink-border bg-ink-2 px-3 py-1.5 text-aux font-medium text-ink-fg transition-colors duration-fast hover:bg-ink-3"
        >
          {t('tabs.close')}
        </button>
      </div>
    )
  }

  // The welcome heading + quick-action chips live INSIDE AgentThread (heading at the viewport top,
  // chips below the centered composer), so AgentConversation owns the empty state.
  // P2-9 — local boundary: the list stays interactive when the conversation crashes, and picking
  // another session auto-clears the held error via resetKeys.
  return (
    <ChatPanelBoundary resetKeys={[chat.activeSessionId]}>
      <AgentConversation
        chat={chatForTab}
        activeItem={activeItem}
        composerDraft={composerDraft}
        onNewChat={onNewChat}
      />
    </ChatPanelBoundary>
  )
}
