import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { ExternalLink, Link2, Send, ShieldAlert, Users } from 'lucide-react'

import { getTeamsApi, type TeamsConversationDetailDto } from '@shared/api/teams'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'

import { buildToolA2UIPayload, type TeamsSendApprovalCardProps } from '../a2ui'
import { extractUrlsFromMarkdown } from '../security/hashTeamsOutbound'
import {
  ApprovalActions,
  CardFrame,
  CardParams,
  TerminalBanner,
  ToolRunFailure,
  type CardParam
} from '../_cardShell'
import { deriveCardPhase, postApprovalEdit } from '../_cardShell.lib'

function propsOf(args: unknown, result: unknown): TeamsSendApprovalCardProps {
  const payload = buildToolA2UIPayload('teams_prepare_send', { args, result })
  return (payload?.props ?? {
    conversationId: '',
    bodyMarkdown: '',
    mentions: []
  }) as unknown as TeamsSendApprovalCardProps
}

export function TeamsSendApprovalCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { args, result, toolCallId, respondToApproval } = props
  const { t } = useTranslation()
  const phase = deriveCardPhase(props)
  const data = propsOf(args, result)

  const [body, setBody] = useState(data.bodyMarkdown)
  const [edited, setEdited] = useState(false)
  const [prevProposedBody, setPrevProposedBody] = useState(data.bodyMarkdown)
  if (!edited && prevProposedBody !== data.bodyMarkdown) {
    setPrevProposedBody(data.bodyMarkdown)
    setBody(data.bodyMarkdown)
  }

  const [audienceConfirmed, setAudienceConfirmed] = useState(data.audienceConfirmed === true)

  const convQ = useQuery<TeamsConversationDetailDto>({
    queryKey: qk.teams.conversation(data.conversationId),
    queryFn: () => getTeamsApi().getConversation(data.conversationId),
    enabled: Boolean(data.conversationId),
    staleTime: 15_000,
    meta: { optional: '会话元数据用于补全名称与成员提示，读取失败时仍可用工具参数审批' }
  })

  const conv = convQ.data
  const chatType = data.chatType || conv?.chatType || 'group'
  const fallbackConvName = t(`teams.untitled.${chatType}`, {
    defaultValue: t('teams.untitled.default')
  })
  const conversationName =
    cleanTeamsHumanLabel(data.conversationName) ||
    cleanTeamsHumanLabel(conv?.displayName) ||
    fallbackConvName
  const memberCount = data.memberCount ?? conv?.memberCount ?? 0
  const hasExternalMembers = data.hasExternalMembers ?? conv?.hasExternalMembers ?? false
  const rosterKnown =
    (data as unknown as { rosterKnown?: boolean }).rosterKnown ?? conv?.rosterKnown ?? true
  const requiresAudienceConfirm = Boolean(
    data.requiresAudienceConfirm ||
      memberCount > 10 ||
      hasExternalMembers ||
      (rosterKnown === false && chatType !== 'notes')
  )

  const resolvedMentions = useMemo(() => {
    if (data.resolvedMentions && data.resolvedMentions.length > 0) {
      return data.resolvedMentions
    }
    const membersByMri = new Map((conv?.members ?? []).map((m) => [m.mri.toLowerCase(), m]))
    return data.mentions.map((m) => {
      const hit = membersByMri.get(m.mri.toLowerCase())
      return {
        mri: m.mri,
        displayName: hit?.displayName || m.displayName || m.mri
      }
    })
  }, [conv?.members, data.mentions, data.resolvedMentions])

  const detectedUrls = useMemo(() => {
    const liveUrls = extractUrlsFromMarkdown(body)
    const serverUrls = data.detectedUrls ?? []
    return Array.from(new Set([...liveUrls, ...serverUrls]))
  }, [body, data.detectedUrls])

  const chatTypeLabel = enumLabel(t, 'teams.chatType', chatType, { onUnknown: 'generic' })

  const targetParams: CardParam[] = [
    {
      id: 'conversation',
      label: t('chat.teamsSendApproval.conversation'),
      accent: true,
      value: (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span data-testid="teams-approval-conv-name" className="font-medium text-ink-fg">
            {conversationName}
          </span>
          <span className="rounded bg-ink-3 px-1.5 py-0.5 text-aux text-ink-fg-2">
            {chatTypeLabel.text}
          </span>
          {memberCount > 0 && (
            <span className="inline-flex items-center gap-1 text-aux text-ink-fg-3">
              <Users size={11} aria-hidden="true" />
              <span>{t('teams.header.memberCount', { count: memberCount })}</span>
            </span>
          )}
          {hasExternalMembers && (
            <span className="inline-flex items-center gap-1 rounded bg-warn/15 px-1.5 py-0.5 text-aux text-warn">
              <ShieldAlert size={11} aria-hidden="true" />
              <span>{t('teams.header.external')}</span>
            </span>
          )}
        </span>
      )
    }
  ]

  if (data.quotedMessageId !== undefined || data.replyRootId !== undefined) {
    targetParams.push({
      id: 'context',
      label: t('chat.teamsSendApproval.threadContext'),
      value: (
        <span className="inline-flex flex-wrap gap-2 text-aux text-ink-fg-2">
          {data.quotedMessageId !== undefined && (
            <span>{t('chat.teamsSendApproval.quotedContext', { id: data.quotedMessageId })}</span>
          )}
          {data.replyRootId !== undefined && (
            <span>{t('chat.teamsSendApproval.threadRootContext', { id: data.replyRootId })}</span>
          )}
        </span>
      )
    })
  }

  if (resolvedMentions.length > 0) {
    targetParams.push({
      id: 'mentions',
      label: t('chat.teamsSendApproval.mentions'),
      value: (
        <span data-testid="teams-approval-mentions" className="inline-flex flex-wrap gap-1">
          {resolvedMentions.map((m) => (
            <span
              key={`${m.mri}-${m.displayName}`}
              className="rounded bg-coral/12 px-1.5 py-0.5 text-aux text-coral"
            >
              @{m.displayName}
            </span>
          ))}
        </span>
      )
    })
  }

  const trimmedEmpty = body.trim().length === 0
  const approveBlocked = trimmedEmpty || (requiresAudienceConfirm && !audienceConfirmed)

  const onApprove = async (): Promise<void> => {
    await postApprovalEdit(toolCallId, {
      body_markdown: body,
      ...(requiresAudienceConfirm ? { audience_confirmed: true } : {})
    })
    await respondToApproval({ approved: true })
  }

  const onReject = (reason?: string): Promise<void> =>
    respondToApproval({ approved: false, reason })

  return (
    <CardFrame
      icon={<Send size={13} strokeWidth={2} />}
      title={t('chat.teamsSendApproval.title')}
      phase={phase}
    >
      {phase === 'pending' ? (
        <div className="space-y-2.5" data-testid="teams-send-approval-card">
          <CardParams items={targetParams} />

          {Boolean(data.crossConversationWarning) && (
            <div
              data-testid="teams-approval-cross-conv-warning"
              className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn/12 px-2.5 py-2 text-aux text-warn"
            >
              <ShieldAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                {(() => {
                  const safeLabels = (
                    data.readSourceLabels && data.readSourceLabels.length > 0
                      ? data.readSourceLabels
                      : data.readSources ?? []
                  )
                    .map((s) => cleanTeamsHumanLabel(s) || t('teams.untitled.default'))
                    .filter(Boolean)
                  return t('chat.teamsSendApproval.crossConvWarning', {
                    detail:
                      typeof data.crossConversationWarning === 'string'
                        ? cleanTeamsHumanLabel(data.crossConversationWarning) ||
                          t('teams.proposals.crossConvDefaultDetail')
                        : safeLabels.length > 0
                          ? t('teams.proposals.crossConvReadSourcesDetail', {
                              sources: safeLabels.join(', ')
                            })
                          : t('teams.proposals.crossConvDefaultDetail')
                  })
                })()}
              </span>
            </div>
          )}

          <div>
            <label
              htmlFor={`teams-approval-body-${toolCallId}`}
              className="mb-1 block text-aux font-medium text-ink-fg-2"
            >
              {t('chat.teamsSendApproval.body')}
            </label>
            <textarea
              id={`teams-approval-body-${toolCallId}`}
              data-testid="teams-approval-body"
              value={body}
              onChange={(e) => {
                setEdited(true)
                setBody(e.target.value)
              }}
              rows={6}
              aria-label={t('chat.teamsSendApproval.bodyAria')}
              className="scrollbar-thin w-full resize-y rounded-lg border border-ink-border-soft bg-ink-2 px-2.5 py-2 text-body leading-relaxed text-ink-fg outline-none focus:border-coral/50"
            />
            {trimmedEmpty && (
              <p className="mt-1 text-aux text-fail">{t('chat.teamsSendApproval.emptyBody')}</p>
            )}
          </div>

          {detectedUrls.length > 0 && (
            <div
              data-testid="teams-approval-urls"
              className="rounded-md border border-warn/30 bg-warn/10 px-2.5 py-2 text-aux"
            >
              <div className="flex items-center gap-1.5 font-medium text-warn">
                <Link2 size={12} aria-hidden="true" />
                <span>{t('chat.teamsSendApproval.urlsTitle', { count: detectedUrls.length })}</span>
              </div>
              <ul className="mt-1 space-y-0.5 font-mono text-micro text-ink-fg-1">
                {detectedUrls.map((url) => (
                  <li key={url} className="flex items-center gap-1 break-all">
                    <ExternalLink size={10} className="shrink-0 text-warn" aria-hidden="true" />
                    <span>{url}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {requiresAudienceConfirm && (
            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-warn/40 bg-warn/10 px-2.5 py-2 text-aux text-warn">
              <input
                type="checkbox"
                data-testid="teams-approval-audience-confirm"
                checked={audienceConfirmed}
                onChange={(e) => setAudienceConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium">
                  {t('chat.teamsSendApproval.audienceWarning', { count: memberCount })}
                </span>
                <span className="block text-ink-fg-1">
                  {t('chat.teamsSendApproval.audienceConfirmCheckbox')}
                </span>
              </span>
            </label>
          )}

          <ApprovalActions
            onApprove={onApprove}
            onReject={onReject}
            approveLabel={t('chat.teamsSendApproval.approve')}
            disabled={approveBlocked}
            rejectReason
          />
        </div>
      ) : phase === 'done' ? (
        <div className="space-y-2" data-testid="teams-send-approval-done">
          <CardParams items={targetParams} />
          <p className="whitespace-pre-wrap break-words rounded-md border border-ink-border-soft bg-ink-2 px-2.5 py-2 text-body text-ink-fg-1">
            {data.bodyMarkdown}
          </p>
          <div className="flex items-center gap-1.5 text-aux text-ok">
            <Send size={13} aria-hidden="true" />
            <span>
              {data.scheduled
                ? t('chat.teamsSendApproval.queuedHint', {
                    seconds: data.undoWindowSeconds ?? 10
                  })
                : t('chat.teamsSendApproval.sentHint')}
            </span>
          </div>
        </div>
      ) : phase === 'error' ? (
        <ToolRunFailure
          title={t('chat.teamsSendApproval.error')}
          action={t('chat.teamsSendApproval.title')}
          result={result}
        />
      ) : (
        <div className="space-y-2">
          <CardParams items={targetParams} />
          <p className="whitespace-pre-wrap break-words text-body text-ink-fg-2">
            {data.bodyMarkdown}
          </p>
          <TerminalBanner phase={phase} />
        </div>
      )}
    </CardFrame>
  )
}
