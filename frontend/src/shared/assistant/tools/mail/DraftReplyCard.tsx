// chat-panel P4 Phase 04a — DraftReplyCard (email_draft_reply, edit tier).
//
// The rich card for the reply-draft write tool. While the approval is pending it shows the
// Agent's proposed reply body in an EDITABLE textarea — plus To/CC/BCC override fields
// (empty = server-derived reply-all); the user may rewrite any of them before approving.
// On approve, the card first POSTs the fields it shows to the gateway resolve
// side-channel (postApprovalEdit) so the second streamText call executes the edited
// fields — WITHOUT changing the ai@6 history input, so the signed approval stays valid
// (architecture §13.10.2(1) "edit → re-approve"). Then it sends the native approval. Once the
// draft is created it shows the draft id + mailbox. Renders from the SHARED a2ui mapper
// (buildToolA2UIPayload) so the card and the audit payload can never diverge.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PenLine } from 'lucide-react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { formatList } from '@shared/lib/formatList'

import { buildToolA2UIPayload, type DraftReplyCardProps } from '../a2ui'
import { EmailActionTarget } from '../generic/EmailActionTarget'
import { ApprovalActions, CardFrame, TerminalBanner, ToolRunFailure } from '../_cardShell'
import { deriveCardPhase, postApprovalEdit } from '../_cardShell.lib'

function propsOf(args: unknown, result: unknown): DraftReplyCardProps {
  const payload = buildToolA2UIPayload('email_draft_reply', { args, result })
  return (payload?.props ?? {
    internalId: -1,
    bodyMarkdown: '',
    to: [],
    cc: [],
    bcc: []
  }) as unknown as DraftReplyCardProps
}

/** Parse a recipients text field (comma / semicolon / newline separated) into a clean list. */
function parseRecipients(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export function DraftReplyCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { args, result, toolCallId, respondToApproval } = props
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const phase = deriveCardPhase(props)
  const data = propsOf(args, result)
  // composer-parity dogfood-2 #3 — the proposed fields stream in (input-streaming → input-available),
  // so the card first mounts while args are still empty; a plain useState latched '' and never caught
  // up → the textarea stayed empty until execution. Track the user's own edit separately and, until
  // they type, keep the fields synced to the latest proposed values (adjust-on-prop-change, react.dev).
  // Once edited, their text wins (so approve sends what they see).
  const [body, setBody] = useState(data.bodyMarkdown)
  const [toText, setToText] = useState(data.to.join(', '))
  const [ccText, setCcText] = useState(data.cc.join(', '))
  const [bccText, setBccText] = useState(data.bcc.join(', '))
  const [edited, setEdited] = useState(false)
  const proposedKey = JSON.stringify([data.bodyMarkdown, data.to, data.cc, data.bcc])
  const [prevProposedKey, setPrevProposedKey] = useState(proposedKey)
  if (!edited && prevProposedKey !== proposedKey) {
    setPrevProposedKey(proposedKey)
    setBody(data.bodyMarkdown)
    setToText(data.to.join(', '))
    setCcText(data.cc.join(', '))
    setBccText(data.bcc.join(', '))
  }

  const curTo = parseRecipients(toText)
  const curCc = parseRecipients(ccText)
  const curBcc = parseRecipients(bccText)

  const onApprove = async (): Promise<void> => {
    // Edit-tier: always post what the card shows first, so the executed input is exactly that —
    // even when an edit sent from a window that has since closed is still held by the gateway
    // (ai@6 history input unchanged → signature stays valid).
    await postApprovalEdit(toolCallId, {
      body_markdown: body,
      to: curTo,
      cc: curCc,
      bcc: curBcc
    })
    await respondToApproval({ approved: true })
  }
  const onReject = (reason?: string): Promise<void> =>
    respondToApproval({ approved: false, reason })

  const modeLabel = t(
    data.mode === 'reply'
      ? 'mailToolCard.draftReply.modeReply'
      : 'mailToolCard.draftReply.modeReplyAll'
  )
  const title = t('mailToolCard.draftReply.title')

  return (
    <CardFrame icon={<PenLine size={13} strokeWidth={2} />} title={title} phase={phase}>
      {phase === 'pending' ? (
        <div className="space-y-2">
          <EmailActionTarget internalId={data.internalId >= 0 ? data.internalId : null} />
          <div className="text-aux text-ink-fg-2">
            {t('mailToolCard.draftReply.pendingHint', { mode: modeLabel })}
          </div>
          <RecipientField
            label={t('mailToolCard.draftReply.to')}
            value={toText}
            onChange={(v) => {
              setEdited(true)
              setToText(v)
            }}
          />
          <RecipientField
            label={t('mailToolCard.draftReply.cc')}
            value={ccText}
            onChange={(v) => {
              setEdited(true)
              setCcText(v)
            }}
          />
          {(data.bcc.length > 0 || bccText.length > 0) && (
            <RecipientField
              label={t('mailToolCard.draftReply.bcc')}
              value={bccText}
              onChange={(v) => {
                setEdited(true)
                setBccText(v)
              }}
            />
          )}
          <textarea
            value={body}
            onChange={(e) => {
              setEdited(true)
              setBody(e.target.value)
            }}
            rows={6}
            className="scrollbar-thin w-full resize-y rounded-lg border border-ink-border-soft bg-ink-2 px-2.5 py-2 text-aux leading-relaxed text-ink-fg outline-none focus:border-coral/50"
            aria-label="reply draft body"
          />
          <ApprovalActions
            onApprove={onApprove}
            onReject={onReject}
            approveLabel={t('mailToolCard.draftReply.approve')}
            rejectReason
          />
        </div>
      ) : phase === 'done' ? (
        <div className="space-y-1.5">
          <div className="text-aux text-ink-fg">
            {t(
              data.userEdited
                ? 'mailToolCard.draftReply.doneEdited'
                : 'mailToolCard.draftReply.done'
            )}
          </div>
          <RecipientSummary data={data} />
          <div className={cn(metaCls, 'text-ink-fg-2')}>
            {data.mailbox
              ? t('common.labelValue', {
                  label: t('mailToolCard.draftReply.folder'),
                  value: data.mailbox
                })
              : t('mailToolCard.draftReply.savedToDrafts')}
            {data.draftId ? ` · ${data.draftId}` : ''}
          </div>
          <DraftBodyPreview body={data.bodyMarkdown} />
        </div>
      ) : phase === 'error' ? (
        // issue #70 — 说出失败原因（原文进「复制详情」），并可让 AI 重试。
        <ToolRunFailure title={t('mailToolCard.draftReply.error')} action={title} result={result} />
      ) : (
        <>
          <RecipientSummary data={data} />
          <DraftBodyPreview body={data.bodyMarkdown} />
          <TerminalBanner phase={phase} />
        </>
      )}
    </CardFrame>
  )
}

/** One recipient text field. Empty = the server derives the list (reply-all semantics). */
function RecipientField({
  label,
  value,
  onChange
}: {
  label: string
  value: string
  onChange: (v: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div>
      <div className="mb-0.5 text-meta font-medium text-ink-fg-2">{label}</div>
      <input
        type="text"
        value={value}
        placeholder={t('mailToolCard.draftReply.derivedPlaceholder')}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-ink-border-soft bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg outline-none placeholder:text-ink-fg-3 focus:border-coral/50"
        aria-label={label}
      />
    </div>
  )
}

/** Read-only recipient-override summary (done / authorized states); hidden when derived. */
function RecipientSummary({ data }: { data: DraftReplyCardProps }): React.JSX.Element | null {
  const { t, i18n } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  if (data.to.length === 0 && data.cc.length === 0 && data.bcc.length === 0) return null
  const line = (key: 'to' | 'cc' | 'bcc', list: string[]): React.JSX.Element | null =>
    list.length > 0 ? (
      <div>
        {t('common.labelValue', {
          label: t(`mailToolCard.draftReply.${key}`),
          value: formatList(list, i18n.language, 'unit')
        })}
      </div>
    ) : null
  return (
    <div className={cn(metaCls, 'text-ink-fg-2')}>
      {line('to', data.to)}
      {line('cc', data.cc)}
      {line('bcc', data.bcc)}
    </div>
  )
}

/** Read-only body preview (done / authorized / terminal states). */
function DraftBodyPreview({ body }: { body: string }): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <pre className="scrollbar-thin mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-ink-border-soft bg-ink-2 px-2.5 py-2 text-meta leading-relaxed text-ink-fg-1">
      {body || t('mailToolCard.draftReply.emptyBody')}
    </pre>
  )
}
