import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { Check, Copy, FileInput, MessageSquareMore } from 'lucide-react'

import { getTeamsApi, type TeamsConversationDetailDto } from '@shared/api/teams'
import { Button } from '@shared/components/ui/button'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { useTeamsWorkspace } from '@shared/state/teams'
import { toastSuccess } from '@shared/state/toast'

import { CardFrame, CardParams, ToolRunFailure, type CardParam } from '../_cardShell'
import { deriveCardPhase } from '../_cardShell.lib'

interface TeamsProposalData {
  conversationId: string
  bodyMarkdown: string
  quotedMessageId: number | null
  replyRootId: number | null
  outboundId: string | null
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null
}

function readProposalData(args: unknown, result: unknown): TeamsProposalData {
  const a = asObj(args)
  const r = asObj(result)
  const conversationId = String(r?.conversation_id ?? a?.conversation_id ?? '').trim()
  const bodyMarkdown = String(a?.body_markdown ?? '')
  const rawQuoted = r?.quoted_message_id ?? a?.quoted_message_id
  const rawRoot = r?.reply_root_id ?? a?.reply_root_id
  const quotedMessageId =
    typeof rawQuoted === 'number' && Number.isFinite(rawQuoted) ? rawQuoted : null
  const replyRootId = typeof rawRoot === 'number' && Number.isFinite(rawRoot) ? rawRoot : null
  const outboundId = typeof r?.outbound_id === 'string' ? r.outbound_id : null
  return {
    conversationId,
    bodyMarkdown,
    quotedMessageId,
    replyRootId,
    outboundId
  }
}

export function TeamsReplyProposalCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { args, result, toolCallId } = props
  const { t } = useTranslation()
  const navigate = useNavigate()
  const phase = deriveCardPhase(props)
  const data = readProposalData(args, result)

  const [body, setBody] = useState(data.bodyMarkdown)
  const [edited, setEdited] = useState(false)
  const [copied, setCopied] = useState(false)
  const [prevProposed, setPrevProposed] = useState(data.bodyMarkdown)
  if (!edited && prevProposed !== data.bodyMarkdown) {
    setPrevProposed(data.bodyMarkdown)
    setBody(data.bodyMarkdown)
  }

  const convQ = useQuery<TeamsConversationDetailDto>({
    queryKey: qk.teams.conversation(data.conversationId),
    queryFn: () => getTeamsApi().getConversation(data.conversationId),
    enabled: Boolean(data.conversationId),
    staleTime: 15_000,
    meta: { optional: '会话元数据用于补全名称与类型标签，读取失败时仍可用工具参数审批' }
  })

  const conv = convQ.data
  const conversationName = conv?.displayName || data.conversationId
  const chatType = conv?.chatType ?? 'group'
  const chatTypeLabel = enumLabel(t, 'teams.chatType', chatType, { onUnknown: 'generic' })

  const params: CardParam[] = []
  if (data.conversationId) {
    params.push({
      id: 'conversation',
      label: t('chat.teamsReplyProposal.conversation'),
      accent: true,
      value: (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-ink-fg">{conversationName}</span>
          <span className="rounded bg-ink-3 px-1.5 py-0.5 text-aux text-ink-fg-2">
            {chatTypeLabel.text}
          </span>
        </span>
      )
    })
  }
  if (data.quotedMessageId !== null || data.replyRootId !== null) {
    params.push({
      id: 'context',
      label: t('chat.teamsSendApproval.threadContext'),
      value: (
        <span className="inline-flex flex-wrap gap-2 text-aux text-ink-fg-2">
          {data.quotedMessageId !== null && (
            <span>{t('chat.teamsSendApproval.quotedContext', { id: data.quotedMessageId })}</span>
          )}
          {data.replyRootId !== null && (
            <span>{t('chat.teamsSendApproval.threadRootContext', { id: data.replyRootId })}</span>
          )}
        </span>
      )
    })
  }

  const handleFillComposer = (): void => {
    if (!data.conversationId) return
    useTeamsWorkspace.getState().injectComposerDraft({
      conversationId: data.conversationId,
      bodyMarkdown: body,
      quotedMessageId: data.quotedMessageId,
      replyRootId: data.replyRootId
    })
    void navigate({ to: '/teams' })
    toastSuccess(t('teams.proposals.insertedToast'))
  }

  const handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(body)
      setCopied(true)
      toastSuccess(t('chat.messageActions.copyOk'))
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      /* clipboard blocked */
    }
  }

  return (
    <CardFrame
      icon={<MessageSquareMore size={13} strokeWidth={2} />}
      title={t('chat.teamsReplyProposal.title')}
      phase={phase}
    >
      {phase === 'error' ? (
        <ToolRunFailure
          title={t('chat.teamsReplyProposal.error')}
          action="teams_reply_propose"
          result={result}
        />
      ) : (
        <div className="space-y-2.5" data-testid="teams-reply-proposal-card">
          {params.length > 0 && <CardParams items={params} />}

          <div>
            <label
              htmlFor={`teams-proposal-body-${toolCallId}`}
              className="mb-1 block text-aux font-medium text-ink-fg-2"
            >
              {t('chat.teamsReplyProposal.bodyLabel')}
            </label>
            <textarea
              id={`teams-proposal-body-${toolCallId}`}
              data-testid="teams-reply-proposal-textarea"
              value={body}
              onChange={(e) => {
                setEdited(true)
                setBody(e.target.value)
              }}
              rows={4}
              className="scrollbar-thin w-full resize-y rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2 px-2.5 py-2 text-aux leading-relaxed text-ink-fg outline-none transition-colors focus:border-coral/50"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-aux text-ink-fg-3">
              {t('teams.proposals.neverAutoSendHint')}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="teams-reply-proposal-copy-btn"
                disabled={body.trim().length === 0}
                onClick={() => void handleCopy()}
                className="h-7 gap-1 px-2.5 text-aux"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{t('chat.messageActions.copy')}</span>
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                data-testid="teams-reply-proposal-fill-btn"
                disabled={!data.conversationId || body.trim().length === 0}
                onClick={handleFillComposer}
                className="h-7 gap-1.5 px-3 text-aux"
              >
                <FileInput size={12} />
                <span>{t('chat.teamsReplyProposal.fillBtn')}</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </CardFrame>
  )
}
