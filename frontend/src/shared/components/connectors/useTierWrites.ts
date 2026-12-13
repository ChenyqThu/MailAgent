import { useTranslation } from 'react-i18next'
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess, type ToastAction } from '@shared/state/toast'

import { connectorErrorText } from './consoleShared'
import {
  replaceTiers,
  restoreTiers,
  writeTier,
  type TierChange,
  type TierName,
  type TierStore
} from './tierWrites'

interface SetTierInput<M extends TierName> {
  name: string
  /** 失败提示里怎么称呼这个工具；不传用 name。 */
  label?: string
  next: M | null
}

interface ReplaceInput<C> {
  /** 返回服务端报的数量。 */
  run: () => Promise<number>
  /** 先改界面。改完的有效档要由服务端折算时不传，等它返回。 */
  preview?: (cache: C) => C
  doneTitle: (count: number) => string
  errorTitle: string
}

interface UndoContext {
  qc: QueryClient
  queryKey: QueryKey
  t: TFunction
}

async function undoReplace<M extends TierName>(
  store: TierStore<M>,
  changes: readonly TierChange<M>[],
  { qc, queryKey, t }: UndoContext
): Promise<void> {
  const retry = (remaining: readonly TierChange<M>[]): ToastAction => ({
    label: t('common.retry'),
    onClick: () => void undoReplace(store, remaining, { qc, queryKey, t })
  })
  try {
    const { restored, failed, error } = await restoreTiers(store, changes)
    if (failed.length > 0) {
      toastFailure({
        title: t('settings.toolTiers.restorePartial', {
          count: failed.length,
          names: failed.map((change) => change.name).join(', ')
        }),
        error,
        t,
        detail: connectorErrorText(error, t),
        action: retry(failed)
      })
      return
    }
    const skipped = changes.length - restored
    toastSuccess(
      restored === 0
        ? t('settings.toolTiers.restoreSkippedAll')
        : t('settings.ai.toolPrefs.restored', { count: restored }),
      restored > 0 && skipped > 0
        ? t('settings.toolTiers.restoreSkipped', { count: skipped })
        : undefined
    )
  } catch (err) {
    toastFailure({
      title: t('settings.toolTiers.restoreFailed'),
      error: err,
      t,
      detail: connectorErrorText(err, t),
      action: retry(changes)
    })
  } finally {
    void qc.invalidateQueries({ queryKey, exact: true })
  }
}

/**
 * 档位控件共用的写入：点下去界面先变，失败退回原来的档；批量操作成功后提供撤销。
 * `patch` 把一个工具的档位改写进 `queryKey` 这一条缓存。
 */
export function useTierWrites<M extends TierName, C>({
  store,
  queryKey,
  patch
}: {
  store: TierStore<M>
  queryKey: QueryKey
  patch: (cache: C, name: string, next: M | null) => C
}): {
  setTier(input: SetTierInput<M>): void
  replaceAll(input: ReplaceInput<C>): void
  /** 批量操作进行中。 */
  replacing: boolean
} {
  const { t } = useTranslation()
  const qc = useQueryClient()

  const single = useOptimisticMutation({
    mutationFn: ({ name, next }: SetTierInput<M>) => writeTier(store, name, next),
    optimistic: ({ name, next }) => [
      patchCache<C>(queryKey, (cache) => patch(cache, name, next), { exact: true })
    ],
    errorTitle: ({ name, label }) => t('settings.toolTiers.setFailed', { name: label ?? name }),
    errorDetail: (err) => connectorErrorText(err, t)
  })

  const bulk = useOptimisticMutation({
    mutationFn: ({ run }: ReplaceInput<C>) => replaceTiers(store, run),
    optimistic: ({ preview }) => [
      patchCache<C>(queryKey, (cache) => preview?.(cache) ?? cache, { exact: true })
    ],
    errorTitle: ({ errorTitle }) => errorTitle,
    errorDetail: (err) => connectorErrorText(err, t),
    onSuccess: ({ result, changes }, { doneTitle }) => {
      if (changes.length === 0) {
        toastSuccess(doneTitle(result))
        return
      }
      offerUndo({
        title: doneTitle(result),
        undo: () => undoReplace(store, changes, { qc, queryKey, t }),
        undoneTitle: false
      })
    }
  })

  return { setTier: single.mutate, replaceAll: bulk.mutate, replacing: bulk.isPending }
}
