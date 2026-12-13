// chat-panel P4 Phase 04a — ApprovalActionCard (email_flag / email_archive / email_pin).
//
// The generic approve/reject card for the simple preview-tier write tools that don't warrant a
// bespoke card: what will change, on which email, and the approve/reject row. Once it ran it is
// the receipt, with an undo when the result says what to restore. No editable fields (preview
// tier = approve/reject only).

import { CheckCircle2, Loader2, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import {
  ApprovalActions,
  ApprovalIcon,
  CardFrame,
  TerminalBanner,
  ToolRunFailure
} from '../_cardShell'
import { deriveCardPhase } from '../_cardShell.lib'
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
    <CardFrame icon={<ApprovalIcon />} title={title} phase={phase}>
      <div className="flex items-start gap-1.5">
        {phase === 'done' ? (
          undone ? (
            <RotateCcw size={13} strokeWidth={2} className="mt-[3px] shrink-0 text-ink-fg-3" />
          ) : (
            <CheckCircle2 size={13} strokeWidth={2} className="mt-[3px] shrink-0 text-ok" />
          )
        ) : null}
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
          <button
            type="button"
            disabled={undoState === 'busy'}
            onClick={undo}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-aux text-coral transition-colors duration-fast hover:bg-coral/10 disabled:opacity-50"
          >
            {undoState === 'busy' ? <Loader2 size={11} className="animate-spin" /> : null}
            {t('common.undo')}
          </button>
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
        <TerminalBanner phase={phase} />
      )}
    </CardFrame>
  )
}
