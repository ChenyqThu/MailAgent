import type { UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { TodayData, TodayReplyItem } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import {
  patchCache,
  useOptimisticMutation,
  type OptimisticContext
} from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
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
        action: oldest.action,
        why: oldest.why,
        pendingCount: left.length,
        internalIds: left.map((message) => message.link.internalId).reverse(),
        messages: left
      }
    ]
  })
}

/** 这一行（整条线程）还待回的邮件。 */
export function replyThreadIds(item: TodaySectionItem): number[] {
  return item.reply?.internalIds ?? (item.link.kind === 'mail' ? [item.link.internalId] : [])
}

/** 「无需回复」：乐观移除，成功后可撤销。行菜单和今日页的 E 键共用。 */
export function useReplyDismiss(): UseMutationResult<
  { operationId: string },
  Error,
  number[],
  OptimisticContext
> {
  const { t } = useTranslation()
  const api = useMailApi()
  return useOptimisticMutation({
    mutationFn: (dismissed: number[]) => api.today.dismiss(dismissed),
    // 今日数据按时区和日界分开缓存（qk.today.aggregate），所以按 ['today'] 前缀改写。
    optimistic: (dismissed) => [
      patchCache<TodayData>(qk.today.all(), (data) => ({
        ...data,
        reply: withoutDismissed(data.reply, dismissed)
      }))
    ],
    errorTitle: t('today.replyActionFailed'),
    retryable: true,
    onSuccess: ({ operationId }, _dismissed, { undo }) => {
      offerUndo({
        title: t('today.replyDismissed'),
        undo: () => undo(() => api.today.undo(operationId))
      })
    }
  })
}
