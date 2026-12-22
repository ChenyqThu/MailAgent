import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  getTeamsApi,
  type TeamsAttentionItemDto,
  type TeamsConversationDetailDto,
  type TeamsDigestCitationDto,
  type TeamsMessageDto,
  type TeamsOutboundItemDto,
  type TeamsStatusResponse
} from '@shared/api/teams'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import {
  BotIcon,
  BriefcaseBusinessIcon,
  Check,
  CheckIcon,
  ClockIcon,
  EyeIcon,
  Link2Icon,
  Loader2,
  Paperclip,
  RefreshCwIcon,
  SendIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SquarePenIcon,
  Trash2Icon,
  TriangleAlert,
  X
} from '@shared/components/icons'
import {
  AI_TAB_ANCHOR_IDS,
  scrollToAnchorWhenReady
} from '@shared/components/settings/aiTabAnchors'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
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

/** 灰块里标题下面的一段，和上一段之间一根细线。 */
const SECTION = 'border-t px-3 py-2.5 [border-color:var(--hairline)]'
const SECTION_TITLE = 'min-w-0 truncate text-aux font-medium text-ink-fg-2'
const SECTION_NOTE = 'px-3 pb-2.5 text-aux text-ink-fg-2'
/** 灰块里的次要按钮：左边和正文对齐。 */
const QUIET_BUTTON = 'px-2 text-ink-fg-2'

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

  const isGroupChat = conversation?.chatType === 'group'
  const watchMutation = useMutation({
    mutationFn: (watched: boolean) => api.setWatch(conversationId, watched),
    onSuccess: (res) => {
      toastSuccess(
        res.watched
          ? t(
              isGroupChat
                ? 'teams.aiSidebar.watchEnabledToast'
                : 'teams.aiSidebar.watchChatEnabledToast'
            )
          : t(
              isGroupChat
                ? 'teams.aiSidebar.watchDisabledToast'
                : 'teams.aiSidebar.watchChatDisabledToast'
            )
      )
      void qc.invalidateQueries({ queryKey: qk.teams.conversation(conversationId) })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({
        title: t(isGroupChat ? 'teams.aiSidebar.watchFailed' : 'teams.aiSidebar.watchChatFailed'),
        error,
        t
      })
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

  // 发送队列由会话页读取和刷新，这里不自己读，只看它读完没有、有没有失败。
  const outboundQ = useQuery({
    queryKey: ['teams', 'outbound', conversationId],
    queryFn: () => api.listOutbound(conversationId, { limit: 50 }),
    enabled: false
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

  /** 「姓名 · 时间」。早先生成的摘要可能缺一样，先从已经读到的消息里补。 */
  const citationLabel = (cit: TeamsDigestCitationDto): string => {
    const loaded = messages
      .flatMap((m) => [m, ...(m.replies ?? [])])
      .find((m) => m.messageId === cit.messageId)
    const name = cleanTeamsHumanLabel(cit.senderName) ?? cleanTeamsHumanLabel(loaded?.senderName)
    const sentAtMs = cit.sentAtMs ?? loaded?.sentAtMs
    return (
      [name, sentAtMs ? formatTeamsTimestamp(sentAtMs, i18n.language) : null]
        .filter(Boolean)
        .join(' · ') || t('teams.aiSidebar.digestCitation')
    )
  }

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
        'flex shrink-0 flex-col overflow-y-auto border-[var(--hairline)] scrollbar-thin',
        compact ? 'max-h-[300px] border-t px-3 py-2.5' : 'w-72 border-l px-3 py-2.5'
      )}
    >
      <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2 pl-3">
        <div className="flex min-w-0 items-center gap-2">
          <SparklesIcon size={14} active={false} className="shrink-0 text-ink-fg-2" />
          <h3 className="truncate text-body font-semibold text-ink-fg">
            {t('teams.aiSidebar.title')}
          </h3>
        </div>
        {onClose && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label={t('common.close')}
            className="w-7 shrink-0 px-0 text-ink-fg-2"
          >
            <X aria-hidden />
          </Button>
        )}
      </div>

      {/* Quick Actions: Hand to Agent / Link to Matter / Watch this group */}
      <div className="mb-3 space-y-2">
        <div className="flex flex-wrap gap-0.5 pl-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="teams-ai-hand-to-agent"
            onClick={handleHandToAgent}
            className={QUIET_BUTTON}
          >
            <BotIcon />
            {t('teams.aiSidebar.handToAgent')}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="teams-ai-link-matter"
            onClick={() => setLinkOpen((v) => !v)}
            className={QUIET_BUTTON}
          >
            <Link2Icon />
            {t('teams.aiSidebar.linkToMatter')}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="teams-ai-watch-btn"
            pending={watchMutation.isPending}
            onClick={() => watchMutation.mutate(!isWatched)}
            className={cn(QUIET_BUTTON, isWatched && 'bg-ink-fg/[0.08] text-ink-fg')}
          >
            <EyeIcon />
            {isWatched
              ? t(isGroupChat ? 'teams.aiSidebar.watchingGroup' : 'teams.aiSidebar.watchingChat')
              : t(isGroupChat ? 'teams.aiSidebar.watchGroup' : 'teams.aiSidebar.watchChat')}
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
      {(proposals.length > 0 || !outboundQ.isSuccess) && (
        <Surface padding="none" className="mb-3 shrink-0">
          <h4 className={cn(SECTION_TITLE, 'px-3 pb-1.5 pt-2.5')}>
            {proposals.length > 0
              ? t('teams.aiSidebar.proposalsTitle', { count: proposals.length })
              : t('teams.aiSidebar.proposalsHeading')}
          </h4>
          {proposals.length === 0 ? (
            outboundQ.isError ? (
              <QueryErrorState
                title={t('teams.aiSidebar.proposalsLoadFailed')}
                error={outboundQ.error}
                onRetry={() => void outboundQ.refetch()}
              />
            ) : (
              <p className={SECTION_NOTE}>{t('common.loading')}</p>
            )
          ) : (
            <>
              <p className={SECTION_NOTE}>{t('teams.proposals.neverAutoSendHint')}</p>
              {proposals.map((draft) => {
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
                const isApproving =
                  approveMutation.isPending &&
                  approveMutation.variables?.outboundId === draft.outboundId
                const isDiscarding =
                  discardMutation.isPending && discardMutation.variables === draft.outboundId
                const isInserted = insertedProposalIds[draft.outboundId] === true
                return (
                  <div
                    key={draft.outboundId}
                    data-testid="teams-proposed-draft-card"
                    className={SECTION}
                  >
                    {isInserted && (
                      <StatusText
                        data-testid="teams-proposal-inserted-badge"
                        icon={<Check />}
                        className="mb-1.5"
                      >
                        {t('teams.aiSidebar.insertedStatus')}
                      </StatusText>
                    )}
                    <p className="whitespace-pre-wrap break-words text-body text-ink-fg">
                      {draft.bodyMarkdown}
                    </p>

                    {draft.attachments && draft.attachments.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {draft.attachments.map((att) => (
                          <Chip
                            key={att.stageId}
                            data-testid="teams-proposal-attachment-chip"
                            leading={<Paperclip />}
                          >
                            {att.filename || att.stageId}
                          </Chip>
                        ))}
                      </div>
                    )}

                    {draftCrossWarning && (
                      <div
                        data-testid="teams-proposal-cross-conv-warning"
                        className="mt-2 flex items-start gap-1.5 text-aux text-warn"
                      >
                        <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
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
                        className="mt-2 text-aux text-ink-fg-2"
                      >
                        <div>
                          {t('teams.proposals.readSourcesTitle', {
                            count: draftSafeSourceLabels.length
                          })}
                        </div>
                        <ul className="mt-0.5 space-y-0.5 text-ink-fg">
                          {draftSafeSourceLabels.map((label, idx) => (
                            <li key={`${draftReadSources[idx] ?? idx}`} className="truncate">
                              {label}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {draftUrls.length > 0 && (
                      <div data-testid="teams-proposal-urls" className="mt-2 text-aux">
                        <StatusText tone="warn">
                          {t('teams.proposals.urlsTitle', { count: draftUrls.length })}
                        </StatusText>
                        <ul className="mt-0.5 space-y-0.5 text-ink-fg">
                          {draftUrls.map((url) => (
                            <li key={url} className="break-all">
                              {url}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="-ml-2 mt-2 flex flex-wrap gap-0.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="teams-proposal-insert-btn"
                        onClick={() => {
                          setInsertedProposalIds((prev) => ({
                            ...prev,
                            [draft.outboundId]: true
                          }))
                          onInsertDraft(draft)
                        }}
                        className={QUIET_BUTTON}
                      >
                        <SquarePenIcon />
                        {t('teams.proposals.insertToComposer')}
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        data-testid="teams-proposal-approve-btn"
                        pending={isApproving}
                        disabled={isDiscarding}
                        onClick={() =>
                          approveMutation.mutate({
                            outboundId: draft.outboundId,
                            audienceConfirmed: false,
                            ...(draftCrossWarning ? { crossConversationConfirmed: true } : {})
                          })
                        }
                      >
                        <SendIcon />
                        {t('teams.proposals.approveAndSend')}
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="teams-proposal-discard-btn"
                        pending={isDiscarding}
                        disabled={isApproving}
                        onClick={() => discardMutation.mutate(draft.outboundId)}
                        className={QUIET_BUTTON}
                      >
                        <Trash2Icon />
                        {t('teams.proposals.discard')}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </Surface>
      )}

      {/* Open teams_attention Items */}
      {(openAttention.length > 0 || !attentionQ.isSuccess) && (
        <Surface padding="none" className="mb-3 shrink-0">
          <h4 className={cn(SECTION_TITLE, 'px-3 pb-1.5 pt-2.5')}>
            {openAttention.length > 0
              ? t('teams.aiSidebar.attentionTitle', { count: openAttention.length })
              : t('teams.aiSidebar.attentionHeading')}
          </h4>
          {attentionQ.isPending ? (
            <p className={SECTION_NOTE}>{t('common.loading')}</p>
          ) : attentionQ.isError ? (
            <QueryErrorState
              title={t('teams.aiSidebar.attentionLoadFailed')}
              error={attentionQ.error}
              onRetry={() => void attentionQ.refetch()}
            />
          ) : (
            openAttention.map((item) => {
              const reasonLabel = enumLabel(t, 'teams.attention.reason', item.reason, {
                onUnknown: 'generic'
              })
              const isResolving = resolveMutation.isPending && resolveMutation.variables === item.id
              const isDismissing =
                dismissMutation.isPending && dismissMutation.variables === item.id
              const isSnoozing = snoozeMutation.isPending && snoozeMutation.variables === item.id
              const isBusy = isResolving || isDismissing || isSnoozing
              const matterTarget: TeamsMatterActionTarget = {
                conversationId,
                conversationTitle: convTitle,
                messageId: item.triggerMessageId,
                senderMri: item.triggerSenderMri,
                senderName: item.triggerSenderName,
                contentText: item.triggerPreview,
                teamsWebUrl: item.teamsWebUrl
              }
              return (
                <div key={item.id} data-testid="teams-sidebar-attention-item" className={SECTION}>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      title={reasonLabel.title}
                      className="min-w-0 truncate text-aux font-medium text-ink-fg"
                    >
                      {reasonLabel.text}
                    </span>
                    <time className="shrink-0 text-aux tabular-nums text-ink-fg-2">
                      {formatTeamsTimestamp(item.triggerSentAtMs, i18n.language)}
                    </time>
                  </div>
                  <p className="mt-1 line-clamp-2 text-aux text-ink-fg">
                    {cleanTeamsHumanLabel(item.triggerSenderName)
                      ? `${cleanTeamsHumanLabel(item.triggerSenderName)}: `
                      : ''}
                    {redactTeamsSensitiveUrls(item.triggerPreview)}
                  </p>
                  <div className="-ml-2 mt-1.5 flex flex-wrap gap-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="teams-attention-jump-btn"
                      onClick={() => onJumpToMessage(item.triggerMessageId)}
                      className={QUIET_BUTTON}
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
                    >
                      <CheckIcon />
                      {t('teams.attention.resolve')}
                    </Button>
                    <OverflowMenu
                      className="text-ink-fg-2"
                      // 抽屉的层级比 portal 出去的菜单高。
                      portal={!compact}
                      items={[
                        {
                          kind: 'action',
                          id: 'snooze',
                          testId: 'teams-attention-snooze-btn',
                          label: t('teams.attention.snooze'),
                          icon: <ClockIcon size={14} />,
                          disabled: isBusy,
                          onSelect: () => snoozeMutation.mutate(item.id)
                        },
                        {
                          kind: 'action',
                          id: 'dismiss',
                          testId: 'teams-attention-dismiss-btn',
                          label: t('teams.attention.dismiss'),
                          icon: <X size={14} aria-hidden />,
                          disabled: isBusy,
                          onSelect: () => dismissMutation.mutate(item.id)
                        },
                        { kind: 'separator', id: 'matter' },
                        {
                          kind: 'action',
                          id: 'create-matter',
                          testId: 'teams-attention-create-matter-btn',
                          label: t('teams.matterLink.createMatterAction'),
                          icon: <BriefcaseBusinessIcon size={14} />,
                          onSelect: () => {
                            if (onCreateMatter) onCreateMatter(matterTarget)
                            else setFallbackMatterAction({ mode: 'create', target: matterTarget })
                          }
                        },
                        {
                          kind: 'action',
                          id: 'link-matter',
                          testId: 'teams-attention-link-matter-btn',
                          label: t('teams.matterLink.linkExistingAction'),
                          icon: <Link2Icon size={14} />,
                          onSelect: () => {
                            if (onLinkMatter) onLinkMatter(matterTarget)
                            else setFallbackMatterAction({ mode: 'link', target: matterTarget })
                          }
                        }
                      ]}
                    />
                    {(isSnoozing || isDismissing) && (
                      <Loader2
                        size={14}
                        role="status"
                        aria-label={t('teams.attention.updating')}
                        data-testid="teams-attention-pending"
                        className="animate-spin self-center text-ink-fg-2"
                      />
                    )}
                  </div>
                </div>
              )
            })
          )}
        </Surface>
      )}

      {/* Unread / Recent Digest Summaries */}
      <Surface padding="none" className="shrink-0">
        <div className="flex min-h-9 items-center justify-between gap-1.5 pl-3 pr-1.5">
          <h4 className={SECTION_TITLE}>{t('teams.aiSidebar.digestTitle')}</h4>
          <div className="flex shrink-0 items-center gap-0.5">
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
                className={QUIET_BUTTON}
              >
                {generateDigestMutation.isPending ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCwIcon />
                )}
                {digests.length > 0
                  ? t('teams.aiSidebar.digestRefresh')
                  : t('teams.aiSidebar.digestGenerate')}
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
                  className="w-7 px-0 text-ink-fg-2"
                >
                  <SlidersHorizontalIcon />
                </Button>
              </HoverTip>
            )}
          </div>
        </div>
        {digestsQ.isPending || (generateDigestMutation.isPending && digests.length === 0) ? (
          <p className={SECTION_NOTE}>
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
          <div className="space-y-2 px-3 pb-3">
            <p className="text-aux text-ink-fg-2">{t('teams.aiSidebar.digestDisabledHint')}</p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="teams-digest-enable-btn"
              pending={enableDigestMutation.isPending || generateDigestMutation.isPending}
              onClick={() => enableDigestMutation.mutate()}
            >
              {t('teams.aiSidebar.digestEnableAction')}
            </Button>
          </div>
        ) : digests.length === 0 ? (
          <p className={SECTION_NOTE}>
            {digestEnabled && !aiDisabled
              ? t('teams.aiSidebar.digestEmptyEnabled')
              : t('teams.aiSidebar.digestEmpty')}
          </p>
        ) : (
          <>
            {generateDigestMutation.isPending && (
              <p className={SECTION_NOTE}>{t('teams.aiSidebar.digestGenerating')}</p>
            )}
            {digests.map((digest) => {
              const digestKind = digest.digestKind ?? 'unread'
              return (
                <div key={digest.id} data-testid="teams-digest-card" className={SECTION}>
                  <div
                    data-testid={`teams-digest-kind-${digestKind}`}
                    className="mb-1 text-aux text-ink-fg-2"
                  >
                    {digestKind === 'today'
                      ? t('teams.aiSidebar.todayDigestLabel')
                      : t('teams.aiSidebar.unreadDigestLabel')}
                  </div>
                  {digest.aiSummary && (
                    <p className="whitespace-pre-wrap text-aux text-ink-fg">{digest.aiSummary}</p>
                  )}
                  {digest.aiTopics && digest.aiTopics.length > 0 && (
                    <ul className="mt-1.5 space-y-1 text-aux text-ink-fg-2">
                      {digest.aiTopics.map((topic, idx) => (
                        <li key={idx}>
                          {topic.title && (
                            <span className="font-medium text-ink-fg">{topic.title}: </span>
                          )}
                          {topic.summary && <span>{topic.summary}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {digest.citations && digest.citations.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {digest.citations.map((cit) => (
                        <Button
                          key={cit.messageId}
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-testid="teams-digest-citation-btn"
                          onClick={() => onJumpToMessage(cit.messageId)}
                          className="h-6 max-w-full bg-ink-fg/[0.06] px-2 font-normal tabular-nums"
                        >
                          <span className="truncate">{citationLabel(cit)}</span>
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </>
        )}
      </Surface>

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
