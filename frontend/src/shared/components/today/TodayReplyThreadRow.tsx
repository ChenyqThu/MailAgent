import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, MoreHorizontal } from 'lucide-react'

import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { TodaySectionRow } from './TodaySectionRow'
import type { TodaySectionItem } from './todaySections'
import { replyThreadIds, useReplyDismiss } from './useReplyDismiss'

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
  const menuRef = useRef<HTMLButtonElement>(null)
  const messages = item.reply?.messages ?? []
  const ids = replyThreadIds(item)
  const dismiss = useReplyDismiss()
  return (
    <div data-testid="today-reply-thread" className="mb-2">
      <TodaySectionRow item={item} onOpen={onOpen} onAction={onReply} />
      <div className="relative -mt-1 flex items-center gap-2 px-3 pb-1 text-micro text-ink-fg-3">
        {messages.length > 1 && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1 rounded px-1 py-1 hover:bg-ink-3"
          >
            <ChevronRight size={12} className={expanded ? 'rotate-90' : ''} />
            {t('today.replyMessageCount', { count: messages.length })}
          </button>
        )}
        <HoverTip asChild text={t('today.replyActions')}>
          <button
            ref={menuRef}
            type="button"
            aria-label={t('today.replyActions')}
            onClick={() => setMenuOpen(!menuOpen)}
            className="ml-auto rounded px-1 py-1 hover:bg-ink-3"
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
              onSelect: () => (onDismissThread ? onDismissThread(item) : dismiss.mutate([...ids]))
            }
          ]}
        />
      </div>
      {expanded &&
        messages.map((message) => (
          <div
            key={message.id}
            className="ml-6 flex items-center gap-2 border-l border-ink-border px-3 py-1.5 text-meta"
          >
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left text-ink-fg-2"
              onClick={() =>
                onOpen({ ...item, id: message.id, title: message.title, link: message.link })
              }
            >
              {message.meta} · {message.title}
            </button>
            <button
              type="button"
              className="shrink-0 text-micro text-ink-fg-3 hover:text-ink-fg"
              onClick={() => dismiss.mutate([message.link.internalId])}
            >
              {t('today.replyDismissOne')}
            </button>
          </div>
        ))}
    </div>
  )
}
