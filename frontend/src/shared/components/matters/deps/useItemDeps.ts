import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { addItemDep, listItemDeps, removeItemDep } from '@shared/api/matters'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'

import { queueMatterWrite, refreshMatter, useMatterMutation } from '../matterMutation'
import { toastMatterFailure } from '../matterWriteErrorText'
import { matterItemDepsKey, type ItemDep } from './itemDepsModel'

const STALE_MS = 15_000
const ok = (): boolean => true
const fail = (): boolean => false

/** 本事项里活着的全部前置依赖。后端不可用时按「没有依赖」读，写操作由服务端兜底。 */
export function useItemDeps(matterId: string): UseQueryResult<ItemDep[]> {
  return useQuery({
    queryKey: matterItemDepsKey(matterId),
    queryFn: () => listItemDeps(resolveApiBaseUrl(), matterId),
    staleTime: STALE_MS
  })
}

/**
 * 加、删依赖。一次只发一个写入（`isPending` 期间调用方不给点），成功后刷新依赖和事项，
 * 失败后也刷新一次让界面回到服务端的样子，并给本地化的说明。
 *
 * `version` 是用户操作时看到的事项版本，同一事项的写入按 `queueMatterWrite` 排队。
 */
export function useItemDepWrites(
  matterId: string,
  version: number | null
): {
  /** 失败时已经弹过提示，这里只告诉调用方成没成 */
  add: (input: { itemId: number; dependsOnItemId: number }) => Promise<boolean>
  remove: (depId: number) => Promise<boolean>
  isPending: boolean
} {
  const { t } = useTranslation()
  const client = useQueryClient()
  const seen = (): number => {
    if (version === null) throw new Error('Matter is not loaded')
    return version
  }

  const addMutation = useMatterMutation({
    matterId,
    mutationFn: (input: { itemId: number; dependsOnItemId: number }) =>
      queueMatterWrite(client, matterId, seen(), (expectedVersion) =>
        addItemDep(resolveApiBaseUrl(), matterId, input, {
          expectedVersion,
          reason: 'user_added_item_dep'
        })
      ),
    onSuccess: () => refreshMatter(client, matterId),
    onError: (error) => {
      void refreshMatter(client, matterId)
      toastMatterFailure(t('assistant.task.deps.addFailed'), error, t)
    }
  })

  const removeMutation = useMatterMutation({
    matterId,
    mutationFn: (depId: number) =>
      queueMatterWrite(client, matterId, seen(), (expectedVersion) =>
        removeItemDep(resolveApiBaseUrl(), matterId, depId, {
          expectedVersion,
          reason: 'user_removed_item_dep'
        })
      ),
    onSuccess: () => refreshMatter(client, matterId),
    onError: (error) => {
      void refreshMatter(client, matterId)
      toastMatterFailure(t('assistant.task.deps.removeFailed'), error, t)
    }
  })

  return {
    add: (input) => addMutation.mutateAsync(input).then(ok, fail),
    remove: (depId) => removeMutation.mutateAsync(depId).then(ok, fail),
    isPending: addMutation.isPending || removeMutation.isPending
  }
}
