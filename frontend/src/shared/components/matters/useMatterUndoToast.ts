/**
 * G-33 —— UI 直接操作的「结果 toast + 撤销」。
 *
 * 设计 §2.23 那张表把归档 / 移到回收站 / 取消关联 / 关联资料都写成「toast 带撤销」。此前撤销
 * 只活在 chat 写工具的回执卡上（`useMatterUndoRunner`），用户在界面上点的那些一律没有。
 *
 * 🔴 **只接真正可逆的操作**。判据不是"看起来能反过来"，而是两道硬闸叠在一起：
 *   ① 服务端这次写入返回了 `undo` descriptor（`service.py::_undo_descriptor`）；
 *   ② 本客户端的 tool→REST 表认得它（`resolveMatterUndoRequest`）。
 * 两道都在 `readMatterUndoDescriptor` 里，任一不成立就**不渲染撤销按钮** —— 界面上不出现
 * 「点了才知道做不到」的按钮，比补一个假撤销诚实。接受提案、删除标签这类后端没有反向语义
 * 的操作因此天然拿不到按钮，toast 只报结果。
 *
 * 与 `useMatterUndoRunner`（chat 回执卡）的关系：**共用同一条执行通道**（renderer 直发 REST、
 * 不过模型、带 expected_version + reverses_event_id），只是承载 UI 不同 —— 那边是卡片上的常驻
 * 按钮 + 三态，这边是 toast 上的一次性按钮。不共用一个 hook 的原因是状态机不同：toast 点完
 * 就消失，没有 busy/done 可展示，也就不需要那套跨会话竞态腰带。
 *
 * 提示本身走全应用统一的可逆写回（`offerUndo`）：8 秒窗口、悬停暂停、⌘Z 撤销最新一条。
 */

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { readMatterUndoDescriptor } from '@shared/api/matters'
import { offerUndo } from '@shared/lib/deferredCommit'
import { toastError, useToastStore } from '@shared/state/toast'

import { useMatterChatApi } from './hooks'
import { refreshMatter } from './matterMutation'
import { toastMatterFailure } from './matterWriteErrorText'
import { MATTER_UNDO_REASON } from './useMatterUndoRunner'

export interface MatterUndoToastPusher {
  /**
   * 推一条写操作结果 toast；`result` 里带得出可执行的 undo descriptor 时才附「撤销」。
   *
   * @param title    已翻译好的结果文案（设计 §2.23 的那一句）
   * @param result   写操作的返回（`MatterMutationResult`，服务端恒带 `undo` 键）。一个动作写了
   *                 几次时，按写入顺序传数组：撤销从最后一次往回做；有一次不可逆就不给按钮。
   * @param matterId 撤销成功后要失效的事项（撤销落在服务端，缓存必须跟着走）
   * @param onUndone 撤销成功后的额外善后（恢复选中、把行放回原位等）
   * @param extra    `detail` 是提示的第二行；`afterUndo` 是反向写入之后还要做的一步，它失败也算
   *                 没撤销成。
   */
  (
    title: string,
    result: unknown,
    matterId: string | null,
    onUndone?: () => void,
    extra?: { detail?: string; afterUndo?(): Promise<unknown> }
  ): void
}

export function useMatterUndoToast(): MatterUndoToastPusher {
  const { t } = useTranslation()
  const chatApi = useMatterChatApi()
  const queryClient = useQueryClient()

  return useCallback(
    (title, result, matterId, onUndone, extra) => {
      const descriptors = (Array.isArray(result) ? result : [result]).map(readMatterUndoDescriptor)
      const undoable = descriptors.filter((descriptor) => descriptor !== null)
      if (undoable.length === 0 || undoable.length < descriptors.length) {
        useToastStore.getState().push({ variant: 'success', title, detail: extra?.detail })
        return
      }
      offerUndo({
        title,
        detail: extra?.detail,
        undo: async () => {
          for (const descriptor of [...undoable].reverse()) {
            await chatApi.applyUndo(descriptor, { reason: MATTER_UNDO_REASON })
          }
          await extra?.afterUndo?.()
        },
        onUndone: () => {
          void refreshMatter(queryClient, matterId)
          onUndone?.()
        },
        onUndoError: (error) => {
          // 几次写入可能只撤销了一部分，界面要换成真实状态。
          if (undoable.length > 1 || extra?.afterUndo) void refreshMatter(queryClient, matterId)
          // 版本冲突 = 撤销之后事项又被改过 —— 这恰恰是"盲目回滚"最不该发生的时刻，
          // 如实说，不重试（同 useMatterUndoRunner 的处置）。
          if ((error as { code?: string } | null)?.code === 'E_VERSION_CONFLICT') {
            toastError(t('matters.chat.undo.conflict'))
            return
          }
          toastMatterFailure(t('matters.chat.undo.failed'), error, t)
        }
      })
    },
    [chatApi, queryClient, t]
  )
}
