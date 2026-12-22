import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal } from 'lucide-react'

import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'

import { TodaySectionRow } from './TodaySectionRow'
import type { TodaySectionItem } from './todaySections'
import { replyThreadIds, useReplyDismiss } from './useReplyDismiss'

const SMALL_BUTTON =
  'rounded-[var(--r-ctl)] text-ink-fg-3 transition-colors duration-fast hover:bg-ink-fg/[0.04] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'

export function TodayReplyThreadRow({
  item,
  onOpen,
  onReply,
  onDismissThread
}: {
  item: TodaySectionItem
  onOpen(item: TodaySectionItem): void
  onReply?(item: TodaySectionItem): void
  /** 整条线程「无需回复」。不传时在行内直接提交；今日页传入，以便处理后把焦点交给相邻行。 */
  onDismissThread?(item: TodaySectionItem): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const messagesId = useId()
  const menuRef = useRef<HTMLButtonElement>(null)
  const messages = item.reply?.messages ?? []
  const ids = replyThreadIds(item)
  const dismiss = useReplyDismiss()
  return (
    <div data-testid="today-reply-thread">
      <TodaySectionRow
        item={item}
        onOpen={onOpen}
        onAction={onReply}
        trailing={
          <>
            <HoverTip asChild text={t('today.replyActions')}>
              <button
                ref={menuRef}
                type="button"
                aria-label={t('today.replyActions')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(!menuOpen)}
                className={cn(SMALL_BUTTON, 'grid size-6 shrink-0 place-items-center')}
              >
                <MoreHorizontal size={14} />
              </button>
            </HoverTip>
            <Popmenu
              open={menuOpen}
              onClose={() => setMenuOpen(false)}
              ariaLabel={t('today.replyActions')}
              triggerRef={menuRef}
              portal
              align="end"
              items={[
                {
                  kind: 'action',
                  id: 'dismiss',
                  label: t('today.replyDismiss', { count: ids.length }),
                  shortcut: shortcutDisplay('todayResolve'),
                  onSelect: () =>
                    onDismissThread ? onDismissThread(item) : dismiss.mutate([...ids])
                }
              ]}
            />
          </>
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
                  onClick={() =>
                    onOpen({ ...item, id: message.id, title: message.title, link: message.link })
                  }
                >
                  {message.meta} · {message.title}
                </button>
                <button
                  type="button"
                  className={cn(SMALL_BUTTON, 'shrink-0 px-1 py-0.5')}
                  onClick={() => dismiss.mutate([message.link.internalId])}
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
