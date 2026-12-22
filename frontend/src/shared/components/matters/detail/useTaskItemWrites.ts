// 任务的写入：勾选、改标题和说明、改执行档、删除。事项页和任务页共用，所以每次都带上是哪件事项。

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { MatterTaskList } from '@shared/api/matters'
import type {
  MatterDetailResponse,
  MatterItem,
  MatterItemExecProfile,
  MatterItemPatchInput,
  MatterMutationResult
} from '@shared/api/types/matter'
import {
  patchCache,
  useOptimisticMutation,
  type CachePatch
} from '@shared/hooks/useOptimisticMutation'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from '../hooks'
import { refreshMatter, useMatterMutation } from '../matterMutation'
import { toastMatterFailure, matterWriteErrorText } from '../matterWriteErrorText'
import { queueTaskWrite } from '../queueTaskWrite'
import { useMatterUndoToast } from '../useMatterUndoToast'

export type TaskTextChange = Pick<MatterItemPatchInput, 'title' | 'description'>

interface ItemWrite<T> {
  matterId: string
  item: MatterItem
  change: T
}

export interface TaskItemWrites {
  /** 勾选或取消勾选。界面立即变，失败回滚；勾完成后给撤销。 */
  toggle(matterId: string, item: MatterItem): void
  setProfile(matterId: string, item: MatterItem, profile: MatterItemExecProfile): void
  /** 改标题或说明。失败时 reject，提示已经弹过。 */
  edit(matterId: string, item: MatterItem, change: TaskTextChange): Promise<unknown>
  /** 删掉，给撤销。 */
  remove(matterId: string, item: MatterItem): void
  /** 正在写入的条目，只锁这几行。 */
  busyItemIds: ReadonlySet<number>
}

/** 同一条任务在事项详情和任务列表里各有一份，一起改。 */
function patchItem(matterId: string, itemId: number, change: Partial<MatterItem>): CachePatch[] {
  const apply = <T extends MatterItem>(item: T): T =>
    item.id === itemId ? { ...item, ...change } : item
  return [
    patchCache<MatterDetailResponse>(
      qk.matters.detail(matterId),
      (current) => ({ ...current, items: current.items?.map(apply) }),
      { exact: true }
    ),
    patchCache<MatterTaskList>(
      qk.matters.tasks(),
      (current) => ({ ...current, items: current.items.map(apply) }),
      { exact: true }
    )
  ]
}

export function useTaskItemWrites(): TaskItemWrites {
  const { t } = useTranslation()
  const api = useMattersApi()
  const client = useQueryClient()
  const pushUndoToast = useMatterUndoToast()

  const patch = (
    { matterId, item }: Pick<ItemWrite<unknown>, 'matterId' | 'item'>,
    change: MatterItemPatchInput
  ): Promise<MatterMutationResult> =>
    queueTaskWrite(client, api, matterId, (expectedVersion) =>
      api.patchItem(matterId, item.id, change, { expectedVersion })
    )
  const refresh = (_: unknown, { matterId }: { matterId: string }): void =>
    void refreshMatter(client, matterId)
  const feedback = {
    errorTitle: t('matters.toast.saveFailed'),
    errorDetail: (error: Error) => matterWriteErrorText(error, t)
  }

  const status = useOptimisticMutation({
    ...feedback,
    mutationFn: (write: ItemWrite<{ status: 'done' | 'open'; completed_at: number | null }>) =>
      patch(write, write.change),
    optimistic: ({ matterId, item, change }) => patchItem(matterId, item.id, change),
    onSuccess: (result, { matterId, item, change }) => {
      void refreshMatter(client, matterId)
      if (change.status === 'done') {
        pushUndoToast(t('matters.tasks.completed', { title: item.title }), result, matterId)
      }
    },
    onError: refresh
  })

  // 执行档只影响以后派出去的那几轮：派发时服务端从任务上冻结它。
  const profile = useOptimisticMutation({
    ...feedback,
    mutationFn: (write: ItemWrite<{ exec_profile: MatterItemExecProfile }>) =>
      patch(write, write.change),
    optimistic: ({ matterId, item, change }) => patchItem(matterId, item.id, change),
    onSuccess: refresh,
    onError: refresh
  })

  const text = useMatterMutation({
    matterId: ({ matterId }: ItemWrite<TaskTextChange>) => matterId,
    mutationFn: (write: ItemWrite<TaskTextChange>) => patch(write, write.change),
    onSuccess: (_, { matterId, item, change }) => {
      // 编辑框这时就收起了，等重拉的话会先闪回旧标题。
      for (const { queryKey, update } of patchItem(matterId, item.id, change)) {
        client.setQueryData(queryKey, (current: unknown) => current && update(current))
      }
      void refreshMatter(client, matterId)
    },
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  // 删除是软删，服务端留着恢复的通道，所以不弹确认。
  const removal = useMatterMutation({
    matterId: ({ matterId }: { matterId: string; item: MatterItem }) => matterId,
    mutationFn: ({ matterId, item }: { matterId: string; item: MatterItem }) =>
      queueTaskWrite(client, api, matterId, (expectedVersion) =>
        api.deleteItem(matterId, item.id, { expectedVersion })
      ),
    onSuccess: (result, { matterId, item }) => {
      void refreshMatter(client, matterId)
      pushUndoToast(
        t('matters.item.deleted', { title: item.title }),
        result,
        result.matter?.public_id ?? matterId
      )
    },
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  const busyItemIds = new Set<number>()
  for (const { isPending, variables } of [status, text, removal]) {
    if (isPending && variables) busyItemIds.add(variables.item.id)
  }

  return {
    toggle: (matterId, item) => {
      const done = item.status !== 'done'
      status.mutate({
        matterId,
        item,
        change: { status: done ? 'done' : 'open', completed_at: done ? Date.now() : null }
      })
    },
    setProfile: (matterId, item, exec_profile) =>
      profile.mutate({ matterId, item, change: { exec_profile } }),
    edit: (matterId, item, change) => text.mutateAsync({ matterId, item, change }),
    remove: (matterId, item) => removal.mutate({ matterId, item }),
    busyItemIds
  }
}
