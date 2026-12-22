// 「需要留意」里的「忽略」：从列表里拿掉一条没做成的运行或派发，成功后可撤销。再跑一次又没做成
// 时会重新出现。

import type { UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { AgentRunListItem, ReportPagedResult } from '@shared/api/types'
import type { MatterItemDispatchListResponse } from '@shared/api/types/matter'
import { liveItemDispatchesKey } from '@shared/components/matters/hooks'
import { useMailApi } from '@shared/hooks/useMailApi'
import {
  patchCache,
  useOptimisticMutation,
  type OptimisticContext
} from '@shared/hooks/useOptimisticMutation'
import { isJobRunItem } from '@shared/lib/agentRunItems'
import { offerUndo } from '@shared/lib/deferredCommit'

import type { TodayItem } from './todayGroups'
import { todayRunsKey } from './useTodayData'

function rowId(item: TodayItem): number {
  return item.source === 'run' ? item.link.jobId : item.link.dispatchId
}

export function useFailureDismiss(): UseMutationResult<
  { dismissed: boolean },
  Error,
  TodayItem,
  OptimisticContext
> {
  const { t } = useTranslation()
  const api = useMailApi()
  return useOptimisticMutation({
    mutationFn: (item: TodayItem) => api.today.dismissFailure(item.source, rowId(item), true),
    optimistic: (item) => {
      const id = rowId(item)
      const now = Date.now()
      return [
        item.source === 'run'
          ? patchCache<ReportPagedResult<AgentRunListItem>>(todayRunsKey(), (data) => ({
              ...data,
              items: data.items.map((run) =>
                isJobRunItem(run) && run.jobId === id ? { ...run, dismissedAt: now / 1000 } : run
              )
            }))
          : patchCache<MatterItemDispatchListResponse>(liveItemDispatchesKey(), (data) => ({
              ...data,
              items: data.items.map((row) =>
                row.id === id ? { ...row, error: { ...row.error, dismissed_at: now } } : row
              )
            }))
      ]
    },
    errorTitle: t('today.attention.dismissFailed'),
    retryable: true,
    onSuccess: (_data, item, { undo }) => {
      offerUndo({
        title: t('today.attention.dismissed', { title: item.title }),
        undo: () => undo(() => api.today.dismissFailure(item.source, rowId(item), false))
      })
    }
  })
}
