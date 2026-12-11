// 恢复出来的待批准面板里「要批准的是什么」。
//
// 内容一律从网关当前登记的参数（`pending.input`，批准后执行的就是它）得出，服务端查到的事实另起
// 一行。除了不影响结果的内部标识，不认识的参数也照样列出来：漏掉一项就等于让人盲批。

import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { Disclosure } from '@shared/components/ui/Disclosure'
import { formatDate } from '@shared/format'

import {
  approvalFieldLabel,
  factHoldsAfter,
  inheritsWhenEmpty,
  INTERNAL_FIELDS
} from './approvalFields'
import type { PendingApprovalInfo } from './approvalRecordClient'
import { CardParams, type CardParam } from './tools/_cardShell'
import { buildToolA2UIPayload, type CalendarApprovalCardProps } from './tools/a2ui'
import { CalendarProposal } from './tools/calendar/CalendarApprovalCard'
import { emailActionSummary } from './tools/generic/emailActionText'
import { EmailActionTarget } from './tools/generic/EmailActionTarget'

const EMAIL_ACTION_TOOLS = new Set(['email_flag', 'email_archive', 'email_pin'])
const EMAIL_ID_FIELDS = new Set(['internal_id', 'draft_internal_id'])
const CALENDAR_WRITE_TOOLS = new Set([
  'calendar_event_reschedule',
  'calendar_event_rsvp',
  'calendar_event_delete'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** `*_at` 参数是毫秒时间戳，原样显示看不出是哪天。外部工具可能用秒：数字太小就不换算，免得写错日期。 */
function numberText(name: string, value: number, locale: string): string | number {
  const at = new Date(value)
  return name.endsWith('_at') && value >= 1e11 && !Number.isNaN(at.getTime())
    ? formatDate(at.toISOString(), locale)
    : value
}

function valueText(name: string, value: unknown, t: TFunction, locale: string): string {
  // 空值往往就是「清掉这一项」（例如解除上级），照样要列出来。
  if (value === null) return t('chat.approvalField.empty')
  if (typeof value === 'number') return String(numberText(name, value, locale))
  if (typeof value === 'string') return value.trim() === '' ? t('chat.approvalField.empty') : value
  if (typeof value === 'boolean') return t(`chat.approvalField.${value ? 'yes' : 'no'}`)
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    if (value.length === 0) return t('chat.approvalField.empty')
    // 命令里带空格的参数加引号，才看得出是一个参数还是几个。
    return name === 'argv'
      ? value.map((arg) => (/^[^\s"']+$/.test(arg) ? arg : JSON.stringify(arg))).join(' ')
      : value.join(', ')
  }
  return JSON.stringify(
    value,
    (key, item: unknown) => (typeof item === 'number' ? numberText(key, item, locale) : item),
    2
  )
}

function paramRows(
  toolName: string,
  input: Record<string, unknown>,
  t: TFunction,
  locale: string
): CardParam[] {
  return Object.entries(input)
    .filter(([name, value]) => value !== undefined && !INTERNAL_FIELDS.has(name))
    .map(([name, value]) => ({
      id: name,
      label: approvalFieldLabel(name, t),
      value:
        EMAIL_ID_FIELDS.has(name) && typeof value === 'number' ? (
          <EmailActionTarget internalId={value} />
        ) : (
          <div className="scrollbar-thin max-h-40 overflow-auto whitespace-pre-wrap break-words">
            {inheritsWhenEmpty(toolName, name, value)
              ? t('chat.approvalField.inherited')
              : valueText(name, value, t, locale)}
          </div>
        )
    }))
}

/** 服务端查到的事实（例如算好的收件人）。以工具名开头的那一行只是把参数重说一遍，不算。 */
function serverFact({ inputPreview, toolName }: PendingApprovalInfo): string | null {
  return inputPreview === toolName || inputPreview.startsWith(`${toolName}:`) ? null : inputPreview
}

function Proposal({ pending }: { pending: PendingApprovalInfo }): React.JSX.Element {
  const { t, i18n } = useTranslation()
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
  const rows = paramRows(toolName, input, t, i18n.language)
  return rows.length > 0 ? (
    <CardParams items={rows} />
  ) : (
    <div className="text-aux text-ink-fg-2">{t('agents.custom.runs.noParams')}</div>
  )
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
      <div className="mt-1.5 rounded-md border border-ink-border-soft bg-ink-1/60 px-2.5 py-2">
        {fact !== null && <div className="mb-1 break-words text-aux text-ink-fg">{fact}</div>}
        <Proposal key={pending.approvalId} pending={pending} />
      </div>
      <Disclosure
        key={pending.approvalId}
        title={t('agents.custom.runs.rawParams')}
        className="mt-2"
      >
        <pre className="scrollbar-thin max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md border border-ink-border-soft bg-ink-1/60 px-2.5 py-1.5 font-mono text-micro text-ink-fg-2">
          {pending.toolName}
          {'\n'}
          {JSON.stringify(pending.input, null, 2)}
        </pre>
      </Disclosure>
    </>
  )
}
