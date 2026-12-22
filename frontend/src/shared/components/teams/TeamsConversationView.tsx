import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { List, type RowComponentProps } from 'react-window'
import { useTranslation } from 'react-i18next'

import {
  getTeamsApi,
  type TeamsConversationDetailDto,
  type TeamsConversationSummaryDto,
  type TeamsMeetingContextResponse,
  type TeamsMessageDto,
  type TeamsMessageLayout,
  type TeamsOutboundItemDto,
  type TeamsOutboundListResponse,
  type TeamsOutboundAttachmentRef,
  type TeamsOutboundMentionInput,
  type TeamsSendMessageBody
} from '@shared/api/teams'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Calendar,
  CalendarIcon,
  CheckCheckIcon,
  CirclePause,
  Clock,
  ExternalLinkIcon,
  FileTextIcon,
  Loader2,
  Maximize2Icon,
  MessageSquareMoreIcon,
  PanelRightIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlert,
  TriangleAlert,
  UsersIcon,
  X
} from '@shared/components/icons'
import { Segments } from '@shared/components/search/SearchRow'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@shared/components/ui/dialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ListRow } from '@shared/components/ui/ListRow'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { openExternalUrl } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useCalendarFocus } from '@shared/state/calendar-focus'
import { useTeamsWorkspace } from '@shared/state/teams'
import {
  hideChatModal,
  startTeamsChatWithPrompt,
  useAIChatPanel
} from '@shared/state/ai-chat-panel'
import { toastSuccess } from '@shared/state/toast'

import { TEAMS_LOCAL_REFRESH_MS, usePageVisible, useTeamsStatus } from './hooks'
import { TeamsAiSidebar } from './TeamsAiSidebar'
import { TeamsAvatar } from './TeamsAvatar'
import { TeamsComposer } from './TeamsComposer'
import { TeamsIconButton } from './TeamsIconButton'
import { TeamsMembersPopover } from './TeamsMembersPopover'
import { TeamsMessageItem, TeamsSystemEventsGroup } from './TeamsMessageItem'
import {
  TeamsCreateMatterFromMessageDialog,
  TeamsLinkMessageToMatterDialog,
  type TeamsMatterActionTarget
} from './TeamsMessageMatterActions'
import { TeamsOutboundItem } from './TeamsOutboundItem'
import { TeamsSearchInput } from './TeamsSearchInput'
import { TeamsStreamKeeper } from './TeamsStreamKeeper'
import { TeamsTranscriptViewer } from './TeamsTranscriptViewer'
import {
  buildTeamsStreamRows,
  cleanTeamsHumanLabel,
  formatFreshnessSeconds,
  formatTeamsDayLabel,
  formatTeamsTimestamp,
  redactTeamsSensitiveUrls,
  teamsSearchSegments,
  useOptionalNavigate,
  type TeamsStreamRow
} from './teamsMessageHelpers'
import { describeTeamsSendError } from './teamsSendErrors'
import { useTeamsStreamScroll, type TeamsStreamTarget } from './teamsStreamScroll'

export interface TeamsConversationViewProps {
  host: 'tab' | 'drawer'
  conversationId: string
  focusMessageId?: number | null
  focusThreadRootId?: number | null
  onOpenInTab?: (conversationId: string, messageId?: number | null) => void
  onTitleResolved?: (conversationId: string, title: string) => void
}

const DEFAULT_STREAM_HEIGHT = 520

interface StreamRowProps {
  rows: readonly TeamsStreamRow[]
  messagesById: ReadonlyMap<number, TeamsMessageDto>
  highlightedId: number | null
  compact: boolean
  messageLayout: TeamsMessageLayout
  avatarRefreshNonce: number
  expandedReplies: ReadonlySet<number>
  onToggleReplies: (messageId: number) => void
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
  onPreviewImage: (src: string, alt: string) => void
  onOpenLibraryFile: (fileId: string) => void
  onCancelOutbound: (outboundId: string) => void
  onRetryOutbound: (outboundId: string, audienceConfirmed?: boolean) => void
  onDiscardOutbound: (outboundId: string) => void
}

function StreamVirtualRow({
  index,
  style,
  rows,
  messagesById,
  highlightedId,
  compact,
  messageLayout,
  avatarRefreshNonce,
  expandedReplies,
  onToggleReplies,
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
  onPreviewImage,
  onOpenLibraryFile,
  onCancelOutbound,
  onRetryOutbound,
  onDiscardOutbound
}: RowComponentProps<StreamRowProps>): React.ReactElement {
  const { t, i18n } = useTranslation()
  const row = rows[index]

  return (
    // List 按序号给 key。前面插进更早的消息后，行里自己的状态会串到别的消息上，所以这里按行给。
    <div key={row.key} style={style} data-teams-stream-row={row.key}>
      {row.type === 'loadOlder' ? (
        <div className="flex justify-center py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            pending={loadingOlder}
            onClick={onLoadOlder}
            className="text-ink-fg-2"
          >
            <ArrowUpIcon />
            {t('teams.stream.loadOlder')}
          </Button>
        </div>
      ) : row.type === 'dayDivider' ? (
        <div className="flex items-center gap-3 px-5 py-2.5">
          <div className="h-px flex-1 bg-[var(--hairline)]" />
          <span className="text-aux tabular-nums text-ink-fg-2">
            {formatTeamsDayLabel(row.timestampMs, i18n.language, {
              today: t('teams.message.today'),
              yesterday: t('teams.message.yesterday')
            })}
          </span>
          <div className="h-px flex-1 bg-[var(--hairline)]" />
        </div>
      ) : row.type === 'unreadDivider' ? (
        <div data-testid="teams-unread-divider" className="flex items-center gap-3 px-5 py-2">
          <div className="h-px flex-1 bg-coral/30" />
          <span className="text-aux font-medium text-coral">{t('teams.stream.unreadDivider')}</span>
          <div className="h-px flex-1 bg-coral/30" />
        </div>
      ) : row.type === 'systemGroup' ? (
        <TeamsSystemEventsGroup events={row.events} />
      ) : row.type === 'outbound' ? (
        <TeamsOutboundItem
          outbound={row.outbound}
          nowMs={nowMs}
          quotedMessage={
            row.outbound.quotedMessageId !== null
              ? (messagesById.get(row.outbound.quotedMessageId) ?? null)
              : null
          }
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
          repliesExpanded={expandedReplies.has(row.message.messageId)}
          onToggleReplies={onToggleReplies}
          onJumpToMessage={onJumpToMessage}
          onQuoteReply={onQuoteReply}
          onThreadReply={onThreadReply}
          onAiDraftReply={onAiDraftReply}
          onRecallMessage={onRecallMessage}
          onCreateMatter={onCreateMatter}
          onLinkMatter={onLinkMatter}
          onPreviewImage={onPreviewImage}
          onOpenLibraryFile={onOpenLibraryFile}
        />
      )}
    </div>
  )
}

const rowHasMessage = (row: TeamsStreamRow, messageId: number): boolean =>
  row.type === 'message' &&
  (row.message.messageId === messageId ||
    row.message.replies?.some((reply) => reply.messageId === messageId))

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
  const [draftOverride, setDraftOverride] = useState<{
    text: string
    nonce: number
    mentions?: TeamsOutboundMentionInput[]
    attachments?: TeamsOutboundAttachmentRef[]
    proposedOutboundId?: string | null
    append?: boolean
  } | null>(null)
  const [drawerSidebarOpen, setDrawerSidebarOpen] = useState(false)
  const [unconsumedProposalCount, setUnconsumedProposalCount] = useState<number | null>(null)
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null)
  /** 点了「刷新」，不含每几秒一次的自动读取。 */
  const [refreshing, setRefreshing] = useState(false)
  const [convSearchOpen, setConvSearchOpen] = useState(false)
  const [convSearchInput, setConvSearchInput] = useState('')
  const [debouncedConvSearch, setDebouncedConvSearch] = useState('')
  const [convSearchIncludeRemote, setConvSearchIncludeRemote] = useState(false)
  const [membersOpen, setMembersOpen] = useState(false)
  const [expandedReplies, setExpandedReplies] = useState<ReadonlySet<number>>(() => new Set())
  /** 让消息流停到某处的请求，每次换一个 id。 */
  const [jump, setJump] = useState<{ id: number; to: 'entry' | 'tail' | number }>({
    id: 0,
    to: initialFocus ?? 'entry'
  })
  /** 用户看到过的最后一条，之后来的才算新消息。 */
  const [caughtUpId, setCaughtUpId] = useState(0)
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

  const seenSentIdsRef = useRef<Set<string>>(new Set())

  // query-optional: 同步状态为增强提示，读取失败时不阻断会话消息浏览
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

  const rosterHydratedConvRef = useRef<string | null>(null)
  const convData = convQ.data
  useEffect(() => {
    if (
      !canPoll ||
      !convData ||
      convData.chatType === 'notes' ||
      convData.chatType === 'oneOnOne' ||
      (convData.rosterKnown && convData.members.length > 0) ||
      rosterHydratedConvRef.current === conversationId ||
      typeof api.listMembers !== 'function'
    ) {
      return
    }
    let cancelled = false
    rosterHydratedConvRef.current = conversationId
    void Promise.resolve(api.listMembers(conversationId, false))
      .then((res) => {
        if (cancelled) return
        if (res && Array.isArray(res.items) && res.items.length > 0) {
          qc.setQueryData(['teams', 'members', conversationId], res)
          void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
        }
      })
      .catch(() => {
        if (!cancelled && rosterHydratedConvRef.current === conversationId) {
          rosterHydratedConvRef.current = null
        }
      })
    return () => {
      cancelled = true
    }
  }, [canPoll, convData, conversationId, api, qc])

  const messagesQ = useQuery({
    queryKey: qk.teams.messages(conversationId, aroundMessageId),
    queryFn: () =>
      api.listMessages(conversationId, {
        around: aroundMessageId ?? undefined,
        limit: 50
      }),
    staleTime: 10_000,
    refetchInterval: (query) => {
      const data = query.state.data
      if (!canPoll || data?.hasNewer) return false
      // A non-null bridgeStatus means this read also goes to Teams, so keep it infrequent.
      return data && data.bridgeStatus === null ? TEAMS_LOCAL_REFRESH_MS : 15_000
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
  const messagesById = useMemo(() => {
    const map = new Map<number, TeamsMessageDto>()
    for (const m of messages) {
      map.set(m.messageId, m)
      if (m.replies) {
        for (const r of m.replies) map.set(r.messageId, r)
      }
    }
    return map
  }, [messages])

  useEffect(() => {
    if (!convSearchOpen) return
    const timer = window.setTimeout(() => setDebouncedConvSearch(convSearchInput.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [convSearchInput, convSearchOpen])

  const convSearchQ = useQuery({
    queryKey: ['teams', 'conv-search', conversationId, debouncedConvSearch, convSearchIncludeRemote],
    queryFn: () =>
      api.search({
        q: debouncedConvSearch,
        conversationId,
        limit: 20,
        includeRemote: convSearchIncludeRemote
      }),
    enabled:
      convSearchOpen &&
      debouncedConvSearch.length > 0 &&
      typeof api.search === 'function',
    staleTime: 15_000
  })

  const composerInjection = useTeamsWorkspace((s) => s.composerInjection)
  const consumeComposerInjection = useTeamsWorkspace((s) => s.consumeComposerInjection)
  useEffect(() => {
    if (!composerInjection || composerInjection.conversationId !== conversationId) return
    consumeComposerInjection(composerInjection.nonce)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraftOverride((prev) => ({
      text: composerInjection.bodyMarkdown,
      nonce: (prev?.nonce ?? 0) + 1,
      mentions: composerInjection.mentions,
      attachments: composerInjection.attachments,
      proposedOutboundId: composerInjection.proposedOutboundId ?? null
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
    lastMessageId: number | null
  }>({ captured: false, unreadAfterId: null, lastMessageId: null })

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
      unreadAfterId: wasUnread ? wm : null,
      lastMessageId: convQ.data.lastMessageId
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

  const messageLayout: TeamsMessageLayout = status?.messageLayout ?? 'split'
  const entryKnown = entryHorizon.captured || convQ.isError
  const jumpTarget = useMemo<TeamsStreamTarget | null>(() => {
    const { to } = jump
    if (to === 'tail') return 'tail'
    if (to !== 'entry') {
      const row = streamRows.find((r) => rowHasMessage(r, to))
      return row ? { key: row.key, align: 'center' } : null
    }
    if (!entryKnown) return null
    const divider = streamRows.find((r) => r.type === 'unreadDivider')
    return divider ? { key: divider.key, align: 'start' } : 'tail'
  }, [jump, streamRows, entryKnown])
  const stream = useTeamsStreamScroll({
    rows: streamRows,
    hasNewer,
    request: {
      id: jump.id,
      target: jumpTarget,
      settled: typeof jump.to === 'number' || !messagesQ.isFetching
    }
  })
  const { arrived, tailExposed, farFromTail } = stream.edge
  const userInteractedScrollRef = useRef(false)

  const newestId = messages.at(-1)?.messageId ?? 0
  if ((tailExposed || !arrived) && newestId > 0 && caughtUpId !== newestId) {
    setCaughtUpId(newestId)
  }
  const newMessageCount = messages.filter(
    (m) =>
      m.messageId > caughtUpId &&
      !m.isFromMe &&
      m.deletedAtMs === null &&
      m.kind !== 'system' &&
      m.kind !== 'call'
  ).length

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
      setHighlightedId(targetMessageId)
      setJump((prev) => ({ id: prev.id + 1, to: targetMessageId }))
      if (!streamRows.some((r) => rowHasMessage(r, targetMessageId))) {
        setAroundMessageId(targetMessageId)
      }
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

  const pageVisible = usePageVisible()
  // 会话信息可能比消息先读到新的一条，那一条还没画出来，不能标为已看。
  const messagesUpToDate =
    messagesQ.dataUpdatedAt >= convQ.dataUpdatedAt ||
    convQ.data?.lastMessageId === entryHorizon.lastMessageId
  const exposedMessageId = messagesUpToDate ? targetSeenMessageId : maxLoadedMessageId
  const localSeenSentRef = useRef<string | null>(null)
  useEffect(() => {
    if (!tailExposed || !pageVisible) return
    if (!convQ.data || exposedMessageId === null) return
    const alreadySeen = Math.max(
      convQ.data.localSeenThroughId ?? 0,
      convQ.data.serverReadHorizonId ?? 0
    )
    if (
      exposedMessageId <= alreadySeen &&
      !convQ.data.isUnread &&
      convQ.data.unreadMentionCount <= 0
    ) {
      return
    }
    const key = `${conversationId}:${exposedMessageId}`
    if (localSeenSentRef.current === key) return
    localSeenSentRef.current = key
    const autoSync = status?.autoMarkReadOnView === true
    void Promise.resolve(
      api.markSeen(conversationId, { messageId: exposedMessageId, syncToTeams: autoSync })
    )
      .then((res) => {
        if (!res) return
        applySeenToCaches(
          res.localSeenThroughId ?? exposedMessageId,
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
    exposedMessageId,
    pageVisible,
    status?.autoMarkReadOnView,
    tailExposed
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

  const refresh = (): void => {
    bumpAvatarRefresh()
    setRefreshing(true)
    void Promise.all([convQ.refetch(), messagesQ.refetch(), outboundQ.refetch()]).finally(() =>
      setRefreshing(false)
    )
  }

  let freshnessLabel = t('teams.freshness.quasiRealtime')
  let freshnessTone: StatusTextTone = 'neutral'
  if (status?.authState === 'REAUTH_REQUIRED' || status?.authState === 'AUTH_REQUIRED') {
    freshnessLabel = t('teams.freshness.reauthRequired')
    freshnessTone = 'warn'
  } else if (status?.syncPaused) {
    freshnessLabel = t('teams.freshness.paused')
    freshnessTone = 'warn'
  } else if (status?.circuitState === 'OPEN') {
    freshnessLabel = t('teams.freshness.throttled')
    freshnessTone = 'warn'
  } else if (freshnessSec !== null) {
    freshnessLabel =
      freshnessSec < 10
        ? t('teams.freshness.justSynced')
        : freshnessSec < 60
          ? t('teams.freshness.secondsAgo', { seconds: freshnessSec })
          : freshnessSec < 3600
            ? t('teams.freshness.minutesAgo', { minutes: Math.floor(freshnessSec / 60) })
            : freshnessSec < 86400
              ? t('teams.freshness.hoursAgo', { hours: Math.floor(freshnessSec / 3600) })
              : t('teams.freshness.daysAgo', { days: Math.floor(freshnessSec / 86400) })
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

  const revealTail = useCallback((): void => {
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
    setCaughtUpId(Number.MAX_SAFE_INTEGER)
    setJump((prev) => ({ id: prev.id + 1, to: 'tail' }))
  }, [aroundMessageId, hasNewer, messages])

  const sendMutation = useMutation({
    mutationFn: (body: TeamsSendMessageBody) => api.sendMessage(conversationId, body),
    onSuccess: (created) => {
      upsertOutboundCache(created)
      revealTail()
      toastSuccess(t('teams.composer.sendQueuedToast'))
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
      void qc.invalidateQueries({ queryKey: ['teams', 'conversations'] })
    },
    onError: (error) => {
      toastFailure({
        title: t('teams.composer.sendFailed'),
        error,
        t,
        detail: describeTeamsSendError(error, t).message
      })
    }
  })

  const cancelOutboundMutation = useMutation({
    mutationFn: (outboundId: string) => api.cancelOutbound(outboundId),
    onSuccess: (updated) => {
      upsertOutboundCache(updated)
      if (updated.bodyMarkdown.trim().length > 0 || updated.attachments?.length) {
        setDraftOverride((prev) => ({
          text: updated.bodyMarkdown,
          nonce: (prev?.nonce ?? 0) + 1,
          attachments: updated.attachments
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
    mutationFn: (vars: { outboundId: string; audienceConfirmed?: boolean }) =>
      vars.audienceConfirmed
        ? api.retryOutbound(vars.outboundId, { audienceConfirmed: true })
        : api.retryOutbound(vars.outboundId),
    onSuccess: (updated) => {
      upsertOutboundCache(updated)
      toastSuccess(t('teams.outbound.retriedToast'))
      void qc.invalidateQueries({ queryKey: outboundQueryKey })
    },
    onError: (error) => {
      toastFailure({
        title: t('teams.outbound.retryFailed'),
        error,
        t,
        detail: describeTeamsSendError(error, t).message
      })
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

  const toggleReplies = useCallback((messageId: number): void => {
    setExpandedReplies((prev) => {
      const next = new Set(prev)
      if (!next.delete(messageId)) next.add(messageId)
      return next
    })
  }, [])

  const handleThreadReply = useCallback((rootMessageId: number, preview: string): void => {
    setReplyRootId(rootMessageId)
    setReplyThreadPreview(preview)
  }, [])

  const fallbackTitle = t(`teams.untitled.${chatType}`, {
    defaultValue: t('teams.untitled.default')
  })
  const convTitle =
    cleanTeamsHumanLabel(conv?.displayName) || cleanTeamsHumanLabel(conv?.topic) || fallbackTitle
  const insightsCount =
    (unconsumedProposalCount ?? outboundItems.filter((item) => item.status === 'proposed').length) +
    (conv?.openAttentionCount ?? 0)

  const handleAiDraftReply = useCallback(
    (msg: TeamsMessageDto): void => {
      const prompt = t('teams.message.aiDraftReplyPrompt', {
        messageId: msg.messageId
      })
      startTeamsChatWithPrompt(
        {
          conversationId,
          title: convTitle,
          chatType,
          targetMessage: {
            messageId: msg.messageId,
            threadRootId: msg.threadRootId,
            senderName: msg.senderName,
            sentAtMs: msg.sentAtMs,
            excerpt: redactTeamsSensitiveUrls(msg.contentText || '').slice(0, 280)
          }
        },
        prompt,
        true,
        { preferSidebar: true }
      )
    },
    [chatType, convTitle, conversationId, t]
  )

  const rowProps: StreamRowProps = {
    rows: streamRows,
    messagesById,
    highlightedId,
    compact: isDrawer,
    messageLayout,
    avatarRefreshNonce,
    expandedReplies,
    onToggleReplies: toggleReplies,
    loadingOlder,
    nowMs,
    cancellingId: cancelOutboundMutation.isPending ? (cancelOutboundMutation.variables ?? null) : null,
    retryingId: retryOutboundMutation.isPending
      ? (retryOutboundMutation.variables?.outboundId ?? null)
      : null,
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
    onPreviewImage: (src, alt) => setPreviewImage({ src, alt }),
    onOpenLibraryFile: (fileId) =>
      navigate?.({ to: '/library', search: { file: fileId } as never }),
    onCancelOutbound: (id) => cancelOutboundMutation.mutate(id),
    onRetryOutbound: (outboundId, audienceConfirmed) =>
      retryOutboundMutation.mutate({ outboundId, audienceConfirmed }),
    onDiscardOutbound: (id) => discardOutboundMutation.mutate(id)
  }

  return (
    <section
      data-teams-host={host}
      data-testid="teams-conversation-view"
      aria-label={convTitle}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Header */}
      <header
        className={cn(
          'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--hairline)]',
          isDrawer ? 'px-3 py-2.5' : 'px-5 py-3'
        )}
      >
        <div className="flex min-w-0 flex-[1_1_240px] items-center gap-3">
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
            <div className={cn('flex items-center gap-x-2', isDrawer && 'flex-wrap')}>
              <h2 className="min-w-0 truncate text-lead font-semibold text-ink-fg">{convTitle}</h2>
              <StatusText className="shrink-0">{chatTypeLabel.text}</StatusText>
              {policyLabel && conv?.syncPolicyEffective !== 'full' && (
                <StatusText data-testid="teams-partial-sync-badge" className="shrink-0">
                  {policyLabel.text}
                </StatusText>
              )}
              {conv?.hasExternalMembers && (
                <HoverTip asChild text={t('teams.header.externalMembersTip')}>
                  <StatusText tone="warn" icon={<ShieldAlert />} className="shrink-0 font-medium">
                    {t('teams.header.external')}
                  </StatusText>
                </HoverTip>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-2 text-aux text-ink-fg-2">
              {conv && conv.memberCount > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (chatType !== 'notes') setMembersOpen(true)
                  }}
                  className={cn(
                    '-ml-1.5 h-6 px-1.5 font-normal tabular-nums text-ink-fg-2',
                    chatType === 'notes' &&
                      'cursor-default hover:bg-transparent hover:text-ink-fg-2'
                  )}
                >
                  <UsersIcon />
                  {t('teams.header.memberCount', { count: conv.memberCount })}
                </Button>
              )}
              <StatusText
                data-testid="teams-freshness-indicator"
                tone={refreshing ? 'neutral' : freshnessTone}
                icon={
                  refreshing ? (
                    <Loader2 className="animate-spin" />
                  ) : status?.syncPaused ? (
                    <CirclePause />
                  ) : (
                    <Clock />
                  )
                }
                className="tabular-nums"
              >
                {refreshing ? t('teams.header.refreshing') : freshnessLabel}
              </StatusText>
            </div>
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <TeamsIconButton
            data-testid="teams-conv-search-toggle"
            label={t('teams.convSearch.toggleTip')}
            aria-pressed={convSearchOpen}
            active={convSearchOpen}
            onClick={() => setConvSearchOpen((v) => !v)}
          >
            <SearchIcon />
          </TeamsIconButton>

          {chatType !== 'notes' && (
            <TeamsMembersPopover
              conversationId={conversationId}
              chatType={chatType}
              initialMembers={conv?.members ?? []}
              memberCount={conv?.memberCount ?? 0}
              teamsWebUrl={conv?.teamsWebUrl}
              avatarRefreshNonce={avatarRefreshNonce}
              open={membersOpen}
              onOpenChange={setMembersOpen}
              onMentionMember={(member) => {
                const label = cleanTeamsHumanLabel(member.displayName) || member.email?.trim()
                if (!label) return
                setDraftOverride((prev) => ({
                  text: `@${label} `,
                  nonce: (prev?.nonce ?? 0) + 1,
                  append: true,
                  mentions: [
                    {
                      mentionType: member.isBot ? 'bot' : 'person',
                      mri: member.mri,
                      displayName: label
                    }
                  ]
                }))
              }}
              onOpenOneOnOne={(dmConvId) => {
                if (isDrawer && onOpenInTab) onOpenInTab(dmConvId, null)
                else useTeamsWorkspace.getState().selectConversation(dmConvId)
              }}
            >
              <span className="inline-flex">
                <TeamsIconButton
                  data-testid="teams-members-toggle"
                  label={t('teams.members.toggleTip')}
                  aria-expanded={membersOpen}
                  active={membersOpen}
                  onClick={() => setMembersOpen((v) => !v)}
                >
                  <UsersIcon />
                </TeamsIconButton>
              </span>
            </TeamsMembersPopover>
          )}

          {targetSeenMessageId !== null && (
            <TeamsIconButton
              data-testid="teams-mark-read-sync-btn"
              label={t('teams.header.markReadSync')}
              pending={markReadMutation.isPending}
              onClick={() => markReadMutation.mutate()}
            >
              <CheckCheckIcon />
            </TeamsIconButton>
          )}

          <OverflowMenu
            // 侧窗的层级比 portal 出去的菜单高。
            portal={!isDrawer}
            items={[
              {
                kind: 'action',
                id: 'refresh',
                testId: 'teams-refresh-btn',
                label: t('teams.header.refreshTip'),
                icon: <RefreshCwIcon size={16} />,
                onSelect: refresh
              },
              ...(conv?.teamsWebUrl
                ? [
                    {
                      kind: 'action' as const,
                      id: 'open-in-teams',
                      testId: 'teams-open-native-btn',
                      label: t('teams.header.openInTeams'),
                      icon: <ExternalLinkIcon size={16} />,
                      onSelect: () => openExternalUrl(conv.teamsWebUrl)
                    }
                  ]
                : [])
            ]}
          />

          {isDrawer && onOpenInTab && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-drawer-open-tab-btn"
              onClick={() => onOpenInTab(conversationId, focusMessageId)}
              className="px-2 text-ink-fg-2"
            >
              <Maximize2Icon />
              {t('teams.drawer.openInTab')}
            </Button>
          )}

          <TeamsIconButton
            data-testid="teams-ai-sidebar-toggle"
            label={t('teams.aiSidebar.toggle')}
            aria-pressed={sidebarOpen}
            active={sidebarOpen}
            onClick={toggleSidebar}
            className="relative"
          >
            <PanelRightIcon />
            {!sidebarOpen && insightsCount > 0 && (
              <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-coral/100 px-1 text-micro leading-none tabular-nums text-accent-fg">
                {insightsCount > 99 ? '99+' : insightsCount}
              </span>
            )}
          </TeamsIconButton>
        </div>
      </header>

      {convSearchOpen && (
        <div
          data-testid="teams-conv-search-bar"
          className={cn(
            'shrink-0 border-b py-2 [border-color:var(--hairline)]',
            isDrawer ? 'px-3' : 'px-5'
          )}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <TeamsSearchInput
              data-testid="teams-conv-search-input"
              value={convSearchInput}
              onValueChange={setConvSearchInput}
              placeholder={t('teams.convSearch.placeholder')}
              className="min-w-[160px] flex-1"
            />
            <label className="inline-flex cursor-pointer items-center gap-2 text-aux text-ink-fg-2">
              <Checkbox
                checked={convSearchIncludeRemote}
                onCheckedChange={(checked) => setConvSearchIncludeRemote(checked === true)}
              />
              {t('teams.convSearch.searchRemote')}
            </label>
            <TeamsIconButton
              data-testid="teams-conv-search-close"
              label={t('teams.convSearch.closeTip')}
              onClick={() => {
                setConvSearchOpen(false)
                setConvSearchInput('')
                setDebouncedConvSearch('')
              }}
            >
              <X />
            </TeamsIconButton>
          </div>
          {debouncedConvSearch.length > 0 && (
            <div className="-mx-2 mt-2 max-h-48 overflow-y-auto scrollbar-thin">
              {convSearchQ.isPending || convSearchQ.isFetching ? (
                <StatusText icon={<Loader2 className="animate-spin" />} className="px-2 py-1">
                  {t('common.loading')}
                </StatusText>
              ) : convSearchQ.isError ? (
                <p className="px-2 py-1 text-aux text-fail">{t('teams.convSearch.errorTitle')}</p>
              ) : (convSearchQ.data?.items.length ?? 0) === 0 ? (
                <p className="px-2 py-1 text-aux text-ink-fg-2">
                  {t('teams.convSearch.noResults')}
                </p>
              ) : (
                <>
                  <p className="px-2 pb-1 text-aux text-ink-fg-2">
                    {t('teams.convSearch.resultCount', {
                      count: convSearchQ.data?.items.length ?? 0
                    })}
                  </p>
                  {(convSearchQ.data?.items ?? []).map((hit) => (
                    <ListRow
                      key={`${hit.messageId}-${hit.sentAtMs}`}
                      data-testid="teams-conv-search-hit"
                      onOpen={() => handleJumpToMessage(hit.messageId)}
                      title={
                        <>
                          <span className="mr-1.5 font-medium">
                            {cleanTeamsHumanLabel(hit.senderName) ||
                              t('teams.message.unknownSender')}
                          </span>
                          <span className="text-ink-fg-1">
                            <Segments
                              parts={teamsSearchSegments(
                                redactTeamsSensitiveUrls(hit.snippet || hit.contentText)
                              )}
                            />
                          </span>
                        </>
                      }
                      meta={formatTeamsTimestamp(hit.sentAtMs, i18n.language)}
                      className="px-2 py-1.5"
                    />
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {conv?.accessStatus === 'forbidden' && (
        <div
          className={cn(
            'shrink-0 border-b py-2 [border-color:var(--hairline)]',
            isDrawer ? 'px-3' : 'px-5'
          )}
        >
          <p className="flex items-start gap-1.5 text-aux text-warn">
            <TriangleAlert size={14} className="mt-[3px] shrink-0" aria-hidden="true" />
            {t('teams.header.forbiddenNotice')}
          </p>
        </div>
      )}

      {chatType === 'meeting' &&
        (meetingCtx?.linkedEvent || (meetingCtx?.transcriptsCount ?? 0) > 0) && (
          <div
            data-testid="teams-meeting-reverse-bar"
            className={cn(
              'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b py-2 text-aux [border-color:var(--hairline)]',
              isDrawer ? 'px-3' : 'px-5'
            )}
          >
            <div className="flex min-w-0 flex-[1_1_240px] flex-wrap items-center gap-x-2 text-ink-fg-2">
              <Calendar size={14} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate font-medium text-ink-fg">
                {meetingCtx?.linkedEvent?.summary || convTitle}
              </span>
              {meetingCtx?.linkedEvent?.dtstart &&
                Number.isFinite(Date.parse(meetingCtx.linkedEvent.dtstart)) && (
                  <span className="shrink-0 tabular-nums">
                    {formatTeamsTimestamp(
                      Date.parse(meetingCtx.linkedEvent.dtstart),
                      i18n.language
                    )}
                  </span>
                )}
              {(meetingCtx?.transcriptsCount ?? 0) > 0 && (
                <span className="shrink-0 tabular-nums">
                  {t('teams.meeting.transcriptCountBadge', {
                    count: meetingCtx?.transcriptsCount ?? 0
                  })}
                </span>
              )}
            </div>
            <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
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
                >
                  <CalendarIcon />
                  {t('teams.meeting.viewInCalendar')}
                </Button>
              )}
              {meetingCtx?.latestTranscriptId != null && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="teams-meeting-view-transcript-btn"
                  onClick={() => setActiveTranscriptId(meetingCtx.latestTranscriptId)}
                >
                  <FileTextIcon />
                  {t('teams.meeting.viewTranscript')}
                </Button>
              )}
            </div>
          </div>
        )}

      <div className={cn('flex min-h-0 flex-1', isDrawer ? 'flex-col' : 'flex-row')}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Virtualized Message Stream */}
          <div
            // 列表的高度取自这一层，所以侧窗里要给定值：外层限高就伸缩填满，不限高就是 380。
            className={cn(
              'relative',
              isDrawer ? 'h-[380px] min-h-[240px] shrink grow' : 'min-h-0 flex-1'
            )}
            onWheel={() => {
              userInteractedScrollRef.current = true
            }}
            onPointerDown={() => {
              userInteractedScrollRef.current = true
            }}
            onScrollCapture={stream.onScroll}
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
                icon={<MessageSquareMoreIcon size={20} active={false} />}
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
                rowComponent={StreamVirtualRow}
                rowCount={streamRows.length}
                rowHeight={stream.rowHeight}
                rowProps={rowProps}
                defaultHeight={isDrawer ? 300 : DEFAULT_STREAM_HEIGHT}
                onRowsRendered={() => {
                  if (
                    arrived &&
                    userInteractedScrollRef.current &&
                    stream.isNearTop() &&
                    hasOlder &&
                    !loadingOlder
                  ) {
                    void loadOlder()
                  }
                }}
                className="scrollbar-thin"
                // 位置由 useTeamsStreamScroll 管，浏览器自带的滚动锚定会和它抢。
                style={{ height: '100%', overflowAnchor: 'none' }}
              >
                <TeamsStreamKeeper {...stream.keeper} />
              </List>
            )}
            {(farFromTail || newMessageCount > 0) && streamRows.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="teams-scroll-to-bottom-btn"
                onClick={revealTail}
                className="glass-pop absolute bottom-3 right-4 z-10 rounded-full"
              >
                <ArrowDownIcon />
                {newMessageCount > 0
                  ? t('teams.stream.scrollToBottomNew', { count: newMessageCount })
                  : t('teams.stream.scrollToBottom')}
              </Button>
            )}
          </div>

          {/* Shared M2 Markdown Composer */}
          <TeamsComposer
            conversationId={conversationId}
            conversationTitle={convTitle}
            chatType={chatType}
            memberCount={conv?.memberCount}
            hasExternalMembers={conv?.hasExternalMembers}
            rosterKnown={conv?.rosterKnown}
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
              void qc.invalidateQueries({ queryKey: ['teams', 'conversations'] })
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
            messages={messages}
            compact={isDrawer}
            focusMessageId={focusMessageId}
            focusThreadRootId={focusThreadRootId}
            unreadAfterId={entryHorizon.unreadAfterId}
            onJumpToMessage={handleJumpToMessage}
            onInsertDraft={(draft) => {
              setDraftOverride((prev) => ({
                text: draft.bodyMarkdown,
                nonce: (prev?.nonce ?? 0) + 1,
                mentions: draft.mentions,
                attachments: draft.attachments,
                proposedOutboundId: draft.outboundId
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
            onUnconsumedProposalCountChange={setUnconsumedProposalCount}
            onOutboundMutated={() => {
              revealTail()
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

      <Dialog
        open={previewImage !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewImage(null)
        }}
      >
        <DialogContent dismiss="free" data-testid="teams-image-lightbox" className="max-w-4xl p-4">
          <DialogTitle className="truncate pr-6 text-body">
            {previewImage?.alt ?? t('teams.message.zoomPreview')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('teams.message.zoomPreview')}
          </DialogDescription>
          {previewImage && (
            <img
              src={previewImage.src}
              alt={previewImage.alt}
              className="mx-auto max-h-[78vh] w-auto max-w-full rounded-[var(--r-ctl)] object-contain"
            />
          )}
        </DialogContent>
      </Dialog>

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
