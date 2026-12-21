// 对搜索结果里的邮件做批量操作：标为已读、重新分析。

import { useCallback, useMemo } from 'react'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { EmailMeta } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'

/** 批量重新分析同时在跑的封数上限。 */
const RERUN_CONCURRENCY = 4

/** 已加载的邮件列表里，这些邮件中确定还没读的。没加载过的不知道原来的状态，不算在内。 */
function knownUnreadIds(client: QueryClient, ids: readonly number[]): number[] {
  const wanted = new Set(ids)
  const unread = new Set<number>()
  for (const [, rows] of client.getQueriesData<unknown>({ queryKey: qk.emails.all() })) {
    if (!Array.isArray(rows)) continue
    for (const row of rows as EmailMeta[]) {
      if (row.is_read === false && wanted.has(row.internal_id)) unread.add(row.internal_id)
    }
  }
  return [...unread]
}

export interface SearchBatchActions {
  markAllRead(ids: number[]): void
  reRunAi(ids: number[]): void
}

export function useSearchBatchActions(): SearchBatchActions {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()

  const markAllRead = useOptimisticMutation({
    mutationFn: async ({ ids }: { ids: number[]; unreadIds: number[] }) =>
      (await mailApi.email.flag(null, { ids, isRead: true, allowConcurrent: true })) as
        | { not_found?: number[] }
        | undefined,
    optimistic: ({ ids }) => {
      const marked = new Set(ids)
      return [
        // 这个前缀下还有计数之类的缓存，只改写邮件行的数组。
        patchCache<unknown>(qk.emails.all(), (rows) =>
          Array.isArray(rows)
            ? (rows as EmailMeta[]).map((row) =>
                marked.has(row.internal_id) ? { ...row, is_read: true } : row
              )
            : rows
        ),
        // 这个前缀下还有 AI 字段等缓存，只改写带已读状态的详情。
        ...ids.map((id) =>
          patchCache<unknown>(qk.email.detail(id), (detail) =>
            typeof detail === 'object' && detail !== null && 'is_read' in detail
              ? { ...detail, is_read: true }
              : detail
          )
        )
      ]
    },
    errorTitle: t('palette.actions.errToast'),
    onSuccess: (result, { ids, unreadIds }, { undo }) => {
      // 搜索索引里可能还有已经删掉的邮件，后端把它们列在 not_found 里，整批仍算成功。
      const failedCount = result?.not_found?.length ?? 0
      const failedTitle = t('palette.actions.partialFail', { failed: failedCount })
      if (failedCount === ids.length) {
        toastError(failedTitle)
        return
      }
      const title = t('palette.actions.markedReadToast', { n: ids.length - failedCount })
      const detail = failedCount > 0 ? failedTitle : undefined
      if (unreadIds.length === 0) {
        toastSuccess(title, detail)
        return
      }
      offerUndo({
        title,
        detail,
        undo: () =>
          undo(() =>
            mailApi.email.flag(null, { ids: unreadIds, isRead: false, allowConcurrent: true })
          )
      })
    }
  })
  const { mutate: mutateMarkAllRead } = markAllRead

  const reRunAi = useCallback(
    async (ids: readonly number[]): Promise<void> => {
      const run = async (batch: readonly number[]): Promise<void> => {
        const toasts = useToastStore.getState()
        let stopped = false
        let settledCount = 0
        const progressId = toasts.push({
          variant: 'info',
          title: t('palette.actions.reRunProgress', { n: batch.length }),
          progress: 0,
          // 只停还没发出的；已经在跑的照常跑完。
          action: { label: t('palette.actions.reRunStop'), onClick: () => (stopped = true) }
        })
        const failedIds: number[] = []
        const errors: unknown[] = []
        let next = 0
        // 一次全发会打满模型服务的额度，限并发。
        const worker = async (): Promise<void> => {
          while (!stopped && next < batch.length) {
            const id = batch[next++]
            try {
              await mailApi.llm.run(id, { force: true })
            } catch (err) {
              failedIds.push(id)
              errors.push(err)
            }
            settledCount += 1
            useToastStore.getState().setProgress(progressId, settledCount / batch.length)
          }
        }
        await Promise.all(Array.from({ length: Math.min(RERUN_CONCURRENCY, batch.length) }, worker))
        useToastStore.getState().dismiss(progressId)
        const notStarted = batch.length - settledCount
        const done = settledCount - failedIds.length
        if (failedIds.length > 0) {
          console.error('[search] re-run AI failed', errors)
          const retryIds = [...failedIds]
          toastFailure({
            title: t('palette.actions.partialFail', { failed: retryIds.length }),
            error: errors[0],
            t,
            detail:
              notStarted > 0 ? t('palette.actions.reRunNotStarted', { n: notStarted }) : undefined,
            action: {
              label: t('palette.actions.reRunRetryFailed', { n: retryIds.length }),
              onClick: () => void run(retryIds)
            }
          })
        } else if (notStarted > 0) {
          toastSuccess(t('palette.actions.reRunStoppedToast', { n: done, rest: notStarted }))
        } else {
          toastSuccess(t('palette.actions.reRunDoneToast', { n: done }))
        }
        await queryClient.invalidateQueries({ queryKey: qk.emails.all() })
      }
      await run(ids)
    },
    [mailApi, queryClient, t]
  )

  return useMemo(
    () => ({
      markAllRead: (ids) => mutateMarkAllRead({ ids, unreadIds: knownUnreadIds(queryClient, ids) }),
      reRunAi: (ids) => void reRunAi(ids)
    }),
    [mutateMarkAllRead, queryClient, reRunAi]
  )
}
