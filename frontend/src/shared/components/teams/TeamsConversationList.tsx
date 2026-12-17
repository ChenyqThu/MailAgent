import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  AtSign,
  Hash,
  KeyRound,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Sparkles,
  X
} from 'lucide-react'

import {
  getTeamsApi,
  getTeamsPreloadApi,
  unwrapTeamsIpcAction,
  type TeamsConversationFilter,
  type TeamsConversationSummaryDto,
  type TeamsSearchHitDto
} from '@shared/api/teams'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { formatRelativeTime } from '@shared/format'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { AUTH_REMIND_DAYS } from '@shared/lib/davmailThresholds'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import { resetFailedTeamsAvatarCache, useTeamsWorkspace } from '@shared/state/teams'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'
import { authExpiryLabel } from '@shared/components/davmail/reauthUi'

import { useTeamsIpcStatus, useTeamsStatus } from './hooks'
import { TeamsAvatar } from './TeamsAvatar'
import { TeamsChannelsPopover } from './TeamsChannelsPopover'
import { cleanTeamsHumanLabel, redactTeamsSensitiveUrls } from './teamsMessageHelpers'
import { registerTeamsIdentity } from './teamsTabIdentity'

const FILTERS: ReadonlyArray<{ id: TeamsConversationFilter; labelKey: string }> = [
  { id: 'all', labelKey: 'teams.filters.all' },
  { id: 'attention', labelKey: 'teams.filters.attention' },
  { id: 'mentions', labelKey: 'teams.filters.mentions' },
  { id: 'unread', labelKey: 'teams.filters.unread' },
  { id: 'oneOnOne', labelKey: 'teams.filters.oneOnOne' },
  { id: 'group', labelKey: 'teams.filters.group' },
  { id: 'channel', labelKey: 'teams.filters.channel' },
  { id: 'meeting', labelKey: 'teams.filters.meeting' }
]

interface ConvRowProps {
  items: readonly TeamsConversationSummaryDto[]
  selectedId: string | null
  avatarRefreshNonce: number
  language: string
  onSelect: (conv: TeamsConversationSummaryDto) => void
}

function ConversationVirtualRow({
  index,
  style,
  items,
  selectedId,
  avatarRefreshNonce,
  language,
  onSelect
}: RowComponentProps<ConvRowProps>): React.ReactElement {
  const { t } = useTranslation()
  const conv = items[index]
  const selected = conv.conversationId === selectedId
  const fallbackTitle = t(`teams.untitled.${conv.chatType}`, {
    defaultValue: t('teams.untitled.default')
  })
  const convTitle =
    cleanTeamsHumanLabel(conv.displayName) ||
    cleanTeamsHumanLabel(conv.topic) ||
    fallbackTitle
  const isPartial =
    conv.syncPolicyEffective === 'mentions_only' || conv.syncPolicyEffective === 'metadata_only'
  const policyLabel = isPartial
    ? enumLabel(t, 'teams.policy', conv.syncPolicyEffective, { onUnknown: 'generic' })
    : null
  const hasUnreadOrAttention = conv.isUnread || conv.openAttentionCount > 0

  return (
    <div style={style} className="px-2 py-0.5">
      <button
        type="button"
        data-teams-conv-id={conv.conversationId}
        data-selected={selected ? 'true' : undefined}
        onClick={() => onSelect(conv)}
        style={selected ? { background: 'var(--sel-wash)' } : undefined}
        className={cn(
          'row flex w-full items-start gap-2.5 rounded-[var(--r-row)] px-2.5 py-2.5 text-left transition-colors duration-fast',
          selected ? 'row-selected acc-select text-ink-fg' : 'text-ink-fg-1 hover:bg-ink-3'
        )}
      >
        <span className="relative mt-0.5 shrink-0">
          <TeamsAvatar
            name={convTitle}
            seed={conv.conversationId}
            chatType={conv.chatType}
            avatarUrl={conv.avatarUrl}
            members={conv.avatarMembers}
            refreshNonce={avatarRefreshNonce}
            size="md"
          />
          {conv.isUnread && (
            <span
              aria-label={t('teams.list.unreadDot')}
              className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-coral/100 ring-2 ring-ink-1"
            />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={cn(
                'truncate text-body leading-snug',
                hasUnreadOrAttention ? 'font-semibold text-ink-fg' : 'font-medium text-ink-fg-1'
              )}
            >
              {convTitle}
            </span>
            {conv.lastMessageAtMs && (
              <span className="shrink-0 font-mono text-micro tabular-nums text-ink-fg-3">
                {formatRelativeTime(new Date(conv.lastMessageAtMs).toISOString(), language)}
              </span>
            )}
          </div>

          <p className="mt-0.5 truncate text-aux leading-snug text-ink-fg-3">
            {conv.hasDraft && conv.draftPreview ? (
              <>
                <span data-testid="teams-list-draft-prefix" className="mr-1 font-medium text-coral">
                  {t('teams.list.draftPrefix')}
                </span>
                <span>{redactTeamsSensitiveUrls(conv.draftPreview)}</span>
              </>
            ) : (
              redactTeamsSensitiveUrls(conv.lastMessagePreview) || t('teams.list.noPreview')
            )}
          </p>

          {(conv.openAttentionCount > 0 || conv.unreadMentionCount > 0 || policyLabel !== null) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {conv.openAttentionCount > 0 && (
                <span
                  data-testid="teams-conv-attention-badge"
                  className="rounded-full bg-coral/15 px-2 py-0.5 text-aux font-medium text-coral"
                >
                  {t('teams.list.needsReply', { count: conv.openAttentionCount })}
                </span>
              )}
              {conv.unreadMentionCount > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-coral/12 px-1.5 py-0.5 font-mono text-micro tabular-nums text-coral">
                  <AtSign size={10} />
                  {conv.unreadMentionCount}
                </span>
              )}
              {policyLabel !== null && (
                <span
                  data-testid="teams-conv-partial-badge"
                  className="rounded-full bg-ink-3 px-2 py-0.5 text-aux text-ink-fg-3"
                >
                  {policyLabel.text}
                </span>
              )}
            </div>
          )}
        </div>
      </button>
    </div>
  )
}

export function TeamsConversationList(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()

  const filter = useTeamsWorkspace((s) => s.filter)
  const setFilter = useTeamsWorkspace((s) => s.setFilter)
  const searchQuery = useTeamsWorkspace((s) => s.searchQuery)
  const setSearchQuery = useTeamsWorkspace((s) => s.setSearchQuery)
  const selectedId = useTeamsWorkspace((s) => s.selectedConversationId)
  const selectConversation = useTeamsWorkspace((s) => s.selectConversation)
  const avatarRefreshNonce = useTeamsWorkspace((s) => s.avatarRefreshNonce)
  const bumpAvatarRefresh = useTeamsWorkspace((s) => s.bumpAvatarRefresh)

  const [remoteQuery, setRemoteQuery] = useState<string | null>(null)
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
      resetFailedTeamsAvatarCache()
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
      void api.syncNow().then(() => {
        void qc.invalidateQueries({ queryKey: qk.teams.status() })
      }).catch(() => {})
    }
  }, [teamsEnabled, statusQ.data?.connected, statusQ.data?.lastSyncAtMs, syncPaused, isSyncing, api, qc])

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
    queryKey: qk.teams.conversations(filter, ''),
    queryFn: () => api.listConversations({ filter, limit: 100 }),
    enabled: teamsEnabled,
    staleTime: 10_000,
    refetchInterval: !syncPaused && teamsEnabled ? 20_000 : false,
    refetchIntervalInBackground: false
  })

  useEffect(() => {
    for (const item of convsQ.data?.items ?? []) {
      registerTeamsIdentity(item.conversationId)
    }
  }, [convsQ.data?.items])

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
          cleanTeamsHumanLabel(conv.displayName) ||
          cleanTeamsHumanLabel(conv.topic) ||
          fallback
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
    key: `${filter}:${rowSignature}`
  })

  const rowProps: ConvRowProps = useMemo(
    () => ({
      items,
      selectedId,
      avatarRefreshNonce,
      language: i18n.language,
      onSelect: handleSelectConv
    }),
    [items, selectedId, avatarRefreshNonce, i18n.language, handleSelectConv]
  )

  return (
    <aside
      aria-label={t('nav.domain.teams')}
      className="flex h-full w-full flex-col border-r border-ink-border bg-ink-1/55"
    >
      {/* Header + Channels Manager + Manual Sync + Quick Pause Sync toggle */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink-border px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-lead font-semibold text-ink-fg">{t('nav.domain.teams')}</span>
          {!convsQ.isPending && !convsQ.isError && items.length > 0 && (
            <span className="rounded-full bg-ink-3 px-2 py-0.5 font-mono text-micro tabular-nums text-ink-fg-3">
              {items.length}
            </span>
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
              className="h-7 w-7 px-0 text-ink-fg-2 hover:text-ink-fg"
            >
              <RefreshCw
                size={13}
                className={cn(isSyncing && !syncNowM.isPending && 'animate-spin')}
                aria-hidden="true"
              />
            </Button>
          </HoverTip>
          <HoverTip asChild side="bottom" text={t('teams.channels.manageBtn')}>
            <Button
              type="button"
              variant={channelsOpen ? 'default' : 'ghost'}
              size="sm"
              data-testid="teams-channels-manage-btn"
              aria-label={t('teams.channels.manageBtn')}
              onClick={() => setChannelsOpen((v) => !v)}
              className="h-7 w-7 px-0 text-ink-fg-2 hover:text-ink-fg"
            >
              <Hash size={13} aria-hidden="true" />
            </Button>
          </HoverTip>
          <HoverTip
            asChild
            side="bottom"
            text={syncPaused ? t('teams.sync.resumeAction') : t('teams.sync.pauseAction')}
          >
            <Button
              type="button"
              variant={syncPaused ? 'default' : 'ghost'}
              size="sm"
              data-testid="teams-pause-sync-toggle"
              aria-label={syncPaused ? t('teams.sync.resumeAction') : t('teams.sync.pauseAction')}
              pending={togglePauseMutation.isPending}
              onClick={() => togglePauseMutation.mutate()}
              className={cn(
                'h-7 w-7 px-0',
                syncPaused ? '' : 'text-ink-fg-2 hover:text-ink-fg'
              )}
            >
              {syncPaused ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
            </Button>
          </HoverTip>
        </div>
      </div>

      {/* Inline Re-auth / 30-day expiry warning banner */}
      {(needsReauth || expiringSoon) && (
        <div
          role="alert"
          data-testid="teams-reauth-banner"
          className={cn(
            'flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-aux',
            needsReauth
              ? 'border-fail/30 bg-fail/10 text-fail'
              : 'border-warn/30 bg-warn/10 text-warn'
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {needsReauth ? (
              <KeyRound size={12} className="shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {needsReauth
                ? t('teams.reauth.bannerExpired')
                : t('teams.reauth.bannerExpiring', { status: authExpiryLabel(t, authDaysLeft) })}
            </span>
          </span>
          <Button
            type="button"
            variant={needsReauth ? 'default' : 'secondary'}
            size="sm"
            data-testid="teams-reauth-banner-btn"
            onClick={() => useTeamsReauthStore.getState().openDialog()}
            className="h-6 shrink-0 px-2 text-aux"
          >
            {t('teams.reauth.quickBtn')}
          </Button>
        </div>
      )}

      {/* Live sync progress bar */}
      {isSyncing && (
        <div
          data-testid="teams-sync-progress-banner"
          className="shrink-0 border-b border-ink-border bg-coral/5 px-3 py-2 text-aux"
        >
          <div className="flex items-center justify-between gap-2 text-ink-fg-1">
            <span className="flex items-center gap-1.5 truncate font-medium">
              <RefreshCw size={11} className="shrink-0 animate-spin text-coral" aria-hidden="true" />
              <span className="truncate">
                {syncProgress?.phase === 'syncing_messages' && syncProgress.conversationsTotal > 0
                  ? t('teams.sync.progressMessages', {
                      synced: syncProgress.conversationsSynced,
                      total: syncProgress.conversationsTotal,
                      messages: syncProgress.messagesSynced
                    })
                  : t('teams.sync.progressDiscovering')}
              </span>
            </span>
            {syncProgress?.currentConversation && (
              <span className="max-w-[110px] truncate text-micro text-ink-fg-3">
                {syncProgress.currentConversation}
              </span>
            )}
          </div>
          {syncProgress && syncProgress.conversationsTotal > 0 && (
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-ink-3">
              <div
                className="h-full w-full origin-left bg-coral/100 transition-transform duration-300"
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
        <div className="shrink-0 border-b border-ink-border px-3 py-1 text-aux text-ink-fg-3">
          {t('teams.sync.lastSyncedSummary', {
            time: formatRelativeTime(new Date(statusQ.data.lastSyncAtMs).toISOString(), i18n.language),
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

      {/* Search bar + single-row filter strip */}
      <div className="shrink-0 space-y-2 border-b border-ink-border px-3 py-2.5">
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-fg-3"
          />
          <Input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('teams.search.placeholder')}
            aria-label={t('teams.search.placeholder')}
            className="h-8 border-ink-border bg-ink-2 pl-8 pr-7 text-aux focus:border-coral/50"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              aria-label={t('common.clear', { defaultValue: 'Clear' })}
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-fg-3 hover:text-ink-fg"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Single-row scrollable filter pills */}
        {!isSearchMode && (
          <div
            role="tablist"
            aria-label={t('teams.filters.ariaLabel')}
            className="scrollbar-none flex items-center gap-1 overflow-x-auto pb-0.5"
          >
            {FILTERS.map((f) => {
              const active = filter === f.id
              return (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-teams-filter={f.id}
                  onClick={() => setFilter(f.id)}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-aux transition-colors duration-fast',
                    active
                      ? 'border-ink-border bg-ink-4 font-medium text-ink-fg'
                      : 'border-transparent bg-transparent text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg-1'
                  )}
                >
                  {t(f.labelKey)}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Body: Search Results OR Conversation List */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {isSearchMode ? (
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink-border bg-ink-1/40 px-3 py-1.5">
              <span className="text-aux text-ink-fg-3">
                {searchQ.data
                  ? t('teams.search.resultCount', { count: searchQ.data.items.length })
                  : t('teams.search.searching')}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="teams-search-remote-btn"
                disabled={includeRemote && searchQ.isFetching}
                onClick={() => setRemoteQuery(debouncedQuery)}
                className="h-6 gap-1 px-2 text-aux text-coral"
              >
                <Sparkles size={11} />
                <span>{t('teams.search.searchOlderOnTeams')}</span>
              </Button>
            </div>

            {searchQ.data?.warnings.includes('cjk_too_short') && (
              <div className="border-b border-warn/25 bg-warn/10 px-3 py-1.5 text-aux text-warn">
                {t('teams.search.cjkTooShort')}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin p-1.5">
              {searchQ.isLoading ? (
                <Skeleton rows={5} className="p-3" />
              ) : searchQ.isError ? (
                <QueryErrorState
                  title={t('teams.search.errorTitle')}
                  hint={t('teams.search.errorHint')}
                  onRetry={() => void searchQ.refetch()}
                  className="p-4"
                />
              ) : (searchQ.data?.items.length ?? 0) === 0 ? (
                <EmptyState
                  icon={<Search size={20} />}
                  title={t('teams.search.emptyTitle')}
                  hint={t('teams.search.emptyHint')}
                  action={
                    !includeRemote ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setRemoteQuery(debouncedQuery)}
                      >
                        {t('teams.search.searchOlderOnTeams')}
                      </Button>
                    ) : undefined
                  }
                  className="py-8"
                />
              ) : (
                <div className="space-y-1">
                  {searchQ.data?.items.map((hit) => (
                    <button
                      key={`${hit.conversationId}:${hit.messageId}:${hit.source}`}
                      type="button"
                      onClick={() => handleSelectSearchHit(hit)}
                      className="w-full rounded-[var(--r-ctl)] px-2.5 py-2 text-left transition-colors hover:bg-ink-3"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-aux font-medium text-ink-fg">
                          {cleanTeamsHumanLabel(hit.conversationDisplayName) ||
                            t(`teams.untitled.${hit.chatType}`, {
                              defaultValue: t('teams.untitled.default')
                            })}
                        </span>
                        <span className="shrink-0 font-mono text-micro text-ink-fg-3">
                          {formatRelativeTime(new Date(hit.sentAtMs).toISOString(), i18n.language)}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-aux text-ink-fg-2">
                        {cleanTeamsHumanLabel(hit.senderName)
                          ? `${cleanTeamsHumanLabel(hit.senderName)}: `
                          : ''}
                        {redactTeamsSensitiveUrls(hit.snippet || hit.contentText)}
                      </div>
                    </button>
                  ))}
                </div>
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
        ) : items.length === 0 ? (
          <EmptyState
            icon={<MessageSquare size={20} />}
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
                  <RefreshCw size={12} className="mr-1.5" />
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
