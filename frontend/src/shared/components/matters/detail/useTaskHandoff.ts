// 一条任务交给助手、让助手停下、收回来自己做（阶段 2 契约 5.2、阶段 3 契约 9.4）。
//
// 状态只看服务端给的派发状态，不从别的痕迹推。一条任务同时只有一轮在进行（服务端保证）：
// 有一轮在进行时不给「交给助手」，点了必然被拒。

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { setItemOwner } from '@shared/api/assistant'
import type { MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'

import { useItemDispatchAction } from '../hooks'
import { isLiveDispatchState } from '../matterDispatchVocab'
import { refreshMatter } from '../matterMutation'
import { toastMatterFailure } from '../matterWriteErrorText'
import { DISPATCH_CANCEL_SCOPE, useCancelDispatch } from '../useCancelDispatch'
import { BUILTIN_EXECUTOR } from './executors'
import { isTaskEnded } from './matterTasks'

export interface TaskHandoff {
  pending: boolean
  /** 有一轮在进行（含停在等我） */
  live: boolean
  canHandOff: boolean
  /** 交给过助手，再交一次 */
  again: boolean
  /** 成功后 resolve 为 true。失败时已经弹过提示。 */
  handOff(executorId: string): Promise<boolean>
  /** 不能做时为 null */
  takeBack: (() => void) | null
  stop: (() => void) | null
}

export function useTaskHandoff(
  matterId: string,
  item: MatterItem,
  latest: MatterItemDispatch | undefined
): TaskHandoff {
  const { t } = useTranslation()
  const client = useQueryClient()
  const dispatch = useItemDispatchAction()
  const cancelDispatch = useCancelDispatch()
  const cancelingIds = useDeferredHidden(DISPATCH_CANCEL_SCOPE)
  const owner = useMutation({
    mutationFn: (to: 'agent' | 'me') => setItemOwner(matterId, item.id, to),
    onSuccess: (data) => {
      void refreshMatter(client, matterId)
      // 归属已经改了、但没能开始：单独说一声，否则这一行看起来像一切顺利
      if (data.dispatch_error_code) {
        toastFailure({
          title: t('matters.assistant.owner.dispatchFailed'),
          error: null,
          t,
          detail: null
        })
      }
    },
    onError: (error) => toastMatterFailure(t('matters.assistant.owner.failed'), error, t)
  })

  const live = latest !== undefined && isLiveDispatchState(latest.state) ? latest : null
  const working = live?.state === 'queued' || live?.state === 'running'
  const canceling = live !== null && cancelingIds.has(String(live.id))
  const ended = isTaskEnded(item)
  const mine = item.owner_kind !== 'agent'

  const handOff = async (executorId: string): Promise<boolean> => {
    // 改归属时服务端只会派给内置助手。选了别的先派出去，再改归属：已经有一轮在进行时它不会再派。
    if (executorId !== BUILTIN_EXECUTOR) {
      try {
        // 不传做法：服务端按这条任务自己的设置定，传一份等于把同一个值写两遍
        await dispatch.mutateAsync({ matterId, itemId: item.id, action: 'dispatch', executorId })
      } catch (error) {
        toastMatterFailure(t('matters.dispatch.actionFailed'), error, t)
        return false
      }
    }
    return owner.mutateAsync('agent').then(
      () => true,
      () => false
    )
  }
  const takeBack = (): void => {
    // 停在等我的那一轮一起结束，过了撤销时间才真正收回
    if (live) {
      cancelDispatch(matterId, live.id, item.title, () => owner.mutateAsync('me'))
    } else owner.mutate('me')
  }

  return {
    pending: dispatch.isPending || owner.isPending,
    live: live !== null,
    canHandOff: !ended && live === null,
    again: !mine,
    handOff,
    takeBack: ended || canceling || working || (mine && live === null) ? null : takeBack,
    stop: live && working && !canceling ? () => cancelDispatch(matterId, live.id, item.title) : null
  }
}
