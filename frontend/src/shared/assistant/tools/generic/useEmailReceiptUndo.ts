// 邮件写操作回执上的「撤销」：标记、置顶、归档执行完之后写回原来的状态。不影响要不要先批准。
//
// 回执会随对话一直留着，所以点下去时先重新读一次邮件：这次写入之后又被改过的，就保持现状。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { EmailFlagOpts, MailApi } from '@shared/api/types'
import { imapNameOf } from '@shared/hooks/useArchiveEmail'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { usePinned } from '@shared/state/pinned'
import { toastError } from '@shared/state/toast'

const STATUS_SYNCED = '已同步'

interface FlagValues {
  is_read?: boolean
  is_flagged?: boolean
  processing_status?: string | null
}

interface ReceiptUndo {
  /** 归档要先对上原来的文件夹；其余动作为 undefined。 */
  fromMailbox?: string
  /** 邮件现在是不是还停在这次写入之后的样子。 */
  stillApplied: (api: MailApi, id: number) => Promise<boolean>
  restore: (api: MailApi, id: number, originFolder: string | null) => Promise<unknown>
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

/** 从执行结果里得出怎么撤销。这次没有改变任何东西、或结果里缺少原值时返回 null。 */
export function receiptUndoOf(toolName: string, result: unknown): ReceiptUndo | null {
  const data = asObject(result)
  if (data === null) return null

  if (toolName === 'email_pin') {
    const pinned = data.is_pinned
    if (data.changed !== true || typeof pinned !== 'boolean') return null
    return {
      stillApplied: async (api, id) => (await api.email.listPinnedIds()).includes(id) === pinned,
      restore: async (api, id) => {
        await api.email.pin(id, !pinned)
        usePinned.getState().setPinnedOptimistic([id], !pinned)
      }
    }
  }

  if (toolName === 'email_archive') {
    const { from_mailbox: from, to_mailbox: to } = data
    if (typeof from !== 'string' || from === '' || from === to) return null
    return {
      fromMailbox: from,
      stillApplied: async (api, id) => (await api.email.aiFields(id))?.mailbox === to,
      restore: async (api, id, originFolder) => {
        if (originFolder === null) throw new Error('original folder is not synced')
        await api.email.move(id, originFolder)
      }
    }
  }

  if (toolName !== 'email_flag') return null
  const previous = asObject(data.previous) as FlagValues | null
  const applied = (asObject(data.applied) ?? {}) as FlagValues
  if (previous === null) return null
  const { is_read: wasRead, is_flagged: wasFlagged, processing_status: oldStatus } = previous
  const opts: EmailFlagOpts = {
    ...(typeof wasRead === 'boolean' && { isRead: wasRead }),
    ...(typeof wasFlagged === 'boolean' && { isFlagged: wasFlagged }),
    // 接口不接受空的处理状态，没有记录过的写回「已同步」。
    ...(oldStatus !== undefined && { processingStatus: oldStatus || STATUS_SYNCED })
  }
  if (Object.keys(opts).length === 0) return null
  return {
    stillApplied: async (api, id) => {
      const now = await api.email.aiFields(id)
      if (now === null) return false
      return (
        (typeof wasRead !== 'boolean' || now.is_read === !wasRead) &&
        (typeof wasFlagged !== 'boolean' || now.is_flagged === !wasFlagged) &&
        // 没有指定处理状态却变了，是给已完成的邮件加旗标时后端改回的「已同步」。
        (oldStatus === undefined ||
          now.processing_status === (applied.processing_status || STATUS_SYNCED))
      )
    },
    restore: async (api, id) => {
      const outcome = asObject(await api.email.flag(id, opts))
      // 邮件已经不在时接口仍然返回成功。
      if (Array.isArray(outcome?.not_found) && outcome.not_found.length > 0) {
        throw Object.assign(new Error('email not found'), { code: 'E_NOT_FOUND' })
      }
    }
  }
}

export type ReceiptUndoState = 'idle' | 'busy' | 'done'

/** `undo` 为 null 时不显示撤销按钮。 */
export function useEmailReceiptUndo(
  toolName: string,
  internalId: number | null,
  result: unknown
): { undo: (() => void) | null; state: ReceiptUndoState } {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const [state, setState] = useState<ReceiptUndoState>('idle')
  // setState 下一次渲染才生效，挡不住同一帧里的第二次点击。
  const running = useRef(false)

  const plan = internalId === null ? null : receiptUndoOf(toolName, result)
  const fromMailbox = plan?.fromMailbox
  const { data: originFolder = null } = useQuery({
    queryKey: [...qk.folder.whitelist(), 'origin', fromMailbox],
    queryFn: () => imapNameOf(fromMailbox, queryClient, mailApi),
    enabled: fromMailbox !== undefined
  })

  if (plan === null || internalId === null) return { undo: null, state }
  if (fromMailbox !== undefined && originFolder === null && state !== 'done') {
    return { undo: null, state }
  }

  const run = async (): Promise<void> => {
    if (running.current) return
    running.current = true
    setState('busy')
    try {
      if (!(await plan.stillApplied(mailApi, internalId))) {
        toastError(t('undo.failed'), t('chat.approvalActionCard.undoStale'))
        setState('idle')
        return
      }
      await plan.restore(mailApi, internalId, originFolder)
      setState('done')
      for (const queryKey of [
        qk.emails.all(),
        qk.email.detail(internalId),
        qk.email.ai(internalId),
        qk.pinnedIds()
      ]) {
        void queryClient.invalidateQueries({ queryKey })
      }
    } catch (error) {
      toastFailure({ title: t('undo.failed'), error, t })
      setState('idle')
    } finally {
      running.current = false
    }
  }
  return { undo: () => void run(), state }
}
