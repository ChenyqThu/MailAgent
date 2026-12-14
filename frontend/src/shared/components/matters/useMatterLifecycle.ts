import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  Matter,
  MatterDetailResponse,
  MatterListResponse,
  MatterStatus
} from '@shared/api/types/matter'
import {
  patchCache,
  useOptimisticMutation,
  type CachePatch
} from '@shared/hooks/useOptimisticMutation'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from './hooks'
import { queueMatterWrite, refreshMatter } from './matterMutation'
import { matterWriteErrorText } from './matterWriteErrorText'
import { useMatterUndoToast, type MatterUndoToastPusher } from './useMatterUndoToast'

export type MatterLifecycleOperation = 'archive' | 'reopen' | 'trash' | 'restore'

interface LifecycleWrite {
  matter: Pick<Matter, 'public_id' | 'version' | 'title'>
  operation: MatterLifecycleOperation
  /** 离开时把选中从它身上移开了，失败或撤销时要换回来。 */
  moved: boolean
}

interface UseMatterLifecycleArgs {
  /** 归档或移入废纸篓：写入发出之前调用，这时清单里还有这一行，找得到相邻的一条。返回
   *  false 表示选中没动（它不是正在看的那条），之后不用换回。 */
  onLeave?(matterId: string): boolean | void
  /** 上面两个动作失败回滚或被撤销之后调用，把选中换回它。 */
  onReturn?(matterId: string, cause: MatterLifecycleReturnCause): void
  pushUndoToast: MatterUndoToastPusher
}

/** 失败回滚时人可能已经点到别的事项，那时不该把选中拉回来；撤销是他自己点的，照常换回。 */
export type MatterLifecycleReturnCause = 'failed' | 'undone'

export interface MatterLifecycle {
  run(
    matter: Pick<Matter, 'public_id' | 'version' | 'title'>,
    operation: MatterLifecycleOperation
  ): void
  isPending: boolean
}

const leaves = (operation: MatterLifecycleOperation): boolean =>
  operation === 'archive' || operation === 'trash'

type MatterListCache = MatterListResponse | { pages: MatterListResponse[]; pageParams: unknown[] }

// 清单是分页缓存，搜索结果是单页。
function mapListItems(data: MatterListCache, map: (items: Matter[]) => Matter[]): MatterListCache {
  const apply = (page: MatterListResponse): MatterListResponse => ({
    ...page,
    items: map(page.items)
  })
  return 'pages' in data ? { ...data, pages: data.pages.map(apply) } : apply(data)
}

function patchDetail(publicId: string, change: Partial<Matter>): CachePatch {
  return patchCache<MatterDetailResponse>(
    qk.matters.detail(publicId),
    (current) => ({ ...current, matter: { ...current.matter, ...change } }),
    { exact: true }
  )
}

function lifecycleFields(
  operation: MatterLifecycleOperation,
  now: number
): Partial<Pick<Matter, 'archived_at' | 'deleted_at'>> {
  if (operation === 'archive') return { archived_at: now }
  if (operation === 'reopen') return { archived_at: null }
  if (operation === 'trash') return { deleted_at: now }
  return { deleted_at: null }
}

/** 归档、取消归档、移入废纸篓、恢复。详情和清单行共用：界面先变，失败换回并说明，成功带撤销。 */
export function useMatterLifecycle({
  onLeave,
  onReturn,
  pushUndoToast
}: UseMatterLifecycleArgs): MatterLifecycle {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()

  const mutation = useOptimisticMutation({
    mutationFn: ({ matter, operation }: LifecycleWrite) =>
      queueMatterWrite(queryClient, matter.public_id, matter.version, (expectedVersion) =>
        api[operation](matter.public_id, { expectedVersion })
      ),
    // 四个动作都会让事项离开它现在所在的那份清单（活跃、已归档、废纸篓三者互斥），去向
    // 那份等刷新补上。
    optimistic: ({ matter, operation }) => [
      patchCache<MatterListCache>(qk.matters.list(), (current) =>
        mapListItems(current, (items) =>
          items.filter((item) => item.public_id !== matter.public_id)
        )
      ),
      patchDetail(matter.public_id, lifecycleFields(operation, Date.now()))
    ],
    errorTitle: ({ matter, operation }) =>
      t(`matters.toast.transitionFailed.${operation}`, { title: matter.title }),
    errorDetail: (error) => matterWriteErrorText(error, t),
    onError: (_error, { matter, moved }) => {
      // 版本冲突时手里的版本号已经过期，重新拉一次下一次才写得进去。
      void refreshMatter(queryClient, matter.public_id)
      if (moved) onReturn?.(matter.public_id, 'failed')
    },
    // G-33 —— 四个动作各自报自己的后果（设计 §2.23）；服务端都有反向操作，都带撤销。
    onSuccess: (result, { matter, operation, moved }) => {
      // 写入途中可能已经切到别的事项，目标以返回值为准。
      const target = result.matter?.public_id ?? matter.public_id
      // 先给撤销，再重拉：清单逐页重取可能要好几秒，那段时间 ⌘Z 会撤到上一条操作。
      pushUndoToast(
        t(`matters.toast.transition.${operation}`, { title: result.matter?.title ?? matter.title }),
        result,
        target,
        moved ? () => onReturn?.(target, 'undone') : undefined
      )
      void refreshMatter(queryClient, target)
    }
  })

  return {
    run: (matter, operation) => {
      const moved = leaves(operation) && onLeave?.(matter.public_id) !== false
      mutation.mutate({ matter, operation, moved })
    },
    isPending: mutation.isPending
  }
}

/** 清单行菜单里改状态：清单和详情立刻变，失败换回并说明，成功带撤销。 */
export function useMatterStatusWrite(): (matter: Matter, status: MatterStatus) => void {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const pushUndoToast = useMatterUndoToast()
  const mutation = useOptimisticMutation({
    mutationFn: ({ matter, status }: { matter: Matter; status: MatterStatus }) =>
      queueMatterWrite(queryClient, matter.public_id, matter.version, (expectedVersion) =>
        api.patch(matter.public_id, { status }, { expectedVersion })
      ),
    optimistic: ({ matter, status }) => [
      patchCache<MatterListCache>(qk.matters.list(), (current) =>
        mapListItems(current, (items) =>
          items.map((item) => (item.public_id === matter.public_id ? { ...item, status } : item))
        )
      ),
      patchDetail(matter.public_id, { status })
    ],
    errorTitle: ({ matter, status }) =>
      t('matters.toast.statusChangeFailed', {
        title: matter.title,
        status: t(`matters.status.${status}`)
      }),
    errorDetail: (error) => matterWriteErrorText(error, t),
    onSuccess: (result, { matter, status }) => {
      void refreshMatter(queryClient, matter.public_id)
      pushUndoToast(
        t('matters.toast.statusChanged', {
          title: matter.title,
          status: t(`matters.status.${status}`)
        }),
        result,
        matter.public_id
      )
    },
    onError: (_error, { matter }) => void refreshMatter(queryClient, matter.public_id)
  })
  const { mutate } = mutation
  return (matter, status) => mutate({ matter, status })
}
