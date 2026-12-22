// 取消派发。后端没有「恢复派发」，所以走延迟提交：点了先显示「正在取消」，撤销窗口结束才真正
// 让 Agent 停下。事项详情和今日页共用这一份。

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { deferCommit } from '@shared/lib/deferredCommit'
import { asWriteError } from '@shared/lib/ipcErrors'
import { toastInfo } from '@shared/state/toast'

import { useMattersApi } from './hooks'
import { refreshMatter } from './matterMutation'
import { toastMatterFailure } from './matterWriteErrorText'

/** 还在撤销窗口里的取消，id = 派发 id。显示这次派发的地方据此画「正在取消」。 */
export const DISPATCH_CANCEL_SCOPE = 'matter-dispatch-cancel'

export function useCancelDispatch(): (
  matterId: string,
  dispatchId: number,
  title: string,
  /** 真的停下之后接着做的事；失败时由它自己提示 */
  onCanceled?: () => Promise<unknown>
) => void {
  const { t } = useTranslation()
  const api = useMattersApi()
  const client = useQueryClient()
  return useCallback(
    (matterId, dispatchId, title, onCanceled) => {
      deferCommit({
        title: t('matters.dispatch.canceled', { title }),
        detail: t('matters.dispatch.canceledDetail'),
        hide: { scope: DISPATCH_CANCEL_SCOPE, ids: [dispatchId] },
        commit: async () => {
          try {
            await api.cancelItemDispatch(matterId, dispatchId)
            await onCanceled?.().catch(() => undefined)
          } catch (error) {
            // 窗口里派发已经自己结束（做完、失败或交了提案），服务端按状态拒绝：这次取消作罢。
            if (asWriteError(error).code !== 'E_INVALID_STATE') throw error
            toastInfo(t('matters.dispatch.cancelSkipped'))
          }
          await refreshMatter(client, matterId)
        },
        onError: (error) => toastMatterFailure(t('matters.dispatch.cancelFailed'), error, t)
      })
    },
    [api, client, t]
  )
}
