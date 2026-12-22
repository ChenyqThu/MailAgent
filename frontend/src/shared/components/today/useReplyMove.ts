import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { imapNameOf } from '@shared/hooks/useArchiveEmail'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo, setDeferredHidden } from '@shared/lib/deferredCommit'
import { isInboxMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { TODAY_REPLY_HIDE_SCOPE } from './replyHide'
import type { TodaySectionItem } from './todaySections'
import { replyThreadIds } from './useReplyDismiss'

/** 移到哪个文件夹；null = 归档。 */
export type MoveTarget = { imapName: string; label: string } | null

/**
 * 侧边里的归档和「移到…」。和邮件页一样：整条线程在收件箱里的都移走，立即生效，能撤销。
 * 邮件页的那套会换掉它选中的邮件，今日页不能动那边，所以单独一份。
 */
export function useReplyMove(): (
  item: TodaySectionItem,
  internalId: number,
  target: MoveTarget
) => Promise<void> {
  const { t } = useTranslation()
  const api = useMailApi()
  const client = useQueryClient()

  return useCallback(
    async (item, internalId, target) => {
      // 移回收件箱不算处理完：只移这一封，待回复里不动。
      const done = target?.imapName !== 'INBOX'
      const known = done ? [...new Set([internalId, ...replyThreadIds(item)])] : []
      setDeferredHidden(TODAY_REPLY_HIDE_SCOPE, known, true)
      const refresh = async (): Promise<void> => {
        await Promise.allSettled([
          client.invalidateQueries({ queryKey: qk.today.all() }),
          client.invalidateQueries({ queryKey: qk.emails.all() })
        ])
      }
      const threadId = item.reply?.threadId ?? null
      const members =
        threadId === null || !done ? [] : await api.email.listByThread(threadId).catch(() => [])
      const ids = [
        ...new Set([
          internalId,
          ...known,
          ...members.filter((mail) => isInboxMailbox(mail.mailbox)).map((mail) => mail.internal_id)
        ])
      ]
      const results = await Promise.allSettled(
        ids.map(async (id) => {
          const result = (await (target === null
            ? api.email.archive(id)
            : api.email.move(id, target.imapName))) as { from_mailbox?: string } | null
          return { id, from: result?.from_mailbox }
        })
      )
      const moved = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      const failures = results.flatMap((r) =>
        r.status === 'rejected' ? [r.reason as unknown] : []
      )
      for (const { id } of moved) {
        void client.invalidateQueries({ queryKey: qk.email.detail(id) })
      }
      // 重拉到的列表里已经没有它们了，再取消隐藏，免得闪回来一下。
      if (moved.length > 0) await refresh()
      setDeferredHidden(TODAY_REPLY_HIDE_SCOPE, known, false)
      if (failures.length > 0) {
        toastFailure({
          title:
            moved.length > 0
              ? t('toolbarToast.movePartial', { n: failures.length })
              : t(target === null ? 'toolbarToast.archiveFail' : 'toolbarToast.moveFail'),
          error: failures[0],
          t
        })
      }
      if (moved.length === 0) return

      const title =
        target !== null
          ? t('toolbarToast.movedTo', { n: moved.length, folder: target.label })
          : moved.length === 1
            ? t('toolbarToast.archiveOk')
            : t('batchToast.ok', { op: t('batchbar.archive'), n: moved.length })
      const origins = await Promise.all(
        moved.map(async ({ id, from }) => ({ id, to: await imapNameOf(from, client, api) }))
      )
      if (origins.some(({ to }) => to === null)) {
        toastSuccess(title)
        return
      }
      offerUndo({
        title,
        undo: () => Promise.all(origins.map(({ id, to }) => api.email.move(id, to!))),
        onUndone: () => void refresh()
      })
    },
    [api, client, t]
  )
}
