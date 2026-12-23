// 恢复出来的待批准面板里「要批准的是什么」。
//
// 内容一律从网关当前登记的参数（`pending.input`，批准后执行的就是它）得出，服务端查到的事实另起
// 一行。除了不影响结果的内部标识，不认识的参数也照样列出来：漏掉一项就等于让人盲批。

import { useTranslation } from 'react-i18next'

import { factHoldsAfter } from './approvalFields'
import type { PendingApprovalInfo } from './approvalRecordClient'
import { ApprovalInputFields, RawParams } from './tools/ApprovalInput'
import { buildToolA2UIPayload, type CalendarApprovalCardProps } from './tools/a2ui'
import { CalendarProposal } from './tools/calendar/CalendarApprovalCard'
import { emailActionSummary } from './tools/generic/emailActionText'
import { EmailActionTarget } from './tools/generic/EmailActionTarget'

const EMAIL_ACTION_TOOLS = new Set(['email_flag', 'email_archive', 'email_pin'])
const CALENDAR_WRITE_TOOLS = new Set([
  'calendar_event_reschedule',
  'calendar_event_rsvp',
  'calendar_event_delete'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 服务端查到的事实（例如算好的收件人）。以工具名开头的那一行只是把参数重说一遍，不算。 */
function serverFact({ inputPreview, toolName }: PendingApprovalInfo): string | null {
  return inputPreview === toolName || inputPreview.startsWith(`${toolName}:`) ? null : inputPreview
}

function Proposal({ pending }: { pending: PendingApprovalInfo }): React.JSX.Element {
  const { t } = useTranslation()
  const { toolName, input } = pending
  if (!isRecord(input)) {
    return <div className="text-aux text-warn">{t('agents.custom.runs.paramsUnreadable')}</div>
  }
  if (EMAIL_ACTION_TOOLS.has(toolName)) {
    return (
      <>
        <div className="text-aux text-ink-fg">{emailActionSummary(toolName, input, t)}</div>
        <EmailActionTarget
          internalId={typeof input.internal_id === 'number' ? input.internal_id : null}
        />
      </>
    )
  }
  if (CALENDAR_WRITE_TOOLS.has(toolName)) {
    const props = buildToolA2UIPayload(toolName, { args: input })?.props
    return <CalendarProposal data={props as unknown as CalendarApprovalCardProps} pending />
  }
  return <ApprovalInputFields toolName={toolName} input={input} />
}

export function PendingApprovalDetails({
  pending: proposal,
  edits
}: {
  pending: PendingApprovalInfo
  /** 在面板里改过、批准时会一起提交的字段。 */
  edits: Record<string, unknown>
}): React.JSX.Element {
  const { t } = useTranslation()
  const edited = isRecord(proposal.input) && Object.keys(edits).length > 0
  const pending = edited
    ? { ...proposal, input: { ...(proposal.input as Record<string, unknown>), ...edits } }
    : proposal
  const fact = factHoldsAfter(edits) ? serverFact(pending) : null
  return (
    <>
      {pending.destructive && (
        <div className="mt-1.5 text-aux font-medium text-fail">
          {t('chat.mcpApprovalCard.destructiveWarning')}
        </div>
      )}
      <div className="mt-2">
        {fact !== null && <div className="mb-1 break-words text-aux text-ink-fg">{fact}</div>}
        <Proposal key={pending.approvalId} pending={pending} />
      </div>
      <RawParams key={pending.approvalId} toolName={pending.toolName} input={pending.input} />
    </>
  )
}
