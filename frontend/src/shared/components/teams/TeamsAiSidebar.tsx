import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  Bell,
  Bot,
  Briefcase,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileInput,
  Link2,
  RefreshCw,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'

import {
  getTeamsApi,
  type TeamsAttentionItemDto,
  type TeamsConversationDetailDto,
  type TeamsMessageDto,
  type TeamsOutboundItemDto,
  type TeamsStatusResponse
} from '@shared/api/teams'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { AI_TAB_ANCHOR_IDS, scrollToAnchorWhenReady } from '@shared/components/settings/aiTabAnchors'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { startTeamsChatWithPrompt } from '@shared/state/ai-chat-panel'
import { toastSuccess } from '@shared/state/toast'

import { extractUrlsFromMarkdown } from '@shared/assistant/tools/security/hashTeamsOutbound'
import { TeamsMatterLinkPopover } from './TeamsMatterLinkPopover'
import { useTeamsStatus } from './hooks'
import {
  TeamsCreateMatterFromMessageDialog,
  TeamsLinkMessageToMatterDialog,
  type TeamsMatterActionTarget
} from './TeamsMessageMatterActions'
import {
  cleanTeamsHumanLabel,
  formatTeamsTimestamp,
  redactTeamsSensitiveUrls
} from './teamsMessageHelpers'

export interface TeamsAiSidebarProps {
  conversationId: string
  conversation: TeamsConversationDetailDto | undefined
  outboundItems: readonly TeamsOutboundItemDto[]
  messages?: readonly TeamsMessageDto[]
  compact?: boolean
  focusMessageId?: number | null
  focusThreadRootId?: number | null
  unreadAfterId?: number | null
  onJumpToMessage: (messageId: number) => void
  onInsertDraft: (draft: TeamsOutboundItemDto) => void
  onOutboundMutated: () => void
  onUnconsumedProposalCountChange?: (count: number) => void
  onCreateMatter?: (target: TeamsMatterActionTarget) => void
  onLinkMatter?: (target: TeamsMatterActionTarget) => void
  onClose?: () => void
}

export function TeamsAiSidebar({
  conversationId,
  conversation,
  outboundItems,
  messages = [],
  compact = false,
  focusMessageId = null,
  focusThreadRootId = null,
  unreadAfterId = null,
  onJumpToMessage,
  onInsertDraft,
  onOutboundMutated,
  onUnconsumedProposalCountChange,
  onCreateMatter,
  onLinkMatter,
  onClose
}: TeamsAiSidebarProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const router = useRouter({ warn: false })
  const api = getTeamsApi()
  const qc = useQueryClient()
  const [linkOpen, setLinkOpen] = useState(false)
  const [confirmedDraftIds, setConfirmedDraftIds] = useState<Record<string, boolean>>({})
  const [insertedProposalIds, setInsertedProposalIds] = useState<Record<string, boolean>>({})
  const [fallbackMatterAction, setFallbackMatterAction] = useState<{
    mode: 'create' | 'link'
    target: TeamsMatterActionTarget
  } | null>(null)
  const autoDigestKeyRef = useRef<string | null>(null)

  const digestLocale = useMemo(() => {
    const lang = (i18n.resolvedLanguage || i18n.language || '').toLowerCase()
    return lang.startsWith('en') ? 'en-US' : 'zh-CN'
  }, [i18n.resolvedLanguage, i18n.language])

  const todayStartDate = new Date()
  todayStartDate.setHours(0, 0, 0, 0)
  const todayStartMs = todayStartDate.getTime()

  const convLastMessageAtMs = conversation?.lastMessageAtMs ?? null
  const hasTodayMessages =
    messages.some((m) => m.sentAtMs >= todayStartMs) ||
    (convLastMessageAtMs !== null && convLastMessageAtMs >= todayStartMs)

  // query-optional: 仅读取 digestEnabled 开关状态，读取失败时保持只读关闭态
  const statusQ = useTeamsStatus({ enabled: true })
  const digestEnabled = statusQ.data?.digestEnabled ?? false
  const aiDisabled = conversation?.aiPolicy === 'disabled'

  const digestsQ = useQuery({
    queryKey: ['teams', 'digests', conversationId],
    queryFn: () => api.listDigests(conversationId, { limit: 10 }),
    staleTime: 20_000
  })

  const generateDigestMutation = useMutation({
    mutationFn: async (opts: {
      kind?: 'unread' | 'today'
      both?: boolean
      unreadAfterId?: number | null
      todayStartMs?: number | null
      force?: boolean
      manual?: boolean
    }) => {
      if (opts.both) {
        await api.generateDigests(conversationId, {
          kind: 'unread',
          unreadAfterId: opts.unreadAfterId,
          locale: digestLocale,
          force: opts.force
        })
        return api.generateDigests(conversationId, {
          kind: 'today',
          todayStartMs: opts.todayStartMs ?? todayStartMs,
          locale: digestLocale,
          force: opts.force
        })
      }
      const targetKind = opts.kind ?? 'unread'
      return api.generateDigests(conversationId, {
        kind: targetKind,
        ...(targetKind === 'today'
          ? { todayStartMs: opts.todayStartMs ?? todayStartMs }
          : { unreadAfterId: opts.unreadAfterId }),
        locale: digestLocale,
        force: opts.force
      })
    },
    onSuccess: (data, vars) => {
      qc.setQueryData(['teams', 'digests', conversationId], data)
      if (vars.manual) {
        toastSuccess(t('teams.aiSidebar.digestGeneratedToast'))
      }
    },
    onError: (error, vars) => {
      if (vars.manual) {
        toastFailure({ title: t('teams.aiSidebar.digestGenerateFailed'), error, t })
      }
    }
  })

  const enableDigestMutation = useMutation({
    mutationFn: () => api.updateSettings({ digestEnabled: true }),
    onSuccess: async (res) => {
      qc.setQueryData<TeamsStatusResponse | undefined>(qk.teams.status(), (prev) =>
        prev ? { ...prev, ...res } : prev
      )
      await qc.invalidateQueries({ queryKey: qk.teams.status() })
      if (!aiDisabled) {
        generateDigestMutation.mutate({
          kind: unreadAfterId !== null ? 'unread' : 'today',
          both: unreadAfterId !== null && hasTodayMessages,
          unreadAfterId,
          todayStartMs,
          force: false,
          manual: true
        })
      }
    },
    onError: (error) => {
      toastFailure({ title: t('teams.aiSidebar.digestGenerateFailed'), error, t })
    }
  })

  const { mutate: mutateGenerateDigest } = generateDigestMutation
  const digestsList = digestsQ.data?.items
  useEffect(() => {
    if (
      !digestEnabled ||
      aiDisabled ||
      digestsQ.isPending ||
      digestsQ.isError ||
      conversation?.lastMessageId == null ||
      typeof api.generateDigests !== 'function'
    ) {
      return
    }
    const lastMid = conversation.lastMessageId
    const unreadCovered = (digestsList ?? []).some(
      (d) => (d.digestKind ?? 'unread') === 'unread' && d.lastMessageId >= lastMid
    )
    const todayCovered = (digestsList ?? []).some(
      (d) => d.digestKind === 'today' && d.lastMessageId >= lastMid
    )
    const needsUnread = unreadAfterId !== null && !unreadCovered
    const needsToday = hasTodayMessages && !todayCovered
    if (!needsUnread && !needsToday) return

    const modeKey = needsUnread && needsToday ? 'both' : needsToday ? 'today' : 'unread'
    const key = `${conversationId}:${modeKey}:${lastMid}:${digestLocale}`
    if (autoDigestKeyRef.current === key) return
    autoDigestKeyRef.current = key
    mutateGenerateDigest({
      kind: modeKey === 'today' ? 'today' : 'unread',
      both: modeKey === 'both',
      unreadAfterId,
      todayStartMs,
      force: false,
      manual: false
    })
  }, [
    aiDisabled,
    api,
    conversation?.lastMessageId,
    conversationId,
    digestEnabled,
    digestLocale,
    digestsList,
    digestsQ.isError,
    digestsQ.isPending,
    hasTodayMessages,
    mutateGenerateDigest,
    todayStartMs,
    unreadAfterId
  ])

  const attentionQ = useQuery({
    queryKey: ['teams', 'attention', conversationId],
    queryFn: () => api.listAttention({ state: 'open', conversationId, limit: 20 }),
    staleTime: 15_000
  })

  const watchMutation = useMutation({
    mutationFn: (watched: boolean) => api.setWatch(conversationId, watched),
    onSuccess: (res) => {
      toastSuccess(
        res.watched
          ? t('teams.aiSidebar.watchEnabledToast')
          : t('teams.aiSidebar.watchDisabledToast')
      )
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.aiSidebar.watchFailed'), error, t })
    }
  })

  const resolveMutation = useMutation({
    mutationFn: (attentionId: number) => api.resolveAttention(attentionId),
    onSuccess: () => {
      toastSuccess(t('teams.attention.resolvedToast'))
      void qc.invalidateQueries({ queryKey: ['teams', 'attention'] })
      void qc.invalidateQueries({ queryKey: ['today'] })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.attention.actionFailed'), error, t })
    }
  })

  const dismissMutation = useMutation({
    mutationFn: (attentionId: number) => api.dismissAttention(attentionId),
    onSuccess: () => {
      toastSuccess(t('teams.attention.dismissedToast'))
      void qc.invalidateQueries({ queryKey: ['teams', 'attention'] })
      void qc.invalidateQueries({ queryKey: ['today'] })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.attention.actionFailed'), error, t })
    }
  })

  const snoozeMutation = useMutation({
    mutationFn: (attentionId: number) => api.snoozeAttention(attentionId, { minutes: 60 }),
    onSuccess: () => {
      toastSuccess(t('teams.attention.snoozedToast'))
      void qc.invalidateQueries({ queryKey: ['teams', 'attention'] })
      void qc.invalidateQueries({ queryKey: ['today'] })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.attention.actionFailed'), error, t })
    }
  })

  const approveMutation = useMutation({
    mutationFn: (args: { outboundId: string; audienceConfirmed: boolean }) =>
      api.approveProposal(args.outboundId, { audienceConfirmed: args.audienceConfirmed }),
    onSuccess: () => {
      toastSuccess(t('teams.proposals.approvedToast'))
      onOutboundMutated()
    },
    onError: (error) => {
      toastFailure({ title: t('teams.proposals.approveFailed'), error, t })
    }
  })

  const discardMutation = useMutation({
    mutationFn: (outboundId: string) => api.discardOutbound(outboundId),
    onSuccess: () => {
      toastSuccess(t('teams.outbound.discardedToast'))
      onOutboundMutated()
    },
    onError: (error) => {
      toastFailure({ title: t('teams.outbound.discardFailed'), error, t })
    }
  })

  const proposals = outboundItems.filter((item) => item.status === 'proposed')
  const unconsumedProposalCount = proposals.filter(
    (item) => insertedProposalIds[item.outboundId] !== true
  ).length
  useEffect(() => {
    onUnconsumedProposalCountChange?.(unconsumedProposalCount)
  }, [onUnconsumedProposalCountChange, unconsumedProposalCount])

  const openAttention: TeamsAttentionItemDto[] = attentionQ.data?.items ?? []
  const rawDigests = digestsQ.data?.items ?? []
  const digests = rawDigests.filter((d) => {
    const kind = d.digestKind ?? 'unread'
    if (kind === 'unread' && unreadAfterId === null) return false
    return true
  })
  const chatType = conversation?.chatType ?? 'group'
  const fallbackTitle = t(`teams.untitled.${chatType}`, {
    defaultValue: t('teams.untitled.default')
  })
  const convTitle =
    cleanTeamsHumanLabel(conversation?.displayName) ||
    cleanTeamsHumanLabel(conversation?.topic) ||
    fallbackTitle
  const isWatched = conversation?.isWatched === true
  const convRosterKnown = conversation?.rosterKnown ?? true
  const convNeedsAudienceConfirm = Boolean(
    conversation &&
      (conversation.memberCount > 10 ||
        conversation.hasExternalMembers ||
        (convRosterKnown === false && conversation.chatType !== 'notes'))
  )

  const handleHandToAgent = (): void => {
    const prompt = t('teams.aiSidebar.handToAgentPrompt', {
      name: convTitle,
      conversationId
    })
    startTeamsChatWithPrompt(
      { conversationId, title: convTitle, chatType: conversation?.chatType },
      prompt,
      true
    )
    toastSuccess(t('teams.aiSidebar.handToAgentToast'))
  }

  return (
    <aside
      data-testid="teams-ai-sidebar"
      aria-label={t('teams.aiSidebar.title')}
      className={cn(
        'flex shrink-0 flex-col overflow-y-auto border-ink-border-soft bg-ink-2/85 scrollbar-thin',
        compact
          ? 'max-h-[300px] border-t px-3 py-2.5'
          : 'w-72 border-l px-3.5 py-3'
      )}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles size={13} className="text-coral" aria-hidden="true" />
          <h3 className="text-body font-semibold text-ink-fg">{t('teams.aiSidebar.title')}</h3>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded p-1 text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {/* Quick Actions: Hand to Agent / Link to Matter / Watch this group */}
      <div className="mb-4 space-y-2">
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="teams-ai-hand-to-agent"
            onClick={handleHandToAgent}
            className="h-7 gap-1 px-2.5 text-aux"
          >
            <Bot size={12} aria-hidden="true" />
            <span>{t('teams.aiSidebar.handToAgent')}</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="teams-ai-link-matter"
            onClick={() => setLinkOpen((v) => !v)}
            className="h-7 gap-1 px-2.5 text-aux"
          >
            <Link2 size={12} aria-hidden="true" />
            <span>{t('teams.aiSidebar.linkToMatter')}</span>
          </Button>

          <Button
            type="button"
            variant={isWatched ? 'default' : 'secondary'}
            size="sm"
            data-testid="teams-ai-watch-btn"
            pending={watchMutation.isPending}
            onClick={() => watchMutation.mutate(!isWatched)}
            className="h-7 gap-1 px-2.5 text-aux"
          >
            <Eye size={12} aria-hidden="true" />
            <span>
              {isWatched
                ? t('teams.aiSidebar.watchingGroup')
                : t('teams.aiSidebar.watchGroup')}
            </span>
          </Button>
        </div>

        {linkOpen && (
          <TeamsMatterLinkPopover
            conversationId={conversationId}
            conversationTitle={convTitle}
            teamsWebUrl={conversation?.teamsWebUrl ?? ''}
            focusMessageId={focusMessageId}
            focusThreadRootId={focusThreadRootId}
            onClose={() => setLinkOpen(false)}
          />
        )}
      </div>

      {/* Agent Proposed Drafts (status='proposed') — NEVER auto-send */}
      <section className="mb-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-aux font-semibold text-ink-fg-2">
            {t('teams.aiSidebar.proposalsTitle', { count: proposals.length })}
          </h4>
        </div>
        {proposals.length === 0 ? (
          <p className="text-aux text-ink-fg-3">{t('teams.aiSidebar.proposalsEmpty')}</p>
        ) : (
          <div className="space-y-2">
            <p className="text-aux text-ink-fg-3">{t('teams.proposals.neverAutoSendHint')}</p>
            {proposals.map((draft) => {
              const confirmed = confirmedDraftIds[draft.outboundId] === true
              const draftReadSources = draft.readSources ?? []
              const draftSafeSourceLabels = (
                draft.readSourceLabels && draft.readSourceLabels.length > 0
                  ? draft.readSourceLabels
                  : draftReadSources
              ).map((s) => cleanTeamsHumanLabel(s) || t('teams.untitled.default'))
              const draftCrossWarning =
                draft.crossConversationWarning === true ||
                (draftReadSources.length > 0 &&
                  draftReadSources.some((src) => src !== conversationId))
              const draftUrls =
                draft.detectedUrls && draft.detectedUrls.length > 0
                  ? draft.detectedUrls
                  : extractUrlsFromMarkdown(draft.bodyMarkdown)
              const draftMemberCount = draft.memberCount ?? conversation?.memberCount ?? 0
              const draftRosterKnown = draft.rosterKnown ?? convRosterKnown
              const draftNeedsAudienceConfirm = Boolean(
                draft.requiresAudienceConfirm ??
                  (convNeedsAudienceConfirm ||
                    draftMemberCount > 10 ||
                    draft.hasExternalMembers ||
                    (draftRosterKnown === false && chatType !== 'notes'))
              )
              const approveDisabled = draftNeedsAudienceConfirm && !confirmed
              const isApproving =
                approveMutation.isPending && approveMutation.variables?.outboundId === draft.outboundId
              const isDiscarding =
                discardMutation.isPending && discardMutation.variables === draft.outboundId
              const isInserted = insertedProposalIds[draft.outboundId] === true
              return (
                <div
                  key={draft.outboundId}
                  data-testid="teams-proposed-draft-card"
                  className={cn(
                    'rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/70 p-2.5 transition-opacity',
                    isInserted && 'opacity-75'
                  )}
                >
                  {isInserted && (
                    <div
                      data-testid="teams-proposal-inserted-badge"
                      className="mb-1.5 inline-flex items-center gap-1 rounded bg-ok/12 px-1.5 py-0.5 text-aux font-medium text-ok"
                    >
                      <CheckCircle2 size={11} aria-hidden="true" />
                      <span>{t('teams.aiSidebar.insertedStatus')}</span>
                    </div>
                  )}
                  <p className="whitespace-pre-wrap break-words text-body text-ink-fg-1">
                    {draft.bodyMarkdown}
                  </p>

                  {draftCrossWarning && (
                    <div
                      data-testid="teams-proposal-cross-conv-warning"
                      className="mt-2 flex items-start gap-1.5 rounded border border-warn/40 bg-warn/12 p-2 text-aux text-warn"
                    >
                      <ShieldAlert size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">
                        {t('chat.teamsSendApproval.crossConvWarning', {
                          detail:
                            draftSafeSourceLabels.length > 0
                              ? t('teams.proposals.crossConvReadSourcesDetail', {
                                  sources: draftSafeSourceLabels.join(', ')
                                })
                              : t('teams.proposals.crossConvDefaultDetail')
                        })}
                      </span>
                    </div>
                  )}

                  {draftSafeSourceLabels.length > 0 && (
                    <div
                      data-testid="teams-proposal-read-sources"
                      className="mt-2 rounded border border-ink-border-soft bg-ink-2/70 px-2 py-1.5 text-aux text-ink-fg-2"
                    >
                      <div className="font-medium text-ink-fg-1">
                        {t('teams.proposals.readSourcesTitle', {
                          count: draftSafeSourceLabels.length
                        })}
                      </div>
                      <ul className="mt-0.5 space-y-0.5 text-micro text-ink-fg-3">
                        {draftSafeSourceLabels.map((label, idx) => (
                          <li key={`${draftReadSources[idx] ?? idx}`} className="truncate">
                            {label}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {draftUrls.length > 0 && (
                    <div
                      data-testid="teams-proposal-urls"
                      className="mt-2 rounded border border-warn/30 bg-warn/10 px-2 py-1.5 text-aux"
                    >
                      <div className="flex items-center gap-1 font-medium text-warn">
                        <Link2 size={11} aria-hidden="true" />
                        <span>{t('teams.proposals.urlsTitle', { count: draftUrls.length })}</span>
                      </div>
                      <ul className="mt-0.5 space-y-0.5 font-mono text-micro text-ink-fg-1">
                        {draftUrls.map((url) => (
                          <li key={url} className="flex items-center gap-1 break-all">
                            <ExternalLink size={10} className="shrink-0 text-warn" aria-hidden="true" />
                            <span>{url}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {draftNeedsAudienceConfirm && (
                    <label className="mt-2 flex cursor-pointer items-start gap-2 rounded bg-warn/12 p-2 text-aux text-warn">
                      <input
                        type="checkbox"
                        data-testid="teams-proposal-audience-confirm"
                        checked={confirmed}
                        onChange={(e) =>
                          setConfirmedDraftIds((prev) => ({
                            ...prev,
                            [draft.outboundId]: e.target.checked
                          }))
                        }
                        className="mt-0.5"
                      />
                      <span>
                        <ShieldAlert size={12} className="mr-1 inline" aria-hidden="true" />
                        {draftRosterKnown === false &&
                        draftMemberCount <= 10 &&
                        !draft.hasExternalMembers &&
                        !conversation?.hasExternalMembers
                          ? t('teams.proposals.audienceConfirmUnknownLabel', { name: convTitle })
                          : t('teams.proposals.audienceConfirmLabel', {
                              name: convTitle,
                              count: draftMemberCount
                            })}
                      </span>
                    </label>
                  )}

                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="teams-proposal-insert-btn"
                      onClick={() => {
                        setInsertedProposalIds((prev) => ({
                          ...prev,
                          [draft.outboundId]: true
                        }))
                        onInsertDraft(draft)
                      }}
                      className="h-6 gap-1 px-2 text-aux"
                    >
                      <FileInput size={11} aria-hidden="true" />
                      <span>{t('teams.proposals.insertToComposer')}</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      data-testid="teams-proposal-approve-btn"
                      pending={isApproving}
                      disabled={approveDisabled || isDiscarding}
                      onClick={() =>
                        approveMutation.mutate({
                          outboundId: draft.outboundId,
                          audienceConfirmed: draftNeedsAudienceConfirm ? confirmed : false,
                          ...(draftCrossWarning ? { crossConversationConfirmed: true } : {})
                        })
                      }
                      className="h-6 gap-1 px-2 text-aux"
                    >
                      <Send size={11} aria-hidden="true" />
                      <span>{t('teams.proposals.approveAndSend')}</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="teams-proposal-discard-btn"
                      pending={isDiscarding}
                      disabled={isApproving}
                      onClick={() => discardMutation.mutate(draft.outboundId)}
                      className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                    >
                      <Trash2 size={11} aria-hidden="true" />
                      <span>{t('teams.proposals.discard')}</span>
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Open teams_attention Items */}
      <section className="mb-4 space-y-2">
        <div className="flex items-center gap-1.5">
          <Bell size={12} className="text-coral" aria-hidden="true" />
          <h4 className="text-aux font-semibold text-ink-fg-2">
            {attentionQ.data
              ? t('teams.aiSidebar.attentionTitle', { count: openAttention.length })
              : t('teams.aiSidebar.attentionTitle', { count: 0 })}
          </h4>
        </div>
        {attentionQ.isPending ? (
          <p className="text-aux text-ink-fg-3">{t('common.loading')}</p>
        ) : attentionQ.isError ? (
          <QueryErrorState
            title={t('teams.attention.actionFailed')}
            error={attentionQ.error}
            onRetry={() => void attentionQ.refetch()}
          />
        ) : openAttention.length === 0 ? (
          <p className="text-aux text-ink-fg-3">{t('teams.aiSidebar.attentionEmpty')}</p>
        ) : (
          <div className="space-y-2">
            {openAttention.map((item) => {
              const reasonLabel = enumLabel(t, 'teams.attention.reason', item.reason, {
                onUnknown: 'generic'
              })
              const isResolving =
                resolveMutation.isPending && resolveMutation.variables === item.id
              const isDismissing =
                dismissMutation.isPending && dismissMutation.variables === item.id
              const isSnoozing = snoozeMutation.isPending && snoozeMutation.variables === item.id
              return (
                <div
                  key={item.id}
                  data-testid="teams-sidebar-attention-item"
                  className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/60 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      title={reasonLabel.title}
                      className="rounded bg-coral/15 px-1.5 py-0.5 text-aux font-medium text-coral"
                    >
                      {reasonLabel.text}
                    </span>
                    <time className="font-mono text-micro text-ink-fg-3">
                      {formatTeamsTimestamp(item.triggerSentAtMs, i18n.language)}
                    </time>
                  </div>
                  <p className="mt-1 line-clamp-2 text-aux text-ink-fg-1">
                    {cleanTeamsHumanLabel(item.triggerSenderName)
                      ? `${cleanTeamsHumanLabel(item.triggerSenderName)}: `
                      : ''}
                    {redactTeamsSensitiveUrls(item.triggerPreview)}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="teams-attention-jump-btn"
                      onClick={() => onJumpToMessage(item.triggerMessageId)}
                      className="h-6 px-2 text-aux"
                    >
                      {t('teams.attention.jump')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="teams-attention-resolve-btn"
                      pending={isResolving}
                      disabled={isDismissing || isSnoozing}
                      onClick={() => resolveMutation.mutate(item.id)}
                      className="h-6 gap-1 border-ok/30 bg-ok/10 px-2 text-aux text-ok hover:bg-ok/18"
                    >
                      <CheckCircle2 size={11} aria-hidden="true" />
                      <span>{t('teams.attention.resolve')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="teams-attention-snooze-btn"
                      pending={isSnoozing}
                      disabled={isResolving || isDismissing}
                      onClick={() => snoozeMutation.mutate(item.id)}
                      className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                    >
                      <Clock size={11} aria-hidden="true" />
                      <span>{t('teams.attention.snooze')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="teams-attention-dismiss-btn"
                      pending={isDismissing}
                      disabled={isResolving || isSnoozing}
                      onClick={() => dismissMutation.mutate(item.id)}
                      className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                    >
                      <X size={11} aria-hidden="true" />
                      <span>{t('teams.attention.dismiss')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="teams-attention-create-matter-btn"
                      onClick={() => {
                        const target: TeamsMatterActionTarget = {
                          conversationId,
                          conversationTitle: convTitle,
                          messageId: item.triggerMessageId,
                          senderMri: item.triggerSenderMri,
                          senderName: item.triggerSenderName,
                          contentText: item.triggerPreview,
                          teamsWebUrl: item.teamsWebUrl
                        }
                        if (onCreateMatter) onCreateMatter(target)
                        else setFallbackMatterAction({ mode: 'create', target })
                      }}
                      className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                    >
                      <Briefcase size={11} aria-hidden="true" />
                      <span>{t('teams.matterLink.createMatterAction')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="teams-attention-link-matter-btn"
                      onClick={() => {
                        const target: TeamsMatterActionTarget = {
                          conversationId,
                          conversationTitle: convTitle,
                          messageId: item.triggerMessageId,
                          senderMri: item.triggerSenderMri,
                          senderName: item.triggerSenderName,
                          contentText: item.triggerPreview,
                          teamsWebUrl: item.teamsWebUrl
                        }
                        if (onLinkMatter) onLinkMatter(target)
                        else setFallbackMatterAction({ mode: 'link', target })
                      }}
                      className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                    >
                      <Link2 size={11} aria-hidden="true" />
                      <span>{t('teams.matterLink.linkExistingAction')}</span>
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Unread / Recent Digest Summaries */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <h4 className="text-aux font-semibold text-ink-fg-2">{t('teams.aiSidebar.digestTitle')}</h4>
          <div className="flex items-center gap-1">
            {digestEnabled && !aiDisabled && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="teams-digest-generate-btn"
                disabled={generateDigestMutation.isPending}
                onClick={() =>
                  generateDigestMutation.mutate({
                    kind: unreadAfterId !== null ? 'unread' : 'today',
                    both: unreadAfterId !== null && hasTodayMessages,
                    unreadAfterId,
                    todayStartMs,
                    force: digests.length > 0,
                    manual: true
                  })
                }
                className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
              >
                <RefreshCw
                  size={11}
                  aria-hidden="true"
                  className={cn(generateDigestMutation.isPending && 'animate-spin')}
                />
                <span>
                  {digests.length > 0
                    ? t('teams.aiSidebar.digestRefresh')
                    : t('teams.aiSidebar.digestGenerate')}
                </span>
              </Button>
            )}
            {router && (
              <HoverTip asChild text={t('teams.aiSidebar.digestModelSettings')}>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="teams-digest-settings-btn"
                  aria-label={t('teams.aiSidebar.digestModelSettings')}
                  onClick={() => {
                    void router.navigate({ to: '/settings', search: { tab: 'ai' } })
                    scrollToAnchorWhenReady(AI_TAB_ANCHOR_IDS.teamsDigest)
                  }}
                  className="h-6 w-6 p-0 text-ink-fg-3 hover:text-ink-fg-1"
                >
                  <Settings2 size={12} aria-hidden="true" />
                </Button>
              </HoverTip>
            )}
          </div>
        </div>
        {digestsQ.isPending || (generateDigestMutation.isPending && digests.length === 0) ? (
          <p className="text-aux text-ink-fg-3">
            {generateDigestMutation.isPending
              ? t('teams.aiSidebar.digestGenerating')
              : t('common.loading')}
          </p>
        ) : digestsQ.isError ? (
          <QueryErrorState
            title={t('teams.aiSidebar.digestTitle')}
            error={digestsQ.error}
            onRetry={() => void digestsQ.refetch()}
          />
        ) : digests.length === 0 && !digestEnabled && !aiDisabled ? (
          <div className="space-y-2 rounded-[var(--r-ctl)] border border-dashed border-ink-border bg-ink-3/30 p-2.5">
            <p className="text-aux leading-relaxed text-ink-fg-2">
              {t('teams.aiSidebar.digestDisabledHint')}
            </p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="teams-digest-enable-btn"
              pending={enableDigestMutation.isPending || generateDigestMutation.isPending}
              onClick={() => enableDigestMutation.mutate()}
              className="h-7 gap-1.5 px-2.5 text-aux"
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>{t('teams.aiSidebar.digestEnableAction')}</span>
            </Button>
          </div>
        ) : digests.length === 0 ? (
          <p className="text-aux text-ink-fg-3">
            {digestEnabled && !aiDisabled
              ? t('teams.aiSidebar.digestEmptyEnabled')
              : t('teams.aiSidebar.digestEmpty')}
          </p>
        ) : (
          <div className="space-y-2">
            {generateDigestMutation.isPending && (
              <p className="text-aux text-ink-fg-3">{t('teams.aiSidebar.digestGenerating')}</p>
            )}
            {digests.map((digest) => {
              const digestKind = digest.digestKind ?? 'unread'
              return (
                <div
                  key={digest.id}
                  data-testid="teams-digest-card"
                  className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/50 p-2.5"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span
                      data-testid={`teams-digest-kind-${digestKind}`}
                      className={cn(
                        'rounded px-1.5 py-0.5 text-aux font-medium',
                        digestKind === 'today'
                          ? 'bg-coral/12 text-coral'
                          : 'bg-ink-2 text-ink-fg-2'
                      )}
                    >
                      {digestKind === 'today'
                        ? t('teams.aiSidebar.todayDigestLabel')
                        : t('teams.aiSidebar.unreadDigestLabel')}
                    </span>
                  </div>
                  {digest.aiSummary && (
                    <p className="whitespace-pre-wrap text-aux leading-relaxed text-ink-fg-1">
                      {digest.aiSummary}
                    </p>
                  )}
                  {digest.aiTopics && digest.aiTopics.length > 0 && (
                    <ul className="mt-1.5 space-y-1 text-aux text-ink-fg-2">
                      {digest.aiTopics.map((topic, idx) => (
                        <li key={idx} className="border-l-2 border-coral/50 pl-2">
                          {topic.title && <span className="font-medium text-ink-fg">{topic.title}: </span>}
                          {topic.summary && <span>{topic.summary}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {digest.citations && digest.citations.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {digest.citations.map((cit) => (
                        <button
                          key={cit.messageId}
                          type="button"
                          data-testid="teams-digest-citation-btn"
                          onClick={() => onJumpToMessage(cit.messageId)}
                          className="rounded bg-coral/12 px-1.5 py-0.5 text-aux text-coral hover:bg-coral/20"
                        >
                          {cit.senderName
                            ? `${cit.senderName} #${cit.messageId}`
                            : t('teams.aiSidebar.digestCitation', { id: cit.messageId })}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {fallbackMatterAction?.mode === 'create' && (
        <TeamsCreateMatterFromMessageDialog
          target={fallbackMatterAction.target}
          members={conversation?.members}
          onClose={() => setFallbackMatterAction(null)}
        />
      )}
      {fallbackMatterAction?.mode === 'link' && (
        <TeamsLinkMessageToMatterDialog
          target={fallbackMatterAction.target}
          onClose={() => setFallbackMatterAction(null)}
        />
      )}
    </aside>
  )
}
