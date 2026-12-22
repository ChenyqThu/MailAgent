import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'

import { TodayReplyActions } from './TodayReplyActions'
import { TodaySectionRow } from './TodaySectionRow'
import type { TodaySectionItem } from './todaySections'
import { useReplyDismiss } from './useReplyDismiss'

const SMALL_BUTTON =
  'rounded-[var(--r-ctl)] text-ink-fg-3 transition-colors duration-fast hover:bg-ink-fg/[0.04] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'

export function TodayReplyThreadRow({
  item,
  compact = false,
  selected = false,
  onOpen,
  onReply,
  onDone,
  onDismiss
}: {
  item: TodaySectionItem
  compact?: boolean
  selected?: boolean
  onOpen(item: TodaySectionItem): void
  onReply(item: TodaySectionItem): void
  /** 整条线程标记完成。 */
  onDone(item: TodaySectionItem): void
  /** 整条线程无需回复。 */
  onDismiss(item: TodaySectionItem): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const messagesId = useId()
  const messages = item.reply?.messages ?? []
  const dismissOne = useReplyDismiss()
  return (
    <div data-testid="today-reply-thread">
      <TodaySectionRow
        item={item}
        compact={compact}
        selected={selected}
        onOpen={onOpen}
        actions={
          item.actionable && (
            <TodayReplyActions
              compact={compact}
              onReply={() => onReply(item)}
              onDone={() => onDone(item)}
              onDismiss={() => onDismiss(item)}
            />
          )
        }
      />
      {messages.length > 1 && (
        <>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={messagesId}
            onClick={() => setExpanded(!expanded)}
            className={cn(SMALL_BUTTON, 'ml-7 flex items-center gap-1 px-1 py-0.5 text-aux')}
          >
            <CollapseChevron expanded={expanded} />
            {t('today.replyMessageCount', { count: messages.length })}
          </button>
          <CollapsibleRegion id={messagesId} expanded={expanded} unmountOnExit bodyClassName="pb-1">
            {messages.map((message) => (
              <div
                key={message.id}
                className="ml-8 flex min-h-[30px] items-center gap-3 border-l border-ink-border pl-3 text-aux"
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate rounded-[var(--r-ctl)] text-left text-ink-fg-2 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
                  onClick={() => onOpen({ ...item, title: message.title, link: message.link })}
                >
                  {message.meta} · {message.title}
                </button>
                <button
                  type="button"
                  className={cn(SMALL_BUTTON, 'shrink-0 px-1 py-0.5')}
                  onClick={() => dismissOne.mutate([message.link.internalId])}
                >
                  {t('today.replyDismissOne')}
                </button>
              </div>
            ))}
          </CollapsibleRegion>
        </>
      )}
    </div>
  )
}
