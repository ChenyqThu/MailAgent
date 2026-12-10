import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, MoreHorizontal } from 'lucide-react'

import type { TodayData, TodayReplyItem } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { TodaySectionRow } from './TodaySectionRow'
import type { TodaySectionItem } from './todaySections'

/** 从待回列表里去掉刚标成「无需回复」的邮件。线程里还有剩下的邮件时按服务端的聚合口径
 *  重算这一行（`src/today/aggregate.py`：行取最新一封，等龄和理由取最早一封）；一封不剩
 *  就去掉整行。 */
function withoutDismissed(
  reply: readonly TodayReplyItem[],
  dismissed: readonly number[]
): TodayReplyItem[] {
  const gone = new Set(dismissed)
  return reply.flatMap((row) => {
    // messages 新的在前。
    const messages = row.messages ?? [row]
    const left = messages.filter((message) => !gone.has(message.link.internalId))
    if (left.length === messages.length) return [row]
    if (left.length === 0) return []
    const latest = left[0]
    const oldest = left[left.length - 1]
    return [
      {
        ...latest,
        id: row.id,
        threadId: row.threadId,
        waitedMs: oldest.waitedMs,
        oldestAtIso: oldest.atIso,
        why: oldest.why,
        pendingCount: left.length,
        internalIds: left.map((message) => message.link.internalId).reverse(),
        messages: left
      }
    ]
  })
}

export function TodayReplyThreadRow({
  item,
  onOpen,
  onReply
}: {
  item: TodaySectionItem
  onOpen(item: TodaySectionItem): void
  onReply?(item: TodaySectionItem): void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const [expanded, setExpanded] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLButtonElement>(null)
  const messages = item.reply?.messages ?? []
  const ids = item.reply?.internalIds ?? (item.link.kind === 'mail' ? [item.link.internalId] : [])
  const dismiss = useOptimisticMutation({
    mutationFn: (dismissed: number[]) => api.today.dismiss(dismissed),
    // 今日数据按时区和日界分开缓存（qk.today.aggregate），所以按 ['today'] 前缀改写。
    optimistic: (dismissed) => [
      patchCache<TodayData>(qk.today.all(), (data) => ({
        ...data,
        reply: withoutDismissed(data.reply, dismissed)
      }))
    ],
    errorTitle: t('today.replyActionFailed'),
    onSuccess: ({ operationId }, _dismissed, { undo }) => {
      offerUndo({
        title: t('today.replyDismissed'),
        undo: () => undo(() => api.today.undo(operationId))
      })
    }
  })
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
        <button
          ref={menuRef}
          type="button"
          aria-label={t('today.replyActions')}
          onClick={() => setMenuOpen(!menuOpen)}
          className="ml-auto rounded px-1 py-1 hover:bg-ink-3"
        >
          <MoreHorizontal size={14} />
        </button>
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
              onSelect: () => dismiss.mutate([...ids])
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
