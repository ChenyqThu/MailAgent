// chat-panel P4 Phase 04b — SendApprovalCard (email_prepare_send, blocking tier).
//
// The final human gate before a REAL outbound send. While the approval is pending it shows the
// full draft — To / CC / BCC / Subject / Body — ALL editable, plus safety warnings (external /
// personal recipients, sensitive terms) and an approval-expiry countdown. "允许发送" sends as
// shown; editing any field then "允许发送" = "修改后继续" (the edit rides the 04a resolve
// side-channel so the gateway re-computes the content hash over the edited payload while the
// ai@6 history input — hence the signed approval — stays valid). "取消" rejects. An approved
// send waits in the same 10 s queue as the composer: the card counts down with 撤销, and undo puts
// the content into a new-mail composer, or Drafts in a window without one (the approval is spent,
// so the human send path takes over).
// Renders from the SHARED a2ui mapper so card + audit can't diverge.

import { useEffect, useMemo, useState } from 'react'
import { Send, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import type { ScheduledSend } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { plaintextToHtml } from '@shared/lib/plaintext_html'
import { toastInfo } from '@shared/state/toast'
import {
  trackScheduledSend,
  undoScheduledSend
} from '@shared/components/email/compose/pendingSends'
import { useComposeContext } from '@shared/components/email/compose/useComposeContext'

import { buildToolA2UIPayload, type SendApprovalCardProps } from '../a2ui'
import { detectExternalRecipients, detectSensitiveTerms } from '../security/hashOutboundPayload'
import {
  ApprovalActions,
  CardFrame,
  TerminalBanner,
  ToolRunFailure,
  type CardPill
} from '../_cardShell'
import { deriveCardPhase, postApprovalEdit } from '../_cardShell.lib'
import { useChatComposerControls } from '../../components/composerControlsContext'
import { ruleDecisionOf } from '../../rules/decision'
import { mergeRecipients } from '../../rules/recipients'
import { RuleFromCardSheet } from '../../rules/RuleFromCardSheet'
import { TaskGrantLine } from '../../rules/TaskGrantLine'
import {
  asSystemCancelReason,
  registerGrantIntent,
  releasedByOf,
  taskGrantOf,
  type ReleasedBy,
  type SystemCancelReason
} from '../../rules/taskGrant'
import { useGrantable } from '../../rules/useGrantable'

/** Mirrors the domain ApprovalGuard DEFAULT_APPROVAL_TTL_MS (5 min). The domain expiry is the
 *  authoritative gate; this client-side countdown (from when the card mounted ≈ when the
 *  approval was registered) is an approximate urgency signal only. */
const SEND_APPROVAL_TTL_MS = 5 * 60 * 1000

function propsOf(args: unknown, result: unknown): SendApprovalCardProps {
  const payload = buildToolA2UIPayload('email_prepare_send', { args, result })
  return (payload?.props ?? {
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    bodyMarkdown: ''
  }) as unknown as SendApprovalCardProps
}

const QUEUE_PILL = {
  queued: { labelKey: 'chat.approvalShell.phase.queued', klass: 'bg-ink-3 text-ink-fg-2' },
  sending: { labelKey: 'chat.approvalShell.phase.sending', klass: 'bg-info/15 text-info' },
  sent: { labelKey: 'chat.approvalShell.phase.sent', klass: 'bg-ok/15 text-ok' },
  cancelled: { labelKey: 'chat.approvalShell.phase.cancelled', klass: 'bg-ink-3 text-ink-fg-2' },
  notSent: { labelKey: 'chat.approvalShell.phase.notSent', klass: 'bg-fail/15 text-fail' },
  unknown: { labelKey: 'chat.approvalShell.phase.sendUnknown', klass: 'bg-warn/15 text-warn' }
} satisfies Record<string, CardPill>

/** 后台撤回（规则或授权被撤销、重启、退出、过点）的原因；人自己撤销或没有原因时为 null。 */
function systemCancelReasonOf(row: ScheduledSend | undefined): SystemCancelReason | null {
  if (row?.status !== 'cancelled') return null
  return asSystemCancelReason((row as { cancel_reason?: unknown }).cancel_reason)
}

/** 进了发送队列的代发：工具本身「完成」只代表排上队了，胶囊要跟着这封信实际的结果走。 */
function queuedSendPill(
  row: ScheduledSend | undefined,
  lookupFailed: boolean,
  counting: boolean
): CardPill {
  const status = row?.status
  if (status === 'sent') return QUEUE_PILL.sent
  if (status === 'cancelled') {
    return systemCancelReasonOf(row) === null ? QUEUE_PILL.cancelled : QUEUE_PILL.notSent
  }
  if (status === 'failed') {
    return row?.error_code === 'E_SEND_RESULT_UNKNOWN' ? QUEUE_PILL.unknown : QUEUE_PILL.notSent
  }
  if (status === 'sending') return QUEUE_PILL.sending
  // 倒计时里查不到状态时正文仍写「N 秒后发出」，胶囊跟正文一致。
  if (status === undefined && lookupFailed && !counting) return QUEUE_PILL.unknown
  return QUEUE_PILL.queued
}

/** Parse a recipients text field (comma / semicolon / newline separated) into a clean list. */
function parseRecipients(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export function SendApprovalCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { args, result, toolCallId, respondToApproval } = props
  const { t } = useTranslation()
  const phase = deriveCardPhase(props)
  const data = propsOf(args, result)

  const [toText, setToText] = useState(data.to.join(', '))
  const [ccText, setCcText] = useState(data.cc.join(', '))
  const [bccText, setBccText] = useState(data.bcc.join(', '))
  const [subject, setSubject] = useState(data.subject)
  const [body, setBody] = useState(data.bodyMarkdown)

  // 「本任务内」：只在 Gateway 说能设时才显示勾选框；勾了就在批准之前登记意图。
  const grantable = useGrantable(toolCallId, phase === 'pending')
  const [grantChecked, setGrantChecked] = useState(false)
  const [intentRejected, setIntentRejected] = useState(false)

  // composer-parity dogfood-2 #3 — same streaming-args latch as DraftReplyCard: the five fields are
  // seeded from the proposed input, which is still empty when the card first mounts (input-streaming),
  // so plain useState left every field blank at the send gate. Until the user edits any field, keep
  // them synced to the latest proposed values (adjust-on-prop-change, react.dev); once edited, the
  // user's text wins so "允许发送" sends exactly what is shown.
  const [edited, setEdited] = useState(false)
  const proposedKey = JSON.stringify([data.to, data.cc, data.bcc, data.subject, data.bodyMarkdown])
  const [prevProposedKey, setPrevProposedKey] = useState(proposedKey)
  if (!edited && prevProposedKey !== proposedKey) {
    setPrevProposedKey(proposedKey)
    setToText(data.to.join(', '))
    setCcText(data.cc.join(', '))
    setBccText(data.bcc.join(', '))
    setSubject(data.subject)
    setBody(data.bodyMarkdown)
  }
  /** Wrap a field setter so the first user edit latches `edited` (stops the proposed-body resync). */
  const editing =
    (setter: (v: string) => void) =>
    (v: string): void => {
      setEdited(true)
      setter(v)
    }

  // Approximate expiry countdown (domain guard is the real enforcement).
  const [remainingMs, setRemainingMs] = useState(SEND_APPROVAL_TTL_MS)
  useEffect(() => {
    if (phase !== 'pending') return
    const mountedAt = Date.now()
    const tick = (): void =>
      setRemainingMs(Math.max(0, SEND_APPROVAL_TTL_MS - (Date.now() - mountedAt)))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [phase])

  const curTo = parseRecipients(toText)
  const curCc = parseRecipients(ccText)
  const curBcc = parseRecipients(bccText)

  const externals = useMemo(
    () => detectExternalRecipients({ to: curTo, cc: curCc, bcc: curBcc }),
    [toText, ccText, bccText] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const sensitive = useMemo(() => detectSensitiveTerms({ subject, body }), [subject, body])

  const expired = remainingMs <= 0
  const noRecipients = curTo.length === 0

  const onApprove = async (): Promise<void> => {
    if (grantable && grantChecked && !(await registerGrantIntent(toolCallId))) {
      setGrantChecked(false)
      setIntentRejected(true)
    }
    // Always post what the card shows: the gateway may still hold an edit sent from a window
    // that has since closed, and approving must never run that instead of these fields
    // (ai@6 history input unchanged → signature valid). Only the editable fields are sent.
    await postApprovalEdit(toolCallId, {
      to: curTo,
      cc: curCc,
      bcc: curBcc,
      subject,
      body_markdown: body
    })
    await respondToApproval({ approved: true })
  }
  const onReject = (reason?: string): Promise<void> =>
    respondToApproval({ approved: false, reason })

  // 「以后这类……」入口：收件人用实际发出的（做完后取结果回显，其余取卡上编辑后的）；
  // 会话编号取对话面提供的那个，预览凭它给出事项范围。
  const sessionId = useChatComposerControls()?.sessionId
  const ruleEntry = (
    <RuleFromCardSheet
      toolName="email_prepare_send"
      toolCallId={toolCallId}
      decision={ruleDecisionOf(phase, props.approval)}
      recipients={
        phase === 'done'
          ? mergeRecipients(data.to, data.cc, data.bcc)
          : mergeRecipients(curTo, curCc, curBcc)
      }
      sessionId={sessionId}
    />
  )

  const releasedBy = releasedByOf(result)
  const grantLine = (
    <TaskGrantLine grant={taskGrantOf(result)} intentRejected={intentRejected} />
  )

  if (phase === 'done' && data.scheduleId) {
    return (
      <QueuedSendStatus
        data={data}
        scheduleId={data.scheduleId}
        ruleEntry={ruleEntry}
        releasedBy={releasedBy}
        grantLine={grantLine}
      />
    )
  }

  return (
    <CardFrame
      icon={<Send size={13} strokeWidth={2} />}
      title={t('chat.sendApprovalCard.title')}
      phase={phase}
    >
      {phase === 'pending' ? (
        <div className="space-y-2">
          <SendField
            label={t('chat.sendApprovalCard.to')}
            value={toText}
            onChange={editing(setToText)}
            placeholder={t('chat.sendApprovalCard.toPlaceholder')}
          />
          <SendField
            label={t('chat.sendApprovalCard.cc')}
            value={ccText}
            onChange={editing(setCcText)}
            placeholder={t('chat.sendApprovalCard.optionalPlaceholder')}
          />
          <SendField
            label={t('chat.sendApprovalCard.bcc')}
            value={bccText}
            onChange={editing(setBccText)}
            placeholder={t('chat.sendApprovalCard.optionalPlaceholder')}
          />
          <SendField
            label={t('chat.sendApprovalCard.subject')}
            value={subject}
            onChange={editing(setSubject)}
          />
          <div>
            <FieldLabel>{t('chat.sendApprovalCard.body')}</FieldLabel>
            <textarea
              value={body}
              onChange={(e) => {
                setEdited(true)
                setBody(e.target.value)
              }}
              rows={6}
              className="scrollbar-thin w-full resize-y rounded-lg border border-ink-border-soft bg-ink-2 px-2.5 py-2 text-aux leading-relaxed text-ink-fg outline-none focus:border-coral/50"
              aria-label={t('chat.sendApprovalCard.bodyAria')}
            />
          </div>

          <SendWarnings externals={externals} sensitive={sensitive} />

          {grantable && (
            <label className="flex cursor-pointer items-start gap-1.5 text-aux text-ink-fg-2">
              <input
                type="checkbox"
                checked={grantChecked}
                onChange={(e) => setGrantChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>{t('chat.standingRules.taskGrant.checkbox')}</span>
            </label>
          )}
          {intentRejected && !grantChecked && (
            <p className="text-aux text-ink-fg-2">
              {t('chat.standingRules.taskGrant.intentRejected')}
            </p>
          )}

          <div className="flex items-center justify-between pt-0.5">
            <CountdownPill remainingMs={remainingMs} expired={expired} />
            {noRecipients && (
              <span className="text-meta text-fail">{t('chat.sendApprovalCard.noRecipients')}</span>
            )}
          </div>

          <ApprovalActions
            onApprove={onApprove}
            onReject={onReject}
            approveLabel={t('chat.sendApprovalCard.approve')}
            disabled={expired || noRecipients}
            rejectReason
          />
        </div>
      ) : phase === 'done' ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-aux text-ink-fg">
            <Send size={13} strokeWidth={2} className="shrink-0 text-ok" />
            <span>
              {data.archivedToSent
                ? t('chat.sendApprovalCard.sentArchived')
                : t('chat.sendApprovalCard.sent')}
            </span>
          </div>
          <div className="text-meta text-ink-fg-2">
            {t('chat.sendApprovalCard.sentTo', { to: data.to.join('，') || '—' })}
          </div>
          {grantLine}
        </div>
      ) : phase === 'error' ? (
        <ToolRunFailure
          title={t('chat.sendApprovalCard.error')}
          action={t('chat.sendApprovalCard.title')}
          result={result}
        />
      ) : (
        <>
          <div className="text-aux text-ink-fg">
            {t('chat.sendApprovalCard.summary', {
              to: data.to.join('，') || '—',
              subject: data.subject || t('chat.sendApprovalCard.noSubject')
            })}
          </div>
          <TerminalBanner phase={phase} />
        </>
      )}
      {ruleEntry}
    </CardFrame>
  )
}

/** 已排队的结果不再变化后就不用再查了；后台一直没处理（例如没在运行）时也只查一阵。 */
const QUEUE_POLL_MS = 2_000
const QUEUE_POLL_GRACE_MS = 2 * 60 * 1000

function QueuedSendStatus({
  data,
  scheduleId,
  ruleEntry,
  releasedBy,
  grantLine
}: {
  data: SendApprovalCardProps
  scheduleId: string
  ruleEntry: React.ReactNode
  releasedBy: ReleasedBy | null
  grantLine: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const ctx = useComposeContext()
  const dueAt = data.sendAt ? Date.parse(data.sendAt) : Number.NaN
  const [now, setNow] = useState(Date.now)
  // 撤回已经发出、结果要等下一次查询才知道：这期间不再给「撤销」，免得第二下说「来不及」。
  const [undoRequested, setUndoRequested] = useState(false)

  // 只在撤销窗口里接手：历史对话重新打开时，这封早就有结果了。
  useEffect(() => {
    if (!(dueAt > Date.now())) return
    const { to, cc, bcc } = data
    trackScheduledSend(
      {
        schedule_id: scheduleId,
        internal_id: -1,
        status: 'pending',
        send_at: data.sendAt ?? '',
        error_code: null,
        error_message: null
      },
      {
        place: { mode: 'new', internalId: -1 },
        snapshot: {
          kind: 'compose',
          mode: 'new',
          to,
          cc,
          bcc,
          subject: data.subject,
          importance: 'normal',
          ccVisible: cc.length > 0,
          bccVisible: bcc.length > 0,
          bodyHtml: plaintextToHtml(data.bodyMarkdown),
          lineHeightChoice: '',
          attachments: [],
          fwdHydrated: true,
          dirty: true
        },
        payload: {
          internalId: -1,
          mode: 'new',
          to: [...to],
          cc: [...cc],
          bcc: [...bcc],
          subject: data.subject,
          bodyText: data.bodyMarkdown
        },
        draftRowId: null,
        ctx
      },
      // 被放行的信等的是放行窗口，待发提示跟着这封实际到点的时刻走。
      releasedBy === null ? undefined : dueAt
    )
    // 同一封只接手一次，内容以排队那一刻为准。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleId])

  const counting = dueAt > now
  useEffect(() => {
    if (!counting) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [counting])

  const { data: row, isError, isPending, refetch } = useQuery({
    queryKey: ['email', 'scheduled-send', scheduleId],
    queryFn: () => ctx.api.email.getScheduledSend(scheduleId),
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      if (
        query.state.error ||
        (status !== undefined && status !== 'pending' && status !== 'sending')
      ) {
        return false
      }
      return Date.now() < dueAt + QUEUE_POLL_GRACE_MS ? QUEUE_POLL_MS : false
    }
  })

  const status = row?.status
  const cancelReason = systemCancelReasonOf(row)
  const to = t('chat.sendApprovalCard.sentTo', { to: data.to.join('，') || '—' })
  let line: string
  if (status === 'sent') line = t('chat.sendApprovalCard.sent')
  else if (status === 'cancelled') {
    line =
      cancelReason === null
        ? t('chat.sendApprovalCard.undone')
        : t('chat.standingRules.cancelled', {
            reason: t(`chat.standingRules.cancelReason.${cancelReason}`)
          })
  }
  else if (status === 'failed') {
    line =
      row?.error_code === 'E_SEND_RESULT_UNKNOWN'
        ? t('chat.sendApprovalCard.resultUnknown')
        : t('chat.sendApprovalCard.notSent')
  } else if (counting && status !== 'sending') {
    line = t('chat.sendApprovalCard.queued', { n: Math.ceil((dueAt - now) / 1000) })
  } else if (isError || isPending) {
    // 还没读到排队状态、或读失败：只能确定已经交出去了。
    line = t('chat.sendApprovalCard.submitted')
  }
  else line = t('chat.sendApprovalCard.sending')
  const undoable = !undoRequested && counting && (status === undefined || status === 'pending')

  return (
    <CardFrame
      icon={<Send size={13} strokeWidth={2} />}
      title={t('chat.sendApprovalCard.title')}
      phase="done"
      pill={queuedSendPill(row, isError, counting)}
    >
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-aux text-ink-fg">
          <Send
            size={13}
            strokeWidth={2}
            className={cn(
              'shrink-0',
              status === 'sent'
                ? 'text-ok'
                : status === 'failed'
                  ? row?.error_code === 'E_SEND_RESULT_UNKNOWN'
                    ? 'text-warn'
                    : 'text-fail'
                  : 'text-ink-fg-3'
            )}
          />
          <span aria-live={counting ? 'off' : 'polite'}>{line}</span>
          {releasedBy !== null && (
            <span className="shrink-0 rounded-md bg-ink-3 px-1.5 py-0.5 text-aux text-ink-fg-2">
              {t(`chat.standingRules.releasedBy.${releasedBy}`)}
            </span>
          )}
          {undoable && (
            <button
              type="button"
              onClick={() => {
                if (undoScheduledSend(scheduleId)) setUndoRequested(true)
                else if (releasedBy !== null) {
                  // 本窗口的待发提示里没有这封（例如它已经有了结果）：直接向后台撤回。
                  void ctx.api.email.cancelScheduledSend(scheduleId).then(
                    () => {
                      setUndoRequested(true)
                      void refetch()
                    },
                    () => toastInfo(t('chat.sendApprovalCard.undoGone'))
                  )
                } else toastInfo(t('chat.sendApprovalCard.undoGone'))
              }}
              className="ml-auto rounded-md px-1.5 py-0.5 text-aux font-medium text-coral hover:bg-coral/10"
            >
              {t('common.undo')}
            </button>
          )}
        </div>
        <div className="text-meta text-ink-fg-2">{to}</div>
        {grantLine}
      </div>
      {ruleEntry}
    </CardFrame>
  )
}

function FieldLabel({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="mb-0.5 text-meta font-medium text-ink-fg-2">{children}</div>
}

function SendField({
  label,
  value,
  onChange,
  placeholder
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
}): React.JSX.Element {
  return (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-ink-border-soft bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg outline-none placeholder:text-ink-fg-3 focus:border-coral/50"
        aria-label={label}
      />
    </div>
  )
}

/** External-recipient + sensitive-term warnings — the high-risk send safety surface. */
function SendWarnings({
  externals,
  sensitive
}: {
  externals: string[]
  sensitive: string[]
}): React.JSX.Element | null {
  const { t } = useTranslation()
  if (externals.length === 0 && sensitive.length === 0) return null
  return (
    <div className="space-y-1 rounded-lg border border-warn/30 bg-warn/10 px-2.5 py-1.5">
      {externals.length > 0 && (
        <div className="flex items-start gap-1.5 text-meta text-warn">
          <ShieldAlert size={12} strokeWidth={2} className="mt-0.5 shrink-0" />
          <span>
            {t('chat.sendApprovalCard.externalWarn', { recipients: externals.join('，') })}
          </span>
        </div>
      )}
      {sensitive.length > 0 && (
        <div className="flex items-start gap-1.5 text-meta text-warn">
          <ShieldAlert size={12} strokeWidth={2} className="mt-0.5 shrink-0" />
          <span>{t('chat.sendApprovalCard.sensitiveWarn', { terms: sensitive.join('、') })}</span>
        </div>
      )}
    </div>
  )
}

function CountdownPill({
  remainingMs,
  expired
}: {
  remainingMs: number
  expired: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  if (expired)
    return <span className="text-meta text-fail">{t('chat.sendApprovalCard.expired')}</span>
  const total = Math.ceil(remainingMs / 1000)
  const mm = Math.floor(total / 60)
  const ss = String(total % 60).padStart(2, '0')
  return (
    <span className="text-meta text-ink-fg-3">
      {t('chat.sendApprovalCard.countdown', { time: `${mm}:${ss}` })}
    </span>
  )
}
