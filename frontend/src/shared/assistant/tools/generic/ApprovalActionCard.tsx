// chat-panel P4 Phase 04a — ApprovalActionCard (email_flag / email_archive / email_pin).
//
// The generic approve/reject card for the simple preview-tier write tools that don't warrant a
// bespoke card: what will change, on which email, and the approve/reject row. Once it ran it is
// the receipt, with an undo when the result says what to restore. No editable fields (preview
// tier = approve/reject only).

import { useTranslation } from 'react-i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'

import { ApprovalActions, CardFrame, TerminalBanner, ToolRunFailure } from '../_cardShell'
import { CARD_BUTTON, deriveCardPhase } from '../_cardShell.lib'
import { emailActionSummary } from './emailActionText'
import { EmailActionTarget } from './EmailActionTarget'
import { useEmailReceiptUndo } from './useEmailReceiptUndo'

const TITLE_KEYS: Record<string, string> = {
  email_flag: 'emailFlag',
  email_archive: 'emailArchive',
  email_pin: 'emailPin'
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

export function ApprovalActionCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { toolName, result, respondToApproval } = props
  const { t } = useTranslation()
  const args = asRecord(props.args)
  const outcome = asRecord(result)
  const derived = deriveCardPhase(props)
  // email_flag on an email that no longer exists comes back as a normal result with ok:false.
  const notFound = derived === 'done' && outcome.ok === false
  const phase = notFound ? 'error' : derived
  const rawId = outcome.internal_id ?? args.internal_id
  const internalId = typeof rawId === 'number' ? rawId : null
  const { undo, state: undoState } = useEmailReceiptUndo(toolName, internalId, result)
  const undone = undoState === 'done'
  const title = TITLE_KEYS[toolName]
    ? t(`chat.approvalActionCard.title.${TITLE_KEYS[toolName]}`)
    : t('chat.approvalActionCard.title.fallback')

  return (
    <CardFrame title={title} phase={phase}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-aux text-ink-fg">
            {undone ? (
              <span role="status">
                {t('chat.approvalActionCard.undone', {
                  summary: emailActionSummary(toolName, args, t)
                })}
              </span>
            ) : (
              emailActionSummary(toolName, args, t)
            )}
          </div>
          <EmailActionTarget internalId={internalId} />
        </div>
        {undo && !undone ? (
          <Button
            variant="ghost"
            size="sm"
            pending={undoState === 'busy'}
            onClick={undo}
            className={cn('shrink-0', CARD_BUTTON)}
          >
            {t('common.undo')}
          </Button>
        ) : null}
      </div>
      {phase === 'pending' ? (
        <ApprovalActions
          onApprove={() => respondToApproval({ approved: true })}
          onReject={(reason) => respondToApproval({ approved: false, reason })}
          rejectReason
        />
      ) : notFound ? (
        // 邮件已经不在了，重试也没用。
        <div className="mt-1 text-aux text-fail">{t('chat.approvalActionCard.notFound')}</div>
      ) : phase === 'error' ? (
        <div className="mt-1">
          <ToolRunFailure
            title={t('chat.approvalActionCard.error')}
            action={title}
            result={result}
          />
        </div>
      ) : (
        <TerminalBanner phase={phase} reason={props.approval?.reason} />
      )}
    </CardFrame>
  )
}
