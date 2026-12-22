// 任务里写好的回信：发给谁、主题、附件、全文，都要在按「发送」之前看得到。收件人和正文来自原消息和模型，
// 只按纯文本显示。改过的正文存在牌堆的状态机里，收起这一行再展开还在。

import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { MailIcon, MessageSquareIcon, Paperclip } from '@shared/components/icons'
import { attachmentLine, draftTarget, namesOf, useTextCtx } from '@shared/decisions/deckText'
import type { DecisionDraft } from '@shared/decisions/types'

export function MatterReplyDraft({
  draft,
  edited,
  editing,
  onChange,
  onDone
}: {
  /** 含改过的正文 */
  draft: DecisionDraft
  edited: boolean
  editing: boolean
  onChange(body: string): void
  /** Esc：退出编辑，改动留着 */
  onDone(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (editing) inputRef.current?.focus({ preventScroll: true })
  }, [editing])
  const Icon = draft.channel === 'teams' ? MessageSquareIcon : MailIcon
  const attachments = attachmentLine(ctx, draft)

  return (
    <div className="rounded-[var(--r-ctl)] bg-ink-1 px-3 py-2.5">
      <p className="flex items-start gap-1.5 text-aux text-ink-fg-2">
        <Icon size={13} className="mt-[3px] shrink-0" />
        <span className="min-w-0 flex-1 break-words">{draftTarget(ctx, draft)}</span>
        {edited ? <span className="shrink-0">{t('decisions.deck.card.edited')}</span> : null}
      </p>
      {draft.subject ? (
        <p className="mt-1 break-words text-body font-medium text-ink-fg">{draft.subject}</p>
      ) : null}
      {attachments ? (
        <p className="mt-1 flex items-start gap-1.5 text-aux text-ink-fg-2">
          <Paperclip size={13} className="mt-[3px] shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{attachments}</span>
        </p>
      ) : null}
      {editing ? (
        <textarea
          ref={inputRef}
          rows={6}
          defaultValue={draft.body}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            onDone()
          }}
          aria-label={t('decisions.deck.card.draftEditLabel', { to: namesOf(ctx, draft.to) })}
          className="mt-1.5 block w-full resize-none rounded-[var(--r-ctl)] bg-ink-2 px-2.5 py-1.5 text-body text-ink-fg outline-none [field-sizing:content] focus-visible:ring-2 focus-visible:ring-coral/70"
        />
      ) : (
        <p className="mt-1 whitespace-pre-line break-words text-body text-ink-fg-1">{draft.body}</p>
      )}
    </div>
  )
}
