import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  Bell,
  Bot,
  Briefcase,
  Check,
  Clock,
  Eye,
  FileInput,
  Link2,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'

import {
  getTeamsApi,
  type TeamsAttentionItemDto,
  type TeamsConversationDetailDto,
  type TeamsOutboundItemDto
} from '@shared/api/teams'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { startTeamsChatWithPrompt } from '@shared/state/ai-chat-panel'
import { toastSuccess } from '@shared/state/toast'

import { TeamsMatterLinkPopover } from './TeamsMatterLinkPopover'
import {
  TeamsCreateMatterFromMessageDialog,
  TeamsLinkMessageToMatterDialog,
  type TeamsMatterActionTarget
} from './TeamsMessageMatterActions'
import { formatTeamsTimestamp } from './teamsMessageHelpers'

export interface TeamsAiSidebarProps {
  conversationId: string
  conversation: TeamsConversationDetailDto | undefined
  outboundItems: readonly TeamsOutboundItemDto[]
  compact?: boolean
  focusMessageId?: number | null
  focusThreadRootId?: number | null
  onJumpToMessage: (messageId: number) => void
  onInsertDraft: (draft: TeamsOutboundItemDto) => void
  onOutboundMutated: () => void
  onCreateMatter?: (target: TeamsMatterActionTarget) => void
  onLinkMatter?: (target: TeamsMatterActionTarget) => void
  onClose?: () => void
}

export function TeamsAiSidebar({
  conversationId,
  conversation,
  outboundItems,
  compact = false,
  focusMessageId = null,
  focusThreadRootId = null,
  onJumpToMessage,
  onInsertDraft,
  onOutboundMutated,
  onCreateMatter,
  onLinkMatter,
  onClose
}: TeamsAiSidebarProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()
  const [linkOpen, setLinkOpen] = useState(false)
  const [confirmedDraftIds, setConfirmedDraftIds] = useState<Record<string, boolean>>({})
  const [fallbackMatterAction, setFallbackMatterAction] = useState<{
    mode: 'create' | 'link'
    target: TeamsMatterActionTarget
  } | null>(null)

  const digestsQ = useQuery({
    queryKey: ['teams', 'digests', conversationId],
    queryFn: () => api.listDigests(conversationId, { limit: 10 }),
    staleTime: 20_000
  })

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

  const dismissMutation = useMutation({
    mutationFn: (attentionId: number) => api.dismissAttention(attentionId),
    onSuccess: () => {
      toastSuccess(t('teams.attention.dismissedToast'))
      void qc.invalidateQueries({ queryKey: ['teams', 'attention'] })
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
  const openAttention: TeamsAttentionItemDto[] = attentionQ.data?.items ?? []
  const digests = digestsQ.data?.items ?? []
  const convTitle = conversation?.displayName ?? conversationId
  const isWatched = conversation?.isWatched === true
  const needsAudienceConfirm = Boolean(
    conversation && (conversation.memberCount > 10 || conversation.hasExternalMembers)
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
              const approveDisabled = needsAudienceConfirm && !confirmed
              const isApproving =
                approveMutation.isPending && approveMutation.variables?.outboundId === draft.outboundId
              const isDiscarding =
                discardMutation.isPending && discardMutation.variables === draft.outboundId
              return (
                <div
                  key={draft.outboundId}
                  data-testid="teams-proposed-draft-card"
                  className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/70 p-2.5"
                >
                  <p className="whitespace-pre-wrap break-words text-body text-ink-fg-1">
                    {draft.bodyMarkdown}
                  </p>

                  {needsAudienceConfirm && (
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
                        {t('teams.proposals.audienceConfirmLabel', {
                          name: convTitle,
                          count: conversation?.memberCount ?? 0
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
                      onClick={() => onInsertDraft(draft)}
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
                          audienceConfirmed: needsAudienceConfirm ? confirmed : false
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
                    {item.triggerSenderName ? `${item.triggerSenderName}: ` : ''}
                    {item.triggerPreview}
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
                      variant="ghost"
                      data-testid="teams-attention-snooze-btn"
                      pending={isSnoozing}
                      disabled={isDismissing}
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
                      disabled={isSnoozing}
                      onClick={() => dismissMutation.mutate(item.id)}
                      className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
                    >
                      <Check size={11} aria-hidden="true" />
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
        <h4 className="text-aux font-semibold text-ink-fg-2">{t('teams.aiSidebar.digestTitle')}</h4>
        {digestsQ.isPending ? (
          <p className="text-aux text-ink-fg-3">{t('common.loading')}</p>
        ) : digestsQ.isError ? (
          <QueryErrorState
            title={t('teams.aiSidebar.digestTitle')}
            error={digestsQ.error}
            onRetry={() => void digestsQ.refetch()}
          />
        ) : digests.length === 0 ? (
          <p className="text-aux text-ink-fg-3">{t('teams.aiSidebar.digestEmpty')}</p>
        ) : (
          <div className="space-y-2">
            {digests.map((digest) => (
              <div
                key={digest.id}
                data-testid="teams-digest-card"
                className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-3/50 p-2.5"
              >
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
            ))}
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
