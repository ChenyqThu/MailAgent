import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import { getTeamsApi, type TeamsConversationDetailDto } from '@shared/api/teams'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { StatusText } from '@shared/components/ui/StatusText'
import { formatList } from '@shared/lib/formatList'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'

import { buildToolA2UIPayload, type TeamsSendApprovalCardProps } from '../a2ui'
import { extractUrlsFromMarkdown } from '../security/hashTeamsOutbound'
import { TeamsAttachmentNames } from './TeamsAttachmentNames'
import { ChatNotice } from '../../components/ChatNotice'
import { ApprovalActions, CardFrame, CardParams, CardText, CardTextArea, TerminalBanner, ToolRunFailure, type CardParam } from '../_cardShell'
import { deriveCardPhase, postApprovalEdit } from '../_cardShell.lib'
import { ApprovalExpiry } from '../ApprovalExpiry'
import { useChatComposerControls } from '../../components/composerControlsContext'
import { ruleDecisionOf } from '../../rules/decision'
import { RuleFromCardSheet } from '../../rules/RuleFromCardSheet'
import { useSendApprovalGate } from '../../rules/useSendApprovalGate'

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
  const { t, i18n } = useTranslation()
  const phase = deriveCardPhase(props)
  const data = propsOf(args, result)
  // 「以后这类……」的预览凭对话面提供的会话编号给出事项范围。
  const sessionId = useChatComposerControls()?.sessionId

  const [body, setBody] = useState(data.bodyMarkdown)
  const [edited, setEdited] = useState(false)
  const [prevProposedBody, setPrevProposedBody] = useState(data.bodyMarkdown)
  if (!edited && prevProposedBody !== data.bodyMarkdown) {
    setPrevProposedBody(data.bodyMarkdown)
    setBody(data.bodyMarkdown)
  }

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
        <span className="inline-flex flex-wrap items-center gap-x-2.5">
          <span data-testid="teams-approval-conv-name" className="font-medium text-ink-fg">
            {conversationName}
          </span>
          <span className="text-ink-fg-2">{chatTypeLabel.text}</span>
          {memberCount > 0 && (
            <span className="text-ink-fg-2">
              {t('teams.header.memberCount', { count: memberCount })}
            </span>
          )}
          {hasExternalMembers && <StatusText tone="warn">{t('teams.header.external')}</StatusText>}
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
        <span data-testid="teams-approval-mentions">
          {formatList(
            resolvedMentions.map((m) => `@${m.displayName}`),
            i18n.language,
            'unit'
          )}
        </span>
      )
    })
  }

  if (data.attachments && data.attachments.length > 0) {
    targetParams.push({
      id: 'attachments',
      label: t('chat.teamsSendApproval.attachments'),
      value: <TeamsAttachmentNames sources={data.attachments} />
    })
  }

  const trimmedEmpty = body.trim().length === 0
  const { remainingMs } = useSendApprovalGate(toolCallId, phase === 'pending')
  const expired = remainingMs !== null && remainingMs <= 0

  const onApprove = async (): Promise<void> => {
    await postApprovalEdit(toolCallId, {
      body_markdown: body
    })
    await respondToApproval({ approved: true })
  }

  const onReject = (reason?: string): Promise<void> =>
    respondToApproval({ approved: false, reason })

  return (
    <CardFrame
      title={t('chat.teamsSendApproval.title')}
      phase={phase}
    >
      {phase === 'pending' ? (
        <div className="space-y-2.5" data-testid="teams-send-approval-card">
          <CardParams items={targetParams} />

          {Boolean(data.crossConversationWarning) && (
            <ChatNotice tone="warn" data-testid="teams-approval-cross-conv-warning">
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
            </ChatNotice>
          )}

          <div>
            <label
              htmlFor={`teams-approval-body-${toolCallId}`}
              className="mb-1 block text-aux text-ink-fg-2"
            >
              {t('chat.teamsSendApproval.body')}
            </label>
            <CardTextArea
              id={`teams-approval-body-${toolCallId}`}
              data-testid="teams-approval-body"
              value={body}
              onChange={(e) => {
                setEdited(true)
                setBody(e.target.value)
              }}
              rows={6}
              aria-label={t('chat.teamsSendApproval.bodyAria')}
            />
            {trimmedEmpty && (
              <p className="mt-1 text-aux text-fail">{t('chat.teamsSendApproval.emptyBody')}</p>
            )}
          </div>

          {detectedUrls.length > 0 && (
            <ChatNotice tone="warn" data-testid="teams-approval-urls">
              {t('chat.teamsSendApproval.urlsTitle', { count: detectedUrls.length })}
              <ul className="mt-0.5 space-y-0.5 font-mono">
                {detectedUrls.map((url) => (
                  <li key={url} className="break-all">
                    {url}
                  </li>
                ))}
              </ul>
            </ChatNotice>
          )}

          <ApprovalExpiry
            remainingMs={remainingMs}
            expiredText={t('chat.teamsSendApproval.expired')}
          />

          <ApprovalActions
            onApprove={onApprove}
            onReject={onReject}
            approveLabel={t('chat.teamsSendApproval.approve')}
            disabled={expired || trimmedEmpty}
            rejectReason
          />
        </div>
      ) : phase === 'done' ? (
        <div className="space-y-2" data-testid="teams-send-approval-done">
          <CardParams items={targetParams} />
          <CardText>{data.bodyMarkdown}</CardText>
          <div className="text-aux text-ink-fg-2">
            {data.scheduled
              ? t('chat.teamsSendApproval.queuedHint', {
                  seconds: data.undoWindowSeconds ?? 10
                })
              : t('chat.teamsSendApproval.sentHint')}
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
          <CardText>{data.bodyMarkdown}</CardText>
          <TerminalBanner phase={phase} reason={props.approval?.reason} />
        </div>
      )}
      <RuleFromCardSheet
        toolName="teams_prepare_send"
        toolCallId={toolCallId}
        decision={ruleDecisionOf(phase, props.approval)}
        sessionId={sessionId}
      />
    </CardFrame>
  )
}
