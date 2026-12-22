import { useCallback } from 'react'
import { useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { EmailFlagOpts, TodayData } from '@shared/api/types'
import { MARK_DONE_OPTS } from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import {
  patchCache,
  useOptimisticMutation,
  type OptimisticContext
} from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'

import type { TodaySectionItem } from './todaySections'
import { replyThreadIds, withoutDismissed } from './useReplyDismiss'

interface FlagResponse {
  updated_ids?: number[]
  not_found?: number[]
  /** 每封只列这次真的变了的字段和原来的值。 */
  previous?: Array<{
    internal_id: number
    is_flagged?: boolean
    processing_status?: string | null
  }>
}

interface DoneResult {
  operationId: string
  mailIds: number[]
  /** 撤销时逐条写回的旗标和处理状态。 */
  restore: Array<{ id: number; opts: EmailFlagOpts }>
}

/**
 * 待回邮件行的「已完成」：和邮件页的「标记完成」同一条写入（整条线程），同时从待回复里去掉。
 * 待回复只看有没有回过、有没有标过无需回复，不看处理状态，所以两样都要写。一条提示，撤销时
 * 两样都还原。
 */
export function useReplyDone(): UseMutationResult<
  DoneResult,
  Error,
  TodaySectionItem,
  OptimisticContext
> {
  const { t } = useTranslation()
  const api = useMailApi()
  const client = useQueryClient()

  const refreshMail = useCallback(
    (ids: readonly number[]): void => {
      void client.invalidateQueries({ queryKey: qk.emails.all() })
      for (const id of ids) {
        void client.invalidateQueries({ queryKey: qk.email.detail(id), exact: true })
        void client.invalidateQueries({ queryKey: qk.email.ai(id) })
      }
    },
    [client]
  )

  return useOptimisticMutation<DoneResult, TodaySectionItem>({
    mutationFn: async (item) => {
      const ids = replyThreadIds(item)
      const latest = item.reply?.link.internalId ?? ids[ids.length - 1]
      const threadId = item.reply?.threadId ?? null
      // 其余成员的旗会被一并摘掉，接口不返回是哪几封，撤销要用，所以先读。
      const flagged = (threadId === null ? [] : await api.email.listByThread(threadId))
        .filter((mail) => mail.is_flagged && mail.internal_id !== latest)
        .map((mail) => mail.internal_id)
      const { operationId } = await api.today.dismiss(ids)
      try {
        const result = ((await api.email.flag(latest, {
          ...MARK_DONE_OPTS,
          cascadeThread: true
        })) ?? {}) as FlagResponse
        if (result.not_found?.length && !result.updated_ids?.length) {
          throw Object.assign(new Error('email not found'), { code: 'E_NOT_FOUND' })
        }
        const before = result.previous?.find((row) => row.internal_id === latest)
        const own: EmailFlagOpts = {
          ...(before?.is_flagged !== undefined && { isFlagged: before.is_flagged }),
          // 接口不接受空的处理状态，没有记录过的写回「已同步」。
          ...(before?.processing_status !== undefined && {
            processingStatus: before.processing_status || '已同步'
          })
        }
        return {
          operationId,
          mailIds: [latest, ...flagged],
          restore: [
            ...(Object.keys(own).length > 0 ? [{ id: latest, opts: own }] : []),
            ...flagged.map((id) => ({ id, opts: { isFlagged: true } }))
          ]
        }
      } catch (error) {
        await api.today.undo(operationId).catch(() => {})
        throw error
      }
    },
    optimistic: (item) => [
      patchCache<TodayData>(qk.today.all(), (data) => ({
        ...data,
        reply: withoutDismissed(data.reply, replyThreadIds(item))
      }))
    ],
    errorTitle: t('today.replyDoneFailed'),
    retryable: true,
    onSuccess: ({ operationId, mailIds, restore }, _item, { undo }) => {
      refreshMail(mailIds)
      offerUndo({
        title: t('toolbarToast.markDoneOk'),
        undo: async () => {
          await undo(() =>
            Promise.all([
              api.today.undo(operationId),
              ...restore.map(({ id, opts }) => api.email.flag(id, opts))
            ])
          )
          refreshMail(mailIds)
        }
      })
    }
  })
}
