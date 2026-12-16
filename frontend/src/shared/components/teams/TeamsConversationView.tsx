import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { List, useDynamicRowHeight, type ListImperativeAPI, type RowComponentProps } from 'react-window'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  AlignLeft,
  ArrowUp,
  Calendar,
  CheckCheck,
  Clock,
  Columns2,
  ExternalLink,
  FileText,
  Loader2,
  Maximize2,
  MessageSquareMore,
  PanelRight,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  Users
} from 'lucide-react'

import {
  getTeamsApi,
  type TeamsConversationDetailDto,
  type TeamsConversationSummaryDto,
  type TeamsMeetingContextResponse,
  type TeamsMessageDto,
  type TeamsMessageLayout,
  type TeamsOutboundItemDto,
  type TeamsOutboundListResponse,
  type TeamsSendMessageBody
} from '@shared/api/teams'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { openExternalUrl } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useCalendarFocus } from '@shared/state/calendar-focus'
import { resetFailedTeamsAvatarCache, useTeamsWorkspace } from '@shared/state/teams'
import {
  hideChatModal,
  startTeamsChatWithPrompt,
  useAIChatPanel
} from '@shared/state/ai-chat-panel'
import { toastSuccess } from '@shared/state/toast'

import { useTeamsStatus } from './hooks'
import { TeamsAiSidebar } from './TeamsAiSidebar'
import { TeamsAvatar } from './TeamsAvatar'
import { TeamsComposer } from './TeamsComposer'
import { TeamsMessageItem, TeamsSystemEventsGroup } from './TeamsMessageItem'
import {
  TeamsCreateMatterFromMessageDialog,
  TeamsLinkMessageToMatterDialog,
  type TeamsMatterActionTarget
} from './TeamsMessageMatterActions'
import { TeamsOutboundItem } from './TeamsOutboundItem'
import { TeamsTranscriptViewer } from './TeamsTranscriptViewer'
import {
  buildTeamsStreamRows,
  cleanTeamsHumanLabel,
  formatFreshnessSeconds,
  formatTeamsDayLabel,
  formatTeamsTimestamp,
  useOptionalNavigate,
  type TeamsStreamRow
} from './teamsMessageHelpers'

export interface TeamsConversationViewProps {
  host: 'tab' | 'drawer'
  conversationId: string
  focusMessageId?: number | null
  focusThreadRootId?: number | null
  onOpenInTab?: (conversationId: string, messageId?: number | null) => void
  onTitleResolved?: (conversationId: string, title: string) => void
}

const DEFAULT_ROW_HEIGHT = 86
const DEFAULT_STREAM_HEIGHT = 520

interface StreamRowProps {
  rows: readonly TeamsStreamRow[]
  highlightedId: number | null
  compact: boolean
  messageLayout: TeamsMessageLayout
  avatarRefreshNonce: number
  loadingOlder: boolean
  nowMs: number
  cancellingId: string | null
  retryingId: string | null
  discardingId: string | null
  onLoadOlder: () => void
  onJumpToMessage: (messageId: number) => void
  onQuoteReply: (message: TeamsMessageDto) => void
  onThreadReply: (rootMessageId: number, preview: string) => void
  onAiDraftReply: (message: TeamsMessageDto) => void
  onRecallMessage: (message: TeamsMessageDto) => void
  onCreateMatter: (message: TeamsMessageDto) => void
  onLinkMatter: (message: TeamsMessageDto) => void
  onCancelOutbound: (outboundId: string) => void
  onRetryOutbound: (outboundId: string) => void
  onDiscardOutbound: (outboundId: string) => void
}

function StreamVirtualRow({
  index,
  style,
  rows,
  highlightedId,
  compact,
  messageLayout,
  avatarRefreshNonce,
  loadingOlder,
  nowMs,
  cancellingId,
  retryingId,
  discardingId,
  onLoadOlder,
  onJumpToMessage,
  onQuoteReply,
  onThreadReply,
  onAiDraftReply,
  onRecallMessage,
  onCreateMatter,
  onLinkMatter,
  onCancelOutbound,
  onRetryOutbound,
  onDiscardOutbound
}: RowComponentProps<StreamRowProps>): React.ReactElement {
  const { t, i18n } = useTranslation()
  const row = rows[index]

  return (
    <div style={style} data-teams-stream-row={row.key}>
      {row.type === 'loadOlder' ? (
        <div className="flex justify-center border-b border-ink-border-soft/60 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loadingOlder}
            onClick={onLoadOlder}
            className="gap-1.5 text-aux text-ink-fg-2"
          >
            {loadingOlder ? <Loader2 size={12} className="animate-spin" /> : <ArrowUp size={12} />}
            <span>{t('teams.stream.loadOlder')}</span>
          </Button>
        </div>
      ) : row.type === 'dayDivider' ? (
        <div className="flex items-center gap-3 px-5 py-2.5">
          <div className="h-px flex-1 bg-ink-border-soft/70" />
          <span className="rounded-full border border-ink-border-soft bg-ink-2 px-2.5 py-0.5 text-aux font-medium text-ink-fg-3">
            {formatTeamsDayLabel(row.timestampMs, i18n.language, {
              today: t('teams.message.today'),
              yesterday: t('teams.message.yesterday')
            })}
          </span>
          <div className="h-px flex-1 bg-ink-border-soft/70" />
        </div>
      ) : row.type === 'unreadDivider' ? (
        <div
          data-testid="teams-unread-divider"
          className="flex items-center gap-3 px-5 py-2"
        >
          <div className="h-px flex-1 bg-coral/40" />
          <span className="rounded-full border border-coral/35 bg-coral/12 px-2.5 py-0.5 text-aux font-medium text-coral">
            {t('teams.stream.unreadDivider')}
          </span>
          <div className="h-px flex-1 bg-coral/40" />
        </div>
      ) : row.type === 'systemGroup' ? (
        <TeamsSystemEventsGroup events={row.events} />
      ) : row.type === 'outbound' ? (
        <TeamsOutboundItem
          outbound={row.outbound}
          nowMs={nowMs}
          compact={compact}
          messageLayout={messageLayout}
          cancelling={cancellingId === row.outbound.outboundId}
          retrying={retryingId === row.outbound.outboundId}
          discarding={discardingId === row.outbound.outboundId}
          onCancel={onCancelOutbound}
          onRetry={onRetryOutbound}
          onDiscard={onDiscardOutbound}
        />
      ) : (
        <TeamsMessageItem
          message={row.message}
          isChannelPost={row.isChannelPost}
          groupedWithPrev={row.groupedWithPrev}
          isHighlighted={highlightedId === row.message.messageId}
          compact={compact}
          messageLayout={messageLayout}
          avatarRefreshNonce={avatarRefreshNonce}
          onJumpToMessage={onJumpToMessage}
          onQuoteReply={onQuoteReply}
          onThreadReply={onThreadReply}
          onAiDraftReply={onAiDraftReply}
          onRecallMessage={onRecallMessage}
          onCreateMatter={onCreateMatter}
          onLinkMatter={onLinkMatter}
        />
      )}
    </div>
  )
}

function mergeMessagesChronologically(
  older: readonly TeamsMessageDto[],
  current: readonly TeamsMessageDto[]
): TeamsMessageDto[] {
  const byId = new Map<number, TeamsMessageDto>()
  for (const m of older) byId.set(m.messageId, m)
  for (const m of current) {
    const existing = byId.get(m.messageId)
    if (!existing || m.version >= existing.version) {
      byId.set(m.messageId, m)
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.messageId - b.messageId)
}

export function TeamsConversationView(props: TeamsConversationViewProps): React.ReactElement {
  const viewKey = `${props.conversationId}:${props.focusMessageId ?? props.focusThreadRootId ?? ''}`
  return <TeamsConversationViewInner key={viewKey} {...props} />
}

function TeamsConversationViewInner({
  host,
  conversationId,
  focusMessageId = null,
  focusThreadRootId = null,
  onOpenInTab,
  onTitleResolved
}: TeamsConversationViewProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()
  const navigate = useOptionalNavigate()
  const isDrawer = host === 'drawer'

  const initialFocus = focusMessageId ?? focusThreadRootId ?? null
  const [aroundMessageId, setAroundMessageId] = useState<number | null>(initialFocus)
  const [highlightedId, setHighlightedId] = useState<number | null>(initialFocus)
  const [olderMessages, setOlderMessages] = useState<TeamsMessageDto[]>([])
  const [hasOlderOverride, setHasOlderOverride] = useState<boolean | null>(null)
  const [oldestCursorOverride, setOldestCursorOverride] = useState<number | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [quotedMessage, setQuotedMessage] = useState<TeamsMessageDto | null>(null)
  const [replyRootId, setReplyRootId] = useState<number | null>(focusThreadRootId)
  const [replyThreadPreview, setReplyThreadPreview] = useState<string | null>(null)
  const [recallTarget, setRecallTarget] = useState<TeamsMessageDto | null>(null)
  const [matterAction, setMatterAction] = useState<{
    mode: 'create' | 'link'
    target: TeamsMatterActionTarget
  } | null>(null)
  const [activeTranscriptId, setActiveTranscriptId] = useState<number | null>(null)
  const [draftOverride, setDraftOverride] = useState<{ text: string; nonce: number } | null>(null)
  const [drawerSidebarOpen, setDrawerSidebarOpen] = useState(false)
  const [layoutOverride, setLayoutOverride] = useState<TeamsMessageLayout | null>(null)
  const tabSidebarOpen = useTeamsWorkspace((s) => s.aiSidebarOpen)
  const setTabSidebarOpen = useTeamsWorkspace((s) => s.setAiSidebarOpen)
  const avatarRefreshNonce = useTeamsWorkspace((s) => s.avatarRefreshNonce)
  const bumpAvatarRefresh = useTeamsWorkspace((s) => s.bumpAvatarRefresh)
  const isPinnedAiDrawerOpen = useAIChatPanel((s) => s.visible && s.mode === 'sidebar')

  const prevPinnedAiRef = useRef(false)
  useEffect(() => {
    const wasPinned = prevPinnedAiRef.current
    prevPinnedAiRef.current = isPinnedAiDrawerOpen
    if (!isDrawer && isPinnedAiDrawerOpen && !wasPinned) {
      setTabSidebarOpen(false)
    }
  }, [isDrawer, isPinnedAiDrawerOpen, setTabSidebarOpen])

  const sidebarOpen = isDrawer ? drawerSidebarOpen : tabSidebarOpen
  const toggleSidebar = (): void => {
    if (isDrawer) {
      setDrawerSidebarOpen((v) => !v)
      return
    }
    const nextOpen = !tabSidebarOpen
    if (nextOpen && isPinnedAiDrawerOpen) {
      hideChatModal()
    }
    setTabSidebarOpen(nextOpen)
  }

  const outboundQueryKey = useMemo(
    () => ['teams', 'outbound', conversationId] as const,
    [conversationId]
  )

  const [scrollToTailNonce, setScrollToTailNonce] = useState(0)
  const seenSentIdsRef = useRef<Set<string>>(new Set())

  const statusQ = useTeamsStatus({ enabled: true, refetchIntervalMs: 20_000 })
  const status = statusQ.data
  const canPoll = Boolean(
    status?.enabled && !status.syncPaused && status.circuitState !== 'OPEN' && status.authState === 'OK'
  )

  const convQ = useQuery<TeamsConversationDetailDto>({
    queryKey: qk.teams.conversation(conversationId),
    queryFn: () => api.getConversation(conversationId),
    staleTime: 15_000,
    refetchInterval: canPoll ? 20_000 : false,
    refetchIntervalInBackground: false
  })

  useEffect(() => {
    if (convQ.data?.displayName) {
      onTitleResolved?.(conversationId, convQ.data.displayName)
    }
  }, [conversationId, convQ.data?.displayName, onTitleResolved])

  const messagesQ = useQuery({
    queryKey: qk.teams.messages(conversationId, aroundMessageId),
    queryFn: () =>
      api.listMessages(conversationId, {
        around: aroundMessageId ?? undefined,
        limit: 50
      }),
    staleTime: 10_000,
    refetchInterval: (query) => {
      const stillHasNewer = query.state.data?.hasNewer ?? false
      return canPoll && !stillHasNewer ? 15_000 : false
    },
    refetchIntervalInBackground: false
  })

  const outboundQ = useQuery<TeamsOutboundListResponse>({
    queryKey: outboundQueryKey,
    queryFn: () => api.listOutbound(conversationId, { limit: 50 }),
    staleTime: 2_000,
    meta: { optional: '发送队列为叠加状态，读取失败时不阻断会话消息浏览' },
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? []
      const now = Date.now()
      const hasUrgent = items.some(
        (item) =>
          item.status === 'sending' ||
          item.status === 'unknown' ||
          (item.status === 'queued' && item.sendAtMs !== null && item.sendAtMs - now <= 2_000)
      )
      if (hasUrgent) return 500
      const hasQueued = items.some((item) => item.status === 'queued')
      if (hasQueued) return 1_500
      return canPoll ? 15_000 : false
    },
    refetchIntervalInBackground: false
  })

  const outboundItems = useMemo(() => outboundQ.data?.items ?? [], [outboundQ.data?.items])
  const hasQueuedOutbound = outboundItems.some((item) => item.status === 'queued')

  useEffect(() => {
    const intervalMs = hasQueuedOutbound ? 100 : 5_000
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [hasQueuedOutbound])

  useEffect(() => {
    let newlySent = false
    for (const item of outboundItems) {
      if (item.status === 'sent' && !seenSentIdsRef.current.has(item.outboundId)) {
        seenSentIdsRef.current.add(item.outboundId)
        newlySent = true
      }
    }
    if (!newlySent) return
    void qc.invalidateQueries({ queryKey: ['teams', 'messages', conversationId] })
    void qc.invalidateQueries({ queryKey: ['teams', 'attention'] })
    void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
  }, [conversationId, outboundItems, qc])

  const messages = useMemo(
    () => mergeMessagesChronologically(olderMessages, messagesQ.data?.items ?? []),
    [olderMessages, messagesQ.data?.items]
  )

  const composerInjection = useTeamsWorkspace((s) => s.composerInjection)
  const consumeComposerInjection = useTeamsWorkspace((s) => s.consumeComposerInjection)
  useEffect(() => {
    if (!composerInjection || composerInjection.conversationId !== conversationId) return
    consumeComposerInjection(composerInjection.nonce)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraftOverride((prev) => ({
      text: composerInjection.bodyMarkdown,
      nonce: (prev?.nonce ?? 0) + 1
    }))
    if (composerInjection.replyRootId != null) {
      setReplyRootId(composerInjection.replyRootId)
    }
    if (composerInjection.quotedMessageId != null) {
      const match = messages.find((m) => m.messageId === composerInjection.quotedMessageId)
      if (match) setQuotedMessage(match)
    }
  }, [composerInjection, consumeComposerInjection, conversationId, messages])

  const [entryHorizon, setEntryHorizon] = useState<{
    captured: boolean
    unreadAfterId: number | null
  }>({ captured: false, unreadAfterId: null })

  if (!entryHorizon.captured && convQ.data !== undefined) {
    const wm = Math.max(
      convQ.data.localSeenThroughId ?? 0,
      convQ.data.serverReadHorizonId ?? 0
    )
    const wasUnread =
      convQ.data.isUnread ||
      convQ.data.unreadMentionCount > 0 ||
      (convQ.data.lastMessageId != null && convQ.data.lastMessageId > wm)
    setEntryHorizon({
      captured: true,
      unreadAfterId: wasUnread ? wm : null
    })
  }

  const hasNewer = messagesQ.data?.hasNewer ?? false
  const hasOlder = hasOlderOverride ?? messagesQ.data?.hasOlder ?? false
  const oldestCursor = oldestCursorOverride ?? messagesQ.data?.oldestCursor ?? messages[0]?.messageId ?? null
  const chatType = convQ.data?.chatType ?? messagesQ.data?.chatType ?? 'group'

  const meetingContextQ = useQuery<TeamsMeetingContextResponse>({
    queryKey: ['teams', 'meeting-context', conversationId],
    queryFn: () => api.getMeetingContext(conversationId),
    enabled: chatType === 'meeting' && typeof api.getMeetingContext === 'function',
    staleTime: 30_000,
    retry: false,
    meta: { optional: '会议上下文栏为增强导航，读取失败时不渲染栏位且不阻断消息浏览' }
  })
  const meetingCtx = meetingContextQ.data

  const streamRows = useMemo(
    () =>
      buildTeamsStreamRows(messages, {
        hasOlder,
        chatType,
        outbound: !hasNewer ? outboundItems : [],
        unreadAfterId: aroundMessageId === null ? entryHorizon.unreadAfterId : null
      }),
    [messages, hasOlder, hasNewer, chatType, aroundMessageId, outboundItems, entryHorizon.unreadAfterId]
  )

  const rowSignature = streamRows.map((r) => r.key).join('|')
  const messageLayout: TeamsMessageLayout = layoutOverride ?? status?.messageLayout ?? 'split'
  const rowHeight = useDynamicRowHeight({
    defaultRowHeight: DEFAULT_ROW_HEIGHT,
    key: `${conversationId}:${messageLayout}:${rowSignature}`
  })

  const listRef = useRef<ListImperativeAPI | null>(null)
  const scrolledInitialRef = useRef<string | null>(null)
  const initialScrollSettledRef = useRef(false)
  const userInteractedScrollRef = useRef(false)
  const scrollCleanupRef = useRef<(() => void) | null>(null)
  const streamRowsRef = useRef(streamRows)

  useEffect(() => {
    streamRowsRef.current = streamRows
  }, [streamRows])

  useEffect(() => {
    return () => {
      scrollCleanupRef.current?.()
    }
  }, [])

  const unreadDividerIndex = useMemo(
    () => streamRows.findIndex((r) => r.type === 'unreadDivider'),
    [streamRows]
  )

  useEffect(() => {
    if (streamRows.length === 0) return
    if (highlightedId === null && !entryHorizon.captured && !convQ.isError) return

    let mode: 'focus' | 'unread' | 'tail' = 'tail'
    let targetKey = `${conversationId}:tail`
    if (highlightedId !== null) {
      const focusIdx = streamRows.findIndex(
        (r) =>
          r.type === 'message' &&
          (r.message.messageId === highlightedId ||
            r.message.replies?.some((rep) => rep.messageId === highlightedId))
      )
      if (focusIdx < 0) return
      mode = 'focus'
      targetKey = `${conversationId}:focus:${highlightedId}`
    } else if (unreadDividerIndex >= 0) {
      mode = 'unread'
      targetKey = `${conversationId}:unread`
    }

    if (scrolledInitialRef.current === targetKey) return
    scrollCleanupRef.current?.()
    scrolledInitialRef.current = targetKey

    const applyScroll = (): void => {
      if (userInteractedScrollRef.current) return
      const rowsNow = streamRowsRef.current
      if (rowsNow.length === 0) return
      try {
        if (mode === 'focus' && highlightedId !== null) {
          const idx = rowsNow.findIndex(
            (r) =>
              r.type === 'message' &&
              (r.message.messageId === highlightedId ||
                r.message.replies?.some((rep) => rep.messageId === highlightedId))
          )
          if (idx >= 0) listRef.current?.scrollToRow({ index: idx, align: 'center' })
        } else if (mode === 'unread') {
          const uIdx = rowsNow.findIndex((r) => r.type === 'unreadDivider')
          if (uIdx >= 0) listRef.current?.scrollToRow({ index: uIdx, align: 'start' })
          else listRef.current?.scrollToRow({ index: rowsNow.length - 1, align: 'end' })
        } else {
          listRef.current?.scrollToRow({ index: rowsNow.length - 1, align: 'end' })
        }
      } catch {
        /* ignore unmounted list */
      }
    }

    applyScroll()
    const raf = window.requestAnimationFrame(() => applyScroll())
    const t1 = window.setTimeout(() => {
      applyScroll()
      initialScrollSettledRef.current = true
    }, 60)
    const t2 = window.setTimeout(() => {
      applyScroll()
    }, 160)

    scrollCleanupRef.current = () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [
    convQ.isError,
    conversationId,
    entryHorizon.captured,
    highlightedId,
    streamRows,
    unreadDividerIndex
  ])

  useEffect(() => {
    if (scrollToTailNonce === 0 || streamRows.length === 0) return
    const applyTailScroll = (): void => {
      const rowsNow = streamRowsRef.current
      if (rowsNow.length === 0) return
      try {
        listRef.current?.scrollToRow({ index: rowsNow.length - 1, align: 'end' })
      } catch {
        /* ignore unmounted list */
      }
    }
    applyTailScroll()
    const raf = window.requestAnimationFrame(applyTailScroll)
    const t1 = window.setTimeout(applyTailScroll, 60)
    const t2 = window.setTimeout(applyTailScroll, 160)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [scrollToTailNonce, streamRows.length])

  useEffect(() => {
    if (highlightedId === null) return
    const timer = window.setTimeout(() => setHighlightedId(null), 2500)
    return () => window.clearTimeout(timer)
  }, [highlightedId])

  const loadOlder = useCallback(async (): Promise<void> => {
    if (loadingOlder || !hasOlder || oldestCursor === null) return
    setLoadingOlder(true)
    try {
      const res = await api.listMessages(conversationId, {
        before: oldestCursor,
        limit: 50,
        fetchOlder: true
      })
      setOlderMessages((prev) => mergeMessagesChronologically(res.items, prev))
      setHasOlderOverride(res.hasOlder)
      setOldestCursorOverride(res.oldestCursor)
    } catch (error) {
      toastFailure({ title: t('teams.stream.loadOlderFailed'), error, t })
    } finally {
      setLoadingOlder(false)
    }
  }, [api, conversationId, hasOlder, loadingOlder, oldestCursor, t])

  const handleJumpToMessage = useCallback(
    (targetMessageId: number): void => {
      const idx = streamRows.findIndex(
        (r) =>
          r.type === 'message' &&
          (r.message.messageId === targetMessageId ||
            r.message.replies?.some((rep) => rep.messageId === targetMessageId))
      )
      if (idx >= 0) {
        setHighlightedId(targetMessageId)
        listRef.current?.scrollToRow({ index: idx, align: 'center' })
        return
      }
      scrolledInitialRef.current = null
      setAroundMessageId(targetMessageId)
      setHighlightedId(targetMessageId)
    },
    [streamRows]
  )

  const maxLoadedMessageId = useMemo(() => {
    let maxId = 0
    for (const m of messages) {
      if (m.messageId > maxId) maxId = m.messageId
      if (m.replies) {
        for (const r of m.replies) {
          if (r.messageId > maxId) maxId = r.messageId
        }
      }
    }
    return maxId > 0 ? maxId : null
  }, [messages])

  const targetSeenMessageId = useMemo(() => {
    const convLastId = convQ.data?.lastMessageId ?? 0
    const streamMax = maxLoadedMessageId ?? 0
    const candidate = !hasNewer ? Math.max(streamMax, convLastId) : streamMax
    return candidate > 0 ? candidate : null
  }, [convQ.data?.lastMessageId, hasNewer, maxLoadedMessageId])

  const applySeenToCaches = useCallback(
    (seenId: number, serverHorizonId?: number | null) => {
      qc.setQueryData<TeamsConversationDetailDto>(
        qk.teams.conversation(conversationId),
        (old) => {
          if (!old) return old
          const nextLocal = Math.max(old.localSeenThroughId ?? 0, seenId)
          const nextServer =
            serverHorizonId != null
              ? Math.max(old.serverReadHorizonId ?? 0, serverHorizonId)
              : old.serverReadHorizonId
          const watermark = Math.max(nextLocal, nextServer ?? 0)
          const stillUnread = old.lastMessageId != null && old.lastMessageId > watermark
          return {
            ...old,
            localSeenThroughId: nextLocal,
            serverReadHorizonId: nextServer,
            isUnread: stillUnread,
            unreadMentionCount: stillUnread ? old.unreadMentionCount : 0
          }
        }
      )
      qc.setQueriesData<{ items: TeamsConversationSummaryDto[]; total?: number }>(
        { queryKey: ['teams', 'conversations'] },
        (old) => {
          if (!old || !Array.isArray(old.items)) return old
          return {
            ...old,
            items: old.items.map((item) => {
              if (item.conversationId !== conversationId) return item
              const nextLocal = Math.max(item.localSeenThroughId ?? 0, seenId)
              const nextServer =
                serverHorizonId != null
                  ? Math.max(item.serverReadHorizonId ?? 0, serverHorizonId)
                  : item.serverReadHorizonId
              const watermark = Math.max(nextLocal, nextServer ?? 0)
              const stillUnread = item.lastMessageId != null && item.lastMessageId > watermark
              return {
                ...item,
                localSeenThroughId: nextLocal,
                serverReadHorizonId: nextServer,
                isUnread: stillUnread,
                unreadMentionCount: stillUnread ? item.unreadMentionCount : 0
              }
            })
          }
        }
      )
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
      void qc.invalidateQueries({ queryKey: ['teams', 'conversations'] })
      void qc.invalidateQueries({ queryKey: qk.teams.status() })
    },
    [conversationId, qc]
  )

  const localSeenSentRef = useRef<string | null>(null)
  useEffect(() => {
    if (!convQ.data || messagesQ.isPending || targetSeenMessageId === null) return
    const alreadySeen = Math.max(
      convQ.data.localSeenThroughId ?? 0,
      convQ.data.serverReadHorizonId ?? 0
    )
    if (
      targetSeenMessageId <= alreadySeen &&
      !convQ.data.isUnread &&
      convQ.data.unreadMentionCount <= 0
    ) {
      return
    }
    const key = `${conversationId}:${targetSeenMessageId}`
    if (localSeenSentRef.current === key) return
    localSeenSentRef.current = key
    const autoSync = status?.autoMarkReadOnView === true
    void Promise.resolve(
      api.markSeen(conversationId, { messageId: targetSeenMessageId, syncToTeams: autoSync })
    )
      .then((res) => {
        if (!res) return
        applySeenToCaches(
          res.localSeenThroughId ?? targetSeenMessageId,
          res.serverReadHorizonId
        )
      })
      .catch(() => {
        if (localSeenSentRef.current === key) {
          localSeenSentRef.current = null
        }
      })
  }, [
    api,
    applySeenToCaches,
    convQ.data,
    conversationId,
    messagesQ.isPending,
    status?.autoMarkReadOnView,
    targetSeenMessageId
  ])

  const markReadMutation = useMutation({
    mutationFn: async () => {
      if (targetSeenMessageId === null) return null
      return api.markSeen(conversationId, { messageId: targetSeenMessageId, syncToTeams: true })
    },
    onSuccess: (res) => {
      if (!res) return
      toastSuccess(
        res.syncedToTeams ? t('teams.header.markedReadSynced') : t('teams.header.markedReadLocal')
      )
      if (targetSeenMessageId !== null) {
        applySeenToCaches(
          res.localSeenThroughId ?? targetSeenMessageId,
          res.serverReadHorizonId
        )
      }
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.header.markReadFailed'), error, t })
    }
  })

  const conv = convQ.data
  const freshnessSec = formatFreshnessSeconds(
    conv?.lastSyncedAtMs ?? status?.lastSyncAtMs ?? null,
    nowMs
  )

  let freshnessLabel = t('teams.freshness.quasiRealtime')
  let freshnessTone = 'text-ink-fg-3'
  if (status?.authState === 'REAUTH_REQUIRED' || status?.authState === 'AUTH_REQUIRED') {
    freshnessLabel = t('teams.freshness.reauthRequired')
    freshnessTone = 'text-warn'
  } else if (status?.syncPaused) {
    freshnessLabel = t('teams.freshness.paused')
    freshnessTone = 'text-warn'
  } else if (status?.circuitState === 'OPEN') {
    freshnessLabel = t('teams.freshness.throttled')
    freshnessTone = 'text-warn'
  } else if (freshnessSec !== null) {
    freshnessLabel =
      freshnessSec < 10
        ? t('teams.freshness.justSynced')
        : freshnessSec < 60
          ? t('teams.freshness.secondsAgo', { seconds: freshnessSec })
          : t('teams.freshness.minutesAgo', { minutes: Math.floor(freshnessSec / 60) })
  }

  const chatTypeLabel = enumLabel(t, 'teams.chatType', chatType, { onUnknown: 'generic' })
  const policyLabel = conv?.syncPolicyEffective
    ? enumLabel(t, 'teams.policy', conv.syncPolicyEffective, { onUnknown: 'generic' })
    : null

  const upsertOutboundCache = useCallback(
    (item: TeamsOutboundItemDto): void => {
      qc.setQueryData<TeamsOutboundListResponse>(outboundQueryKey, (prev) => {
        const current = prev?.items ?? []
        const idx = current.findIndex((existing) => existing.outboundId === item.outboundId)
        const nextItems =
          idx >= 0
            ? current.map((existing, i) => (i === idx ? item : existing))
            : [...current, item]
        return {
          conversationId,
          items: nextItems,
          total: nextItems.length,
          has_more: prev?.has_more ?? false,
          next_cursor: prev?.next_cursor ?? null
        }
      })
    },
    [conversationId, outboundQueryKey, qc]
  )

  const revealTailForOutbound = useCallback((): void => {
    setNowMs(Date.now())
    if (aroundMessageId !== null) {
      if (!hasNewer) {
        setOlderMessages(messages)
      } else {
        setOlderMessages([])
        setHasOlderOverride(null)
        setOldestCursorOverride(null)
      }
      setAroundMessageId(null)
    }
    setScrollToTailNonce((n) => n + 1)
  }, [aroundMessageId, hasNewer, messages])

  const sendMutation = useMutation({
    mutationFn: (body: TeamsSendMessageBody) => api.sendMessage(conversationId, body),
    onSuccess: (created) => {
      upsertOutboundCache(created)
      revealTailForOutbound()
      toastSuccess(t('teams.composer.sendQueuedToast'))
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.composer.sendFailed'), error, t })
    }
  })

  const cancelOutboundMutation = useMutation({
    mutationFn: (outboundId: string) => api.cancelOutbound(outboundId),
    onSuccess: (updated) => {
      upsertOutboundCache(updated)
      if (updated.bodyMarkdown.trim().length > 0) {
        setDraftOverride((prev) => ({
          text: updated.bodyMarkdown,
          nonce: (prev?.nonce ?? 0) + 1
        }))
        if (updated.replyRootId !== null) {
          setReplyRootId(updated.replyRootId)
        }
        if (updated.quotedMessageId !== null) {
          const match = messages.find((m) => m.messageId === updated.quotedMessageId)
          if (match) setQuotedMessage(match)
        }
        if (typeof api.saveDraft === 'function') {
          void Promise.resolve(api.saveDraft(conversationId, updated.bodyMarkdown)).catch(() => {})
        }
      }
      toastSuccess(t('teams.outbound.cancelledToast'))
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.outbound.cancelFailed'), error, t })
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
    }
  })

  const retryOutboundMutation = useMutation({
    mutationFn: (outboundId: string) => api.retryOutbound(outboundId),
    onSuccess: (updated) => {
      upsertOutboundCache(updated)
      toastSuccess(t('teams.outbound.retriedToast'))
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.outbound.retryFailed'), error, t })
    }
  })

  const discardOutboundMutation = useMutation({
    mutationFn: (outboundId: string) => api.discardOutbound(outboundId),
    onSuccess: (updated) => {
      upsertOutboundCache(updated)
      toastSuccess(t('teams.outbound.discardedToast'))
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.outbound.discardFailed'), error, t })
    }
  })

  const recallMutation = useMutation({
    mutationFn: (messageId: number) => api.deleteMessage(conversationId, messageId),
    onSuccess: (res) => {
      setOlderMessages((prev) =>
        prev.map((m) =>
          m.messageId === res.messageId ? { ...m, deletedAtMs: res.deletedAtMs } : m
        )
      )
      setRecallTarget(null)
      toastSuccess(t('teams.message.recalledToast'))
      void qc.invalidateQueries({ queryKey: qk.teams.messages(conversationId, aroundMessageId) })
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.message.recallFailed'), error, t })
    }
  })

  const handleQuoteReply = useCallback((message: TeamsMessageDto): void => {
    setQuotedMessage(message)
    if (message.threadRootId !== null) {
      setReplyRootId(message.threadRootId)
      setReplyThreadPreview(null)
    }
  }, [])

  const handleThreadReply = useCallback((rootMessageId: number, preview: string): void => {
    setReplyRootId(rootMessageId)
    setReplyThreadPreview(preview)
  }, [])

  const convTitle = conv?.displayName ?? conversationId
  const insightsCount =
    outboundItems.filter((item) => item.status === 'proposed').length +
    (conv?.openAttentionCount ?? 0)

  const toggleLayoutMutation = useMutation({
    mutationFn: (next: TeamsMessageLayout) => api.updateSettings({ messageLayout: next }),
    onMutate: (next) => {
      setLayoutOverride(next)
    },
    onSuccess: (res, vars) => {
      const nextLayout = res?.messageLayout ?? vars
      setLayoutOverride(nextLayout)
      toastSuccess(
        nextLayout === 'split'
          ? t('teams.header.layoutSplitSavedToast')
          : t('teams.header.layoutLeftSavedToast')
      )
      void qc.invalidateQueries({ queryKey: qk.teams.status() })
    },
    onError: (error) => {
      setLayoutOverride(null)
      toastFailure({ title: t('settings.accounts.teams.updateFailed'), error, t })
    }
  })

  const handleAiDraftReply = useCallback(
    (msg: TeamsMessageDto): void => {
      const sender = cleanTeamsHumanLabel(msg.senderName) || t('teams.message.unknownSender')
      const rawExcerpt = (msg.contentText || t('teams.message.quotedFallback')).replace(/\s+/g, ' ').trim()
      const excerpt = rawExcerpt.length > 90 ? `${rawExcerpt.slice(0, 87)}...` : rawExcerpt
      const prompt = t('teams.message.aiDraftReplyPrompt', {
        sender,
        messageId: msg.messageId,
        excerpt
      })
      startTeamsChatWithPrompt({ conversationId, title: convTitle, chatType }, prompt, false)
    },
    [chatType, convTitle, conversationId, t]
  )

  const rowProps: StreamRowProps = {
    rows: streamRows,
    highlightedId,
    compact: isDrawer,
    messageLayout,
    avatarRefreshNonce,
    loadingOlder,
    nowMs,
    cancellingId: cancelOutboundMutation.isPending ? (cancelOutboundMutation.variables ?? null) : null,
    retryingId: retryOutboundMutation.isPending ? (retryOutboundMutation.variables ?? null) : null,
    discardingId: discardOutboundMutation.isPending
      ? (discardOutboundMutation.variables ?? null)
      : null,
    onLoadOlder: () => void loadOlder(),
    onJumpToMessage: handleJumpToMessage,
    onQuoteReply: handleQuoteReply,
    onThreadReply: handleThreadReply,
    onAiDraftReply: handleAiDraftReply,
    onRecallMessage: (msg) => setRecallTarget(msg),
    onCreateMatter: (msg) =>
      setMatterAction({
        mode: 'create',
        target: {
          conversationId,
          conversationTitle: convTitle,
          messageId: msg.messageId,
          senderMri: msg.senderMri,
          senderName: msg.senderName,
          contentText: msg.contentText,
          subject: msg.subject,
          teamsWebUrl: msg.teamsWebUrl
        }
      }),
    onLinkMatter: (msg) =>
      setMatterAction({
        mode: 'link',
        target: {
          conversationId,
          conversationTitle: convTitle,
          messageId: msg.messageId,
          senderMri: msg.senderMri,
          senderName: msg.senderName,
          contentText: msg.contentText,
          subject: msg.subject,
          teamsWebUrl: msg.teamsWebUrl
        }
      }),
    onCancelOutbound: (id) => cancelOutboundMutation.mutate(id),
    onRetryOutbound: (id) => retryOutboundMutation.mutate(id),
    onDiscardOutbound: (id) => discardOutboundMutation.mutate(id)
  }

  return (
    <section
      data-teams-host={host}
      data-testid="teams-conversation-view"
      aria-label={conv?.displayName ?? t('nav.domain.teams')}
      className={cn(
        'flex min-h-0 flex-1 flex-col bg-ink-3',
        isDrawer && 'rounded-[var(--r-card)] border border-ink-border bg-ink-2'
      )}
    >
      {/* Header */}
      <header
        className={cn(
          'flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ink-border-soft bg-ink-2/60',
          isDrawer ? 'px-3 py-2.5' : 'px-5 py-3'
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <TeamsAvatar
            name={convTitle}
            seed={conversationId}
            chatType={chatType}
            avatarUrl={conv?.avatarUrl}
            members={conv?.avatarMembers}
            refreshNonce={avatarRefreshNonce}
            size="sm"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-lead font-semibold text-ink-fg">{convTitle}</h2>
              <span className="shrink-0 rounded-full bg-ink-3 px-2 py-0.5 text-aux text-ink-fg-2">
                {chatTypeLabel.text}
              </span>
              {policyLabel && conv?.syncPolicyEffective !== 'full' && (
                <span
                  data-testid="teams-partial-sync-badge"
                  className="shrink-0 rounded-full bg-warn/15 px-2 py-0.5 text-aux text-warn"
                >
                  {policyLabel.text}
                </span>
              )}
              {conv?.hasExternalMembers && (
                <HoverTip asChild text={t('teams.header.externalMembersTip')}>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warn/15 px-2 py-0.5 text-aux text-warn">
                    <ShieldAlert size={11} aria-hidden="true" />
                    <span>{t('teams.header.external')}</span>
                  </span>
                </HoverTip>
              )}
            </div>

            <div className="mt-0.5 flex flex-wrap items-center gap-2.5 text-aux text-ink-fg-3">
              {conv && conv.memberCount > 0 && (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Users size={11} aria-hidden="true" />
                  <span>{t('teams.header.memberCount', { count: conv.memberCount })}</span>
                </span>
              )}
              <span
                data-testid="teams-freshness-indicator"
                className={cn('inline-flex items-center gap-1 tabular-nums', freshnessTone)}
              >
                {status?.syncPaused ? (
                  <PauseCircle size={11} aria-hidden="true" />
                ) : (
                  <Clock size={11} aria-hidden="true" />
                )}
                <span>{freshnessLabel}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <HoverTip asChild text={t('teams.header.refreshTip')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                resetFailedTeamsAvatarCache()
                bumpAvatarRefresh()
                void convQ.refetch()
                void messagesQ.refetch()
                void outboundQ.refetch()
              }}
              aria-label={t('common.reload')}
              className="h-7 w-7 px-0"
            >
              <RefreshCw
                size={13}
                className={messagesQ.isFetching ? 'animate-spin' : undefined}
              />
            </Button>
          </HoverTip>

          <HoverTip
            asChild
            text={
              messageLayout === 'split'
                ? t('teams.header.layoutSplitTip')
                : t('teams.header.layoutLeftTip')
            }
          >
            <Button
              type="button"
              variant={messageLayout === 'split' ? 'secondary' : 'ghost'}
              size="sm"
              data-testid="teams-layout-toggle-btn"
              aria-label={
                messageLayout === 'split'
                  ? t('teams.header.layoutSplitTip')
                  : t('teams.header.layoutLeftTip')
              }
              aria-pressed={messageLayout === 'split'}
              pending={toggleLayoutMutation.isPending}
              onClick={() =>
                toggleLayoutMutation.mutate(messageLayout === 'split' ? 'left' : 'split')
              }
              className="h-7 w-7 px-0"
            >
              {messageLayout === 'split' ? <Columns2 size={13} /> : <AlignLeft size={13} />}
            </Button>
          </HoverTip>

          {targetSeenMessageId !== null && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-mark-read-sync-btn"
              pending={markReadMutation.isPending}
              onClick={() => markReadMutation.mutate()}
              className="h-7 gap-1 px-2.5 text-aux"
            >
              <CheckCheck size={13} />
              <span>{t('teams.header.markReadSync')}</span>
            </Button>
          )}

          {conv?.teamsWebUrl && (
            <HoverTip asChild text={t('teams.header.openInTeams')}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="teams-open-native-btn"
                aria-label={t('teams.header.openInTeams')}
                onClick={() => openExternalUrl(conv.teamsWebUrl)}
                className="h-7 gap-1 px-2 text-aux"
              >
                <ExternalLink size={12} />
                {!isDrawer && <span>{t('teams.header.openInTeams')}</span>}
              </Button>
            </HoverTip>
          )}

          {isDrawer && onOpenInTab && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-drawer-open-tab-btn"
              onClick={() => onOpenInTab(conversationId, focusMessageId)}
              className="h-7 gap-1 px-2 text-aux text-coral"
            >
              <Maximize2 size={12} />
              <span>{t('teams.drawer.openInTab')}</span>
            </Button>
          )}

          <HoverTip asChild text={t('teams.aiSidebar.toggle')}>
            <Button
              type="button"
              variant={sidebarOpen ? 'secondary' : 'ghost'}
              size="sm"
              data-testid="teams-ai-sidebar-toggle"
              aria-label={t('teams.aiSidebar.toggle')}
              aria-pressed={sidebarOpen}
              onClick={toggleSidebar}
              className="relative h-7 w-7 px-0"
            >
              <PanelRight size={14} aria-hidden="true" />
              {!sidebarOpen && insightsCount > 0 && (
                <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-coral/90 px-1 font-mono text-[10px] leading-none text-white">
                  {insightsCount > 99 ? '99+' : insightsCount}
                </span>
              )}
            </Button>
          </HoverTip>
        </div>
      </header>

      {conv?.accessStatus === 'forbidden' && (
        <div className="flex items-center gap-2 border-b border-warn/30 bg-warn/10 px-4 py-2 text-aux text-warn">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{t('teams.header.forbiddenNotice')}</span>
        </div>
      )}

      {chatType === 'meeting' &&
        (meetingCtx?.linkedEvent || (meetingCtx?.transcriptsCount ?? 0) > 0) && (
          <div
            data-testid="teams-meeting-reverse-bar"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-border-soft bg-ink-2/50 px-5 py-2 text-aux"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 text-ink-fg-2">
              <Calendar size={13} className="shrink-0 text-coral" aria-hidden="true" />
              <span className="truncate font-medium text-ink-fg">
                {meetingCtx?.linkedEvent?.summary || convTitle}
              </span>
              {meetingCtx?.linkedEvent?.dtstart &&
                Number.isFinite(Date.parse(meetingCtx.linkedEvent.dtstart)) && (
                  <span className="shrink-0 font-mono text-micro text-ink-fg-3">
                    {formatTeamsTimestamp(
                      Date.parse(meetingCtx.linkedEvent.dtstart),
                      i18n.language
                    )}
                  </span>
                )}
              {(meetingCtx?.transcriptsCount ?? 0) > 0 && (
                <span className="shrink-0 rounded-full bg-ink-3 px-2 py-0.5 text-aux text-ink-fg-2">
                  {t('teams.meeting.transcriptCountBadge', {
                    count: meetingCtx?.transcriptsCount ?? 0
                  })}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {meetingCtx?.linkedEvent && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="teams-meeting-view-calendar-btn"
                  onClick={() => {
                    const ev = meetingCtx.linkedEvent
                    if (!ev) return
                    const dateMs = ev.dtstart ? Date.parse(ev.dtstart) : NaN
                    useCalendarFocus.getState().request({
                      dateIso: Number.isFinite(dateMs)
                        ? new Date(dateMs).toISOString()
                        : new Date().toISOString(),
                      icalUid: ev.icalUid,
                      recurrenceId: null,
                      openDrawer: true
                    })
                    navigate?.({ to: '/admin/calendar', search: { view: 'today' } })
                  }}
                  className="h-6 gap-1 px-2 text-aux"
                >
                  <Calendar size={11} aria-hidden="true" />
                  <span>{t('teams.meeting.viewInCalendar')}</span>
                </Button>
              )}
              {meetingCtx?.latestTranscriptId != null && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="teams-meeting-view-transcript-btn"
                  onClick={() => setActiveTranscriptId(meetingCtx.latestTranscriptId)}
                  className="h-6 gap-1 px-2 text-aux text-coral"
                >
                  <FileText size={11} aria-hidden="true" />
                  <span>{t('teams.meeting.viewTranscript')}</span>
                </Button>
              )}
            </div>
          </div>
        )}

      <div className={cn('flex min-h-0 flex-1', isDrawer ? 'flex-col' : 'flex-row')}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Virtualized Message Stream */}
          <div
            className={cn('min-h-0 flex-1', isDrawer && 'min-h-[240px] max-h-[380px]')}
            onWheel={() => {
              userInteractedScrollRef.current = true
            }}
            onPointerDown={() => {
              userInteractedScrollRef.current = true
            }}
          >
            {messagesQ.isLoading && streamRows.length === 0 ? (
              <Skeleton rows={6} className="p-5" />
            ) : messagesQ.isError && streamRows.length === 0 ? (
              <QueryErrorState
                title={t('teams.stream.loadErrorTitle')}
                hint={t('teams.stream.loadErrorHint')}
                onRetry={() => void messagesQ.refetch()}
                className="p-6"
              />
            ) : streamRows.length === 0 ? (
              <EmptyState
                icon={<MessageSquareMore size={22} />}
                title={t('teams.stream.emptyTitle')}
                hint={
                  conv?.syncPolicyEffective === 'mentions_only'
                    ? t('teams.stream.emptyMentionsOnlyHint')
                    : t('teams.stream.emptyHint')
                }
                className="h-full"
              />
            ) : (
              <List<StreamRowProps>
                listRef={listRef}
                rowComponent={StreamVirtualRow}
                rowCount={streamRows.length}
                rowHeight={rowHeight}
                rowProps={rowProps}
                defaultHeight={isDrawer ? 300 : DEFAULT_STREAM_HEIGHT}
                onRowsRendered={({ startIndex }) => {
                  if (
                    initialScrollSettledRef.current &&
                    userInteractedScrollRef.current &&
                    startIndex <= 1 &&
                    hasOlder &&
                    !loadingOlder
                  ) {
                    void loadOlder()
                  }
                }}
                className="scrollbar-thin"
                style={{ height: '100%' }}
              />
            )}
          </div>

          {/* Shared M2 Markdown Composer */}
          <TeamsComposer
            conversationId={conversationId}
            conversationTitle={convTitle}
            chatType={chatType}
            initialDraft={conv?.composerDraft ?? null}
            draftOverride={draftOverride}
            members={conv?.members ?? []}
            disabled={conv?.accessStatus === 'forbidden'}
            compact={isDrawer}
            quotedMessage={quotedMessage}
            replyRootId={replyRootId}
            replyThreadPreview={replyThreadPreview}
            sending={sendMutation.isPending}
            onClearQuoted={() => setQuotedMessage(null)}
            onClearReplyRoot={() => {
              setReplyRootId(null)
              setReplyThreadPreview(null)
            }}
            onSaveDraft={async (draft) => {
              await api.saveDraft(conversationId, draft)
            }}
            onSend={async (body) => {
              await sendMutation.mutateAsync(body)
            }}
          />
        </div>

        {sidebarOpen && (
          <TeamsAiSidebar
            conversationId={conversationId}
            conversation={conv}
            outboundItems={outboundItems}
            compact={isDrawer}
            focusMessageId={focusMessageId}
            focusThreadRootId={focusThreadRootId}
            unreadAfterId={entryHorizon.unreadAfterId}
            onJumpToMessage={handleJumpToMessage}
            onInsertDraft={(draft) => {
              setDraftOverride((prev) => ({
                text: draft.bodyMarkdown,
                nonce: (prev?.nonce ?? 0) + 1
              }))
              if (draft.replyRootId !== null) {
                setReplyRootId(draft.replyRootId)
              }
              if (draft.quotedMessageId !== null) {
                const match = messages.find((m) => m.messageId === draft.quotedMessageId)
                if (match) setQuotedMessage(match)
              }
              toastSuccess(t('teams.proposals.insertedToast'))
            }}
            onOutboundMutated={() => {
              revealTailForOutbound()
              void qc.invalidateQueries({ queryKey: outboundQueryKey })
              void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
            }}
            onCreateMatter={(target) => setMatterAction({ mode: 'create', target })}
            onLinkMatter={(target) => setMatterAction({ mode: 'link', target })}
            onClose={toggleSidebar}
          />
        )}
      </div>

      {matterAction?.mode === 'create' && (
        <TeamsCreateMatterFromMessageDialog
          target={matterAction.target}
          members={conv?.members}
          onClose={() => setMatterAction(null)}
        />
      )}
      {matterAction?.mode === 'link' && (
        <TeamsLinkMessageToMatterDialog
          target={matterAction.target}
          onClose={() => setMatterAction(null)}
        />
      )}

      {activeTranscriptId !== null && (
        <TeamsTranscriptViewer
          transcriptId={activeTranscriptId}
          open={activeTranscriptId !== null}
          onOpenChange={(next) => {
            if (!next) setActiveTranscriptId(null)
          }}
          onOpenLibraryFile={(fileId) => {
            navigate?.({ to: '/library', search: { file: fileId } as never })
            setActiveTranscriptId(null)
          }}
        />
      )}

      <ConfirmDialog
        open={recallTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRecallTarget(null)
        }}
        title={t('teams.message.recallDialogTitle')}
        description={t('teams.message.recallDialogDescription')}
        confirmLabel={t('teams.message.recallDialogConfirm')}
        busy={recallMutation.isPending}
        onConfirm={() => {
          if (recallTarget) {
            recallMutation.mutate(recallTarget.messageId)
          }
        }}
      />
    </section>
  )
}
