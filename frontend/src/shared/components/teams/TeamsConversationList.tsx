import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window'
import { useTranslation } from 'react-i18next'
import {
  getTeamsApi,
  getTeamsPreloadApi,
  unwrapTeamsIpcAction,
  type TeamsApi,
  type TeamsChatTypeFilter,
  type TeamsConversationSummaryDto,
  type TeamsSearchHitDto,
  type TeamsStatusFilter
} from '@shared/api/teams'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import {
  AtSign,
  ChevronDown,
  HashIcon,
  KeyRoundIcon,
  Loader2,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  TriangleAlert
} from '@shared/components/icons'
import { Segments } from '@shared/components/search/SearchRow'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ListRow } from '@shared/components/ui/ListRow'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { formatRelativeTime } from '@shared/format'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { AUTH_REMIND_DAYS } from '@shared/lib/davmailThresholds'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import { useTeamsWorkspace } from '@shared/state/teams'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'
import { authExpiryLabel } from '@shared/components/davmail/reauthUi'

import { TEAMS_LOCAL_REFRESH_MS, useTeamsIpcStatus, useTeamsStatus } from './hooks'
import { TeamsAvatar } from './TeamsAvatar'
import { TeamsChannelsPopover } from './TeamsChannelsPopover'
import { TeamsListTime } from './TeamsListTime'
import { TeamsSearchInput } from './TeamsSearchInput'
import {
  cleanTeamsHumanLabel,
  redactTeamsSensitiveUrls,
  teamsSearchSegments
} from './teamsMessageHelpers'

const STATUS_FILTERS: readonly TeamsStatusFilter[] = ['all', 'attention', 'mentions', 'unread']
const CHAT_TYPES: readonly TeamsChatTypeFilter[] = ['oneOnOne', 'group', 'channel', 'meeting']

/**
 * 接口一次只收一个筛选值。状态和类型都选了时，按状态取完每一页，再在这里按类型挑：
 * 只取第一页会漏掉排在后面的会话。
 * 返回值要带 items：TeamsConversationView 标已读时按这个形状直接改缓存。
 */
async function listFiltered(
  api: TeamsApi,
  status: TeamsStatusFilter,
  chatType: TeamsChatTypeFilter | null
): Promise<{ items: TeamsConversationSummaryDto[] }> {
  if (status === 'all' || chatType === null) {
    const filter = status === 'all' ? (chatType ?? 'all') : status
    return api.listConversations({ filter, limit: 100 })
  }
  const items: TeamsConversationSummaryDto[] = []
  let cursor: string | undefined
  do {
    const page = await api.listConversations({ filter: status, limit: 200, cursor })
    items.push(...page.items.filter((conv) => conv.chatType === chatType))
    cursor = page.next_cursor ?? undefined
  } while (cursor !== undefined)
  return { items }
}

const HEADER_BUTTON = 'w-7 px-0 text-ink-fg-2'
const HEADER_BUTTON_ON = 'bg-ink-fg/[0.08] text-ink-fg'

interface ConvRowProps {
  items: readonly TeamsConversationSummaryDto[]
  selectedId: string | null
  avatarRefreshNonce: number
  onSelect: (conv: TeamsConversationSummaryDto) => void
}

function ConversationVirtualRow({
  index,
  style,
  items,
  selectedId,
  avatarRefreshNonce,
  onSelect
}: RowComponentProps<ConvRowProps>): React.ReactElement {
  const { t } = useTranslation()
  const conv = items[index]
  const selected = conv.conversationId === selectedId
  const fallbackTitle = t(`teams.untitled.${conv.chatType}`, {
    defaultValue: t('teams.untitled.default')
  })
  const convTitle =
    cleanTeamsHumanLabel(conv.displayName) || cleanTeamsHumanLabel(conv.topic) || fallbackTitle
  const isPartial =
    conv.syncPolicyEffective === 'mentions_only' || conv.syncPolicyEffective === 'metadata_only'
  const policyLabel = isPartial
    ? enumLabel(t, 'teams.policy', conv.syncPolicyEffective, { onUnknown: 'generic' })
    : null
  const hasMarks =
    conv.openAttentionCount > 0 || conv.unreadMentionCount > 0 || policyLabel !== null

  return (
    <div style={style}>
      <ListRow
        data-teams-conv-id={conv.conversationId}
        leading={
          <TeamsAvatar
            name={convTitle}
            seed={conv.conversationId}
            chatType={conv.chatType}
            avatarUrl={conv.avatarUrl}
            members={conv.avatarMembers}
            refreshNonce={avatarRefreshNonce}
            size="md"
          />
        }
        title={
          conv.openAttentionCount > 0 ? (
            <span className="font-semibold">{convTitle}</span>
          ) : (
            convTitle
          )
        }
        meta={conv.lastMessageAtMs ? <TeamsListTime ms={conv.lastMessageAtMs} /> : undefined}
        description={
          conv.hasDraft && conv.draftPreview ? (
            <>
              <span data-testid="teams-list-draft-prefix" className="mr-1 text-ink-fg">
                {t('teams.list.draftPrefix')}
              </span>
              {redactTeamsSensitiveUrls(conv.draftPreview)}
            </>
          ) : (
            redactTeamsSensitiveUrls(conv.lastMessagePreview) || t('teams.list.noPreview')
          )
        }
        unread={conv.isUnread}
        selected={selected}
        onOpen={() => onSelect(conv)}
      >
        {hasMarks && (
          <span className="flex flex-wrap items-center gap-x-2.5 pt-0.5">
            {conv.openAttentionCount > 0 && (
              <span
                data-testid="teams-conv-attention-badge"
                className="font-medium tabular-nums text-coral"
              >
                {t('teams.list.needsReply', { count: conv.openAttentionCount })}
              </span>
            )}
            {conv.unreadMentionCount > 0 && (
              <span className="inline-flex items-center gap-0.5 font-medium tabular-nums text-coral">
                <AtSign size={12} aria-hidden />
                {conv.unreadMentionCount}
              </span>
            )}
            {policyLabel !== null && (
              <span data-testid="teams-conv-partial-badge" className="text-ink-fg-2">
                {policyLabel.text}
              </span>
            )}
          </span>
        )}
      </ListRow>
    </div>
  )
}

export function TeamsConversationList(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()

  const filter = useTeamsWorkspace((s) => s.filter)
  const setFilter = useTeamsWorkspace((s) => s.setFilter)
  const chatType = useTeamsWorkspace((s) => s.chatType)
  const setChatType = useTeamsWorkspace((s) => s.setChatType)
  const searchQuery = useTeamsWorkspace((s) => s.searchQuery)
  const setSearchQuery = useTeamsWorkspace((s) => s.setSearchQuery)
  const selectedId = useTeamsWorkspace((s) => s.selectedConversationId)
  const selectConversation = useTeamsWorkspace((s) => s.selectConversation)
  const avatarRefreshNonce = useTeamsWorkspace((s) => s.avatarRefreshNonce)
  const bumpAvatarRefresh = useTeamsWorkspace((s) => s.bumpAvatarRefresh)

  const [remoteQuery, setRemoteQuery] = useState<string | null>(null)
  const [typeOpen, setTypeOpen] = useState(false)
  const typeButtonRef = useRef<HTMLButtonElement>(null)
  const [channelsOpen, setChannelsOpen] = useState(false)
  const autoSyncTriggeredRef = useRef(false)
  const debouncedQuery = useDebouncedValue(searchQuery.trim(), 220)
  const isSearchMode = debouncedQuery.length > 0
  const includeRemote = isSearchMode && remoteQuery === debouncedQuery

  const ipcQ = useTeamsIpcStatus()
  // query-optional: 同步状态条为增强提示，读取失败时不阻断会话列表
  const statusQ = useTeamsStatus({
    enabled: true,
    refetchIntervalMs: (d) => {
      if (!d || !d.enabled || d.syncPaused) return 15_000
      const p = d.syncProgress?.phase
      const active = p === 'discovering' || p === 'syncing_messages' || p === 'backfilling'
      const waitingInitial = d.connected && d.lastSyncAtMs === null
      return active || waitingInitial ? 1500 : 15_000
    }
  })
  const syncPaused = statusQ.data?.syncPaused ?? false
  const teamsEnabled = statusQ.data?.enabled ?? true
  const syncProgress = statusQ.data?.syncProgress ?? null
  const authState = ipcQ.data?.authState ?? statusQ.data?.authState ?? 'OK'
  const authDaysLeft = ipcQ.data?.authDaysLeft ?? statusQ.data?.authDaysLeft ?? null
  const needsReauth =
    authState === 'REAUTH_REQUIRED' ||
    authState === 'AUTH_REQUIRED' ||
    (authDaysLeft != null && authDaysLeft <= 0)
  const expiringSoon =
    !needsReauth && authDaysLeft != null && authDaysLeft > 0 && authDaysLeft <= AUTH_REMIND_DAYS

  const syncNowM = useMutation({
    mutationFn: async () => {
      bumpAvatarRefresh()
      if (typeof api.syncNow !== 'function') {
        return { triggered: false, alreadyRunning: false, syncProgress: null }
      }
      return api.syncNow()
    },
    onSuccess: (res) => {
      if (res.triggered) {
        toastSuccess(t('teams.sync.triggeredToast'))
      }
      void qc.invalidateQueries({ queryKey: qk.teams.status() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.sync.syncFailed'), error, t })
    }
  })

  const isSyncing =
    syncNowM.isPending ||
    syncProgress?.phase === 'discovering' ||
    syncProgress?.phase === 'syncing_messages' ||
    syncProgress?.phase === 'backfilling'

  useEffect(() => {
    if (
      !autoSyncTriggeredRef.current &&
      teamsEnabled &&
      statusQ.data?.connected &&
      !syncPaused &&
      statusQ.data?.lastSyncAtMs === null &&
      !isSyncing &&
      typeof api.syncNow === 'function'
    ) {
      autoSyncTriggeredRef.current = true
      void api
        .syncNow()
        .then(() => {
          void qc.invalidateQueries({ queryKey: qk.teams.status() })
        })
        .catch(() => {})
    }
  }, [
    teamsEnabled,
    statusQ.data?.connected,
    statusQ.data?.lastSyncAtMs,
    syncPaused,
    isSyncing,
    api,
    qc
  ])

  const statusLoaded = statusQ.data !== undefined
  const statusConversationCount = statusQ.data?.conversationCount
  const statusLastSyncAtMs = statusQ.data?.lastSyncAtMs
  const syncedConversations = syncProgress?.conversationsSynced
  const syncedMessages = syncProgress?.messagesSynced

  useEffect(() => {
    if (!statusLoaded) return
    void qc.invalidateQueries({ queryKey: ['teams', 'conversations'] })
  }, [
    qc,
    statusLoaded,
    statusConversationCount,
    statusLastSyncAtMs,
    syncedConversations,
    syncedMessages
  ])

  const convsQ = useQuery({
    queryKey: [...qk.teams.conversations(filter, ''), 'list', chatType],
    queryFn: () => listFiltered(api, filter, chatType),
    enabled: teamsEnabled,
    staleTime: TEAMS_LOCAL_REFRESH_MS,
    refetchInterval: !syncPaused && teamsEnabled ? TEAMS_LOCAL_REFRESH_MS : false,
    refetchIntervalInBackground: false
  })

  const searchQ = useQuery({
    queryKey: qk.teams.search(debouncedQuery, null, includeRemote),
    queryFn: () =>
      api.search({
        q: debouncedQuery,
        limit: 30,
        includeRemote
      }),
    enabled: teamsEnabled && isSearchMode,
    staleTime: 10_000
  })

  const togglePauseMutation = useMutation({
    mutationFn: async () => {
      const nextPaused = !syncPaused
      const preload = getTeamsPreloadApi()
      if (preload) {
        unwrapTeamsIpcAction(nextPaused ? await preload.pause() : await preload.resume())
      }
      return api.updateSettings({ syncPaused: nextPaused })
    },
    onSuccess: (res) => {
      toastSuccess(res.syncPaused ? t('teams.sync.pausedToast') : t('teams.sync.resumedToast'))
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.sync.toggleFailed'), error, t })
    }
  })

  const handleSelectConv = useCallback(
    (conv: TeamsConversationSummaryDto) => {
      const fallback = t(`teams.untitled.${conv.chatType}`, {
        defaultValue: t('teams.untitled.default')
      })
      selectConversation(conv.conversationId, {
        title:
          cleanTeamsHumanLabel(conv.displayName) || cleanTeamsHumanLabel(conv.topic) || fallback
      })
    },
    [selectConversation, t]
  )

  const handleSelectSearchHit = useCallback(
    (hit: TeamsSearchHitDto) => {
      const fallback = t(`teams.untitled.${hit.chatType}`, {
        defaultValue: t('teams.untitled.default')
      })
      selectConversation(hit.conversationId, {
        title: cleanTeamsHumanLabel(hit.conversationDisplayName) || fallback,
        focusMessageId: hit.messageId
      })
    },
    [selectConversation, t]
  )

  const items = useMemo(() => convsQ.data?.items ?? [], [convsQ.data?.items])
  const rowSignature = items
    .map((c) => `${c.conversationId}:${c.lastMessageAtMs ?? 0}:${c.openAttentionCount}`)
    .join('|')
  const rowHeight = useDynamicRowHeight({
    defaultRowHeight: 72,
    key: `${filter}:${chatType}:${rowSignature}`
  })

  const rowProps: ConvRowProps = useMemo(
    () => ({
      items,
      selectedId,
      avatarRefreshNonce,
      onSelect: handleSelectConv
    }),
    [items, selectedId, avatarRefreshNonce, handleSelectConv]
  )

  const hits = searchQ.data?.items ?? []
  const activeFilters = [
    ...(filter === 'all' ? [] : [t(`teams.filters.${filter}`)]),
    ...(chatType === null ? [] : [t(`teams.filters.${chatType}`)])
  ]

  return (
    <aside
      aria-label={t('nav.domain.teams')}
      className="flex h-full w-full flex-col border-r border-[var(--hairline)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 pb-2 pl-4 pr-2.5 pt-2.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-body font-semibold text-ink-fg">{t('nav.domain.teams')}</span>
          {!convsQ.isPending && !convsQ.isError && items.length > 0 && (
            <span className="text-aux tabular-nums text-ink-fg-2">{items.length}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <HoverTip asChild side="bottom" text={t('teams.sync.syncNowAction')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-sync-now-btn"
              aria-label={t('teams.sync.syncNowAction')}
              pending={syncNowM.isPending}
              disabled={!teamsEnabled || syncPaused || isSyncing}
              onClick={() => syncNowM.mutate()}
              className={HEADER_BUTTON}
            >
              {isSyncing ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCwIcon />
              )}
            </Button>
          </HoverTip>
          <HoverTip asChild side="bottom" text={t('teams.channels.manageBtn')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-channels-manage-btn"
              aria-label={t('teams.channels.manageBtn')}
              onClick={() => setChannelsOpen((v) => !v)}
              className={cn(HEADER_BUTTON, channelsOpen && HEADER_BUTTON_ON)}
            >
              <HashIcon />
            </Button>
          </HoverTip>
          <HoverTip
            asChild
            side="bottom"
            text={syncPaused ? t('teams.sync.resumeAction') : t('teams.sync.pauseAction')}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-pause-sync-toggle"
              aria-label={syncPaused ? t('teams.sync.resumeAction') : t('teams.sync.pauseAction')}
              pending={togglePauseMutation.isPending}
              onClick={() => togglePauseMutation.mutate()}
              className={cn(HEADER_BUTTON, syncPaused && HEADER_BUTTON_ON)}
            >
              {syncPaused ? <PlayIcon /> : <PauseIcon />}
            </Button>
          </HoverTip>
        </div>
      </div>

      {/* Inline Re-auth / 30-day expiry warning banner */}
      {(needsReauth || expiringSoon) && (
        <div
          role="alert"
          data-testid="teams-reauth-banner"
          className="flex shrink-0 items-center gap-2 px-4 pb-2.5 pt-0.5 text-aux text-ink-fg"
        >
          {needsReauth ? (
            <KeyRoundIcon size={14} active={false} className="shrink-0 text-fail" />
          ) : (
            <TriangleAlert size={14} className="shrink-0 text-warn" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">
            {needsReauth
              ? t('teams.reauth.bannerExpired')
              : t('teams.reauth.bannerExpiring', { status: authExpiryLabel(t, authDaysLeft) })}
          </span>
          <Button
            type="button"
            variant={needsReauth ? 'default' : 'secondary'}
            size="sm"
            data-testid="teams-reauth-banner-btn"
            onClick={() => useTeamsReauthStore.getState().openDialog()}
            className="shrink-0"
          >
            {t('teams.reauth.quickBtn')}
          </Button>
        </div>
      )}

      {/* Live sync progress bar */}
      {isSyncing && (
        <div
          data-testid="teams-sync-progress-banner"
          className="shrink-0 px-4 pb-2.5 text-aux text-ink-fg-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 tabular-nums">
              {syncProgress?.phase === 'syncing_messages' && syncProgress.conversationsTotal > 0
                ? t('teams.sync.progressMessages', {
                    synced: syncProgress.conversationsSynced,
                    total: syncProgress.conversationsTotal,
                    messages: syncProgress.messagesSynced
                  })
                : t('teams.sync.progressDiscovering')}
            </span>
            {syncProgress?.currentConversation && (
              <span className="min-w-0 truncate">{syncProgress.currentConversation}</span>
            )}
          </div>
          {syncProgress && syncProgress.conversationsTotal > 0 && (
            <div className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-ink-fg/10">
              <div
                className="h-full w-full origin-left bg-ink-fg-2 transition-transform duration-300"
                style={{
                  transform: `scaleX(${
                    Math.min(
                      100,
                      Math.max(
                        8,
                        Math.round(
                          (syncProgress.conversationsSynced / syncProgress.conversationsTotal) * 100
                        )
                      )
                    ) / 100
                  })`
                }}
              />
            </div>
          )}
        </div>
      )}

      {!isSyncing && !convsQ.isPending && !convsQ.isError && statusQ.data?.lastSyncAtMs && (
        <div className="shrink-0 px-4 pb-2 text-aux text-ink-fg-2">
          {t('teams.sync.lastSyncedSummary', {
            time: formatRelativeTime(
              new Date(statusQ.data.lastSyncAtMs).toISOString(),
              i18n.language
            ),
            count: items.length
          })}
        </div>
      )}

      {channelsOpen && (
        <TeamsChannelsPopover
          onClose={() => setChannelsOpen(false)}
          onSelectChannel={(convId, title) => {
            selectConversation(convId, { title })
            setChannelsOpen(false)
          }}
        />
      )}

      <div className="shrink-0 space-y-2 border-b px-4 pb-2 [border-color:var(--hairline)]">
        <TeamsSearchInput
          value={searchQuery}
          onValueChange={setSearchQuery}
          placeholder={t('teams.search.placeholder')}
          aria-label={t('teams.search.placeholder')}
        />

        {!isSearchMode && (
          <div className="-mx-1 flex flex-wrap items-center gap-0.5">
            <div
              role="tablist"
              aria-label={t('teams.filters.ariaLabel')}
              className="flex items-center gap-0.5"
            >
              {STATUS_FILTERS.map((id) => (
                <Button
                  key={id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="tab"
                  aria-selected={filter === id}
                  data-teams-filter={id}
                  onClick={() => setFilter(id)}
                  className={cn(
                    'px-1.5',
                    filter === id ? HEADER_BUTTON_ON : 'font-normal text-ink-fg-2'
                  )}
                >
                  {t(`teams.filters.${id}`)}
                </Button>
              ))}
            </div>
            <Button
              ref={typeButtonRef}
              type="button"
              variant="ghost"
              size="sm"
              data-testid="teams-filter-type"
              aria-label={t('teams.filters.typeLabel', {
                type: t(`teams.filters.${chatType ?? 'allTypes'}`)
              })}
              aria-haspopup="menu"
              aria-expanded={typeOpen}
              onClick={() => setTypeOpen((v) => !v)}
              className={cn(
                'gap-0.5 pl-1.5 pr-1',
                chatType !== null ? HEADER_BUTTON_ON : 'font-normal text-ink-fg-2'
              )}
            >
              {t(`teams.filters.${chatType ?? 'type'}`)}
              <ChevronDown strokeWidth={2} className="!size-3.5 text-ink-fg-2" aria-hidden />
            </Button>
            <Popmenu
              open={typeOpen}
              onClose={() => setTypeOpen(false)}
              ariaLabel={t('teams.filters.type')}
              triggerRef={typeButtonRef}
              portal
              align="start"
              width={180}
              items={[null, ...CHAT_TYPES].map((type) => ({
                kind: 'radio',
                id: type ?? 'all',
                testId: `teams-filter-type-${type ?? 'all'}`,
                label: t(`teams.filters.${type ?? 'allTypes'}`),
                checked: chatType === type,
                closeOnSelect: true,
                onSelect: () => setChatType(type)
              }))}
            />
          </div>
        )}
      </div>

      {/* Body: Search Results OR Conversation List */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {isSearchMode ? (
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 items-center justify-between gap-2 py-1.5 pl-4 pr-2">
              <span className="min-w-0 truncate text-aux tabular-nums text-ink-fg-2">
                {searchQ.data
                  ? t('teams.search.resultCount', { count: hits.length })
                  : t('teams.search.searching')}
              </span>
              {(hits.length > 0 || searchQ.isError || (includeRemote && searchQ.isFetching)) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="teams-search-remote-btn"
                  disabled={includeRemote && searchQ.isFetching}
                  onClick={() => setRemoteQuery(debouncedQuery)}
                  className="shrink-0 px-2 text-ink-fg-2"
                >
                  <SearchIcon />
                  {t('teams.search.searchOlderOnTeams')}
                </Button>
              )}
            </div>

            {searchQ.data?.warnings.some((w) => w.startsWith('cjk_too_short')) && (
              <div className="px-4 pb-1.5">
                <StatusText tone="warn">{t('teams.search.cjkTooShort')}</StatusText>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
              {searchQ.isLoading ? (
                <Skeleton rows={5} className="p-3" />
              ) : searchQ.isError ? (
                <QueryErrorState
                  title={t('teams.search.errorTitle')}
                  hint={t('teams.search.errorHint')}
                  onRetry={() => void searchQ.refetch()}
                  className="p-4"
                />
              ) : hits.length === 0 ? (
                <EmptyState
                  icon={<SearchIcon size={20} active={false} />}
                  title={t('teams.search.emptyTitle')}
                  hint={includeRemote ? undefined : t('teams.search.emptyHint')}
                  action={
                    !includeRemote ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="teams-search-remote-btn"
                        onClick={() => setRemoteQuery(debouncedQuery)}
                      >
                        {t('teams.search.searchOlderOnTeams')}
                      </Button>
                    ) : undefined
                  }
                  className="py-8"
                />
              ) : (
                hits.map((hit) => {
                  const sender = cleanTeamsHumanLabel(hit.senderName)
                  return (
                    <ListRow
                      key={`${hit.conversationId}:${hit.messageId}:${hit.source}`}
                      title={
                        cleanTeamsHumanLabel(hit.conversationDisplayName) ||
                        t(`teams.untitled.${hit.chatType}`, {
                          defaultValue: t('teams.untitled.default')
                        })
                      }
                      meta={<TeamsListTime ms={hit.sentAtMs} />}
                      description={
                        <>
                          {sender ? `${sender}: ` : ''}
                          <Segments parts={teamsSearchSegments(hit.snippet || hit.contentText)} />
                        </>
                      }
                      onOpen={() => handleSelectSearchHit(hit)}
                    />
                  )
                })
              )}
            </div>
          </div>
        ) : convsQ.isLoading ? (
          <Skeleton rows={7} className="p-3" />
        ) : convsQ.isError ? (
          <QueryErrorState
            title={t('teams.list.errorTitle')}
            hint={t('teams.list.errorHint')}
            onRetry={() => void convsQ.refetch()}
            className="p-4"
          />
        ) : items.length === 0 && activeFilters.length > 0 ? (
          <EmptyState
            icon={<MessageSquareIcon size={20} active={false} />}
            title={t('teams.list.filteredEmptyTitle', { filter: activeFilters.join(' · ') })}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="teams-clear-filters-btn"
                onClick={() => {
                  setFilter('all')
                  setChatType(null)
                }}
              >
                {t('teams.filters.clear')}
              </Button>
            }
            className="py-10"
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<MessageSquareIcon size={20} active={false} />}
            title={isSyncing ? t('teams.sync.progressDiscovering') : t('teams.list.emptyTitle')}
            hint={t('teams.list.emptyHint')}
            action={
              !syncPaused && !isSyncing ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="teams-empty-sync-btn"
                  pending={syncNowM.isPending}
                  onClick={() => syncNowM.mutate()}
                >
                  <RefreshCwIcon />
                  {t('teams.sync.syncNowAction')}
                </Button>
              ) : undefined
            }
            className="py-10"
          />
        ) : (
          <List<ConvRowProps>
            rowComponent={ConversationVirtualRow}
            rowCount={items.length}
            rowHeight={rowHeight}
            rowProps={rowProps}
            defaultHeight={520}
            className="scrollbar-thin"
            style={{ height: '100%' }}
          />
        )}
      </div>
    </aside>
  )
}
