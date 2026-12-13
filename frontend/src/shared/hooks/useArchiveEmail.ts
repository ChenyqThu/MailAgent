// 归档邮件：详情工具栏、⇧E、⌘K、行右键菜单和批量栏共用。点下就生效：正在看的这封先换到相邻
// 的一封，归档的邮件先从列表里拿掉，后台再移到存档文件夹；失败时放回原位并说明原因。能对上原
// 文件夹时提示带「撤销」（移回去）。只有支持移动邮件的邮件源能用，见 useMailBackendKind。

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import type { MailApi } from '@shared/api/types'
import { selectNeighbor } from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo, setDeferredHidden } from '@shared/lib/deferredCommit'
import { decodeImapUtf7 } from '@shared/lib/imapUtf7'
import { isInboxMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useActiveEmail } from '@shared/state/active-email'
import { toastSuccess } from '@shared/state/toast'

/** 正在移走、列表上先不显示的邮件。 */
export const EMAIL_MOVE_HIDE_SCOPE = 'email-moving'

/** 邮箱名对应的 IMAP 文件夹名。只认得收件箱和同步列表里的自定义文件夹，其余返回 null。 */
export async function imapNameOf(
  mailbox: string | undefined,
  queryClient: QueryClient,
  mailApi: MailApi
): Promise<string | null> {
  if (!mailbox) return null
  if (isInboxMailbox(mailbox)) return 'INBOX'
  try {
    const { folders } = await queryClient.fetchQuery({
      queryKey: qk.folder.whitelist(),
      queryFn: () => mailApi.folder.getWhitelist(),
      staleTime: 30_000
    })
    return folders.find((name) => decodeImapUtf7(name) === mailbox) ?? null
  } catch {
    return null
  }
}

export interface MoveEmailsOptions {
  /** 成功提示的标题，参数是移走的封数。 */
  title: (moved: number) => string
  failTitle: string
  /** 把一封移走，返回原来所在的邮箱名（撤销时移回去）；拿不到时返回 undefined。 */
  move: (internalId: number) => Promise<string | undefined>
  /** 有没移走的（已放回列表）时调用。 */
  onFailed?: (failed: number[]) => void
  /** 列表上代表这次移动的那一行（如折叠线程的母行）；正在看的是它时先换到相邻的一行。
   *  默认只移一封时就是那一封。 */
  anchor?: number
}

/**
 * 乐观地把邮件移出当前列表。只移一封、且正在看的就是它时先换到相邻的一封；批量时由列表自己
 * 补选（useListContinuity）。返回的 Promise 在服务器处理完后结束。
 */
export function useMoveEmails(): (
  internalIds: ReadonlyArray<number>,
  opts: MoveEmailsOptions
) => Promise<void> {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()

  return useCallback(
    async (internalIds, { title, failTitle, move, onFailed, anchor }): Promise<void> => {
      const ids = [...internalIds]
      if (ids.length === 0) return
      const selectFrom = anchor ?? (ids.length === 1 ? ids[0] : undefined)
      const restoreSelection = selectFrom === undefined ? () => {} : selectNeighbor(selectFrom, ids)
      setDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, ids, true)
      const refresh = (): Promise<void> =>
        queryClient.invalidateQueries({ queryKey: qk.emails.all() })

      const results = await Promise.allSettled(ids.map((id) => move(id)))
      const moved: Array<{ id: number; from: string | undefined }> = []
      const failed: number[] = []
      let error: unknown = null
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') moved.push({ id: ids[i]!, from: result.value })
        else {
          failed.push(ids[i]!)
          error ??= result.reason
        }
      })
      if (failed.length > 0) {
        setDeferredHidden(EMAIL_MOVE_HIDE_SCOPE, failed, false)
        onFailed?.(failed)
      }
      if (moved.length === 0) {
        restoreSelection()
        toastFailure({ title: failTitle, error, t })
        return
      }
      for (const { id } of moved) {
        void queryClient.invalidateQueries({ queryKey: qk.email.detail(id) })
      }
      // 重拉到的列表里已经没有它们了，再取消隐藏，免得闪回来一下。
      await refresh().catch(() => {})
      setDeferredHidden(
        EMAIL_MOVE_HIDE_SCOPE,
        moved.map((m) => m.id),
        false
      )

      const okTitle = title(moved.length)
      // 没移走的另起一条失败提示：写明原因，带「复制详情」。
      if (failed.length > 0) {
        toastFailure({ title: t('toolbarToast.movePartial', { n: failed.length }), error, t })
      }
      const origins = await Promise.all(
        moved.map(async (m) => ({ id: m.id, to: await imapNameOf(m.from, queryClient, mailApi) }))
      )
      if (origins.some((o) => o.to === null)) {
        toastSuccess(okTitle)
        return
      }
      offerUndo({
        title: okTitle,
        undo: () => Promise.all(origins.map((o) => mailApi.email.move(o.id, o.to!))),
        onUndone: () => {
          void refresh()
          restoreSelection()
        }
      })
    },
    [mailApi, queryClient, t]
  )
}

export function useArchiveEmail(): (
  internalIds: number | ReadonlyArray<number>,
  opts?: Pick<MoveEmailsOptions, 'onFailed'>
) => Promise<void> {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const moveEmails = useMoveEmails()

  return useCallback(
    (input, opts): Promise<void> => {
      const rows = typeof input === 'number' ? [input] : input
      // 折叠的线程在列表上是一行：归档这一行就是把线程在当前列表里的成员一起移走。
      const threads = useActiveEmail.getState().collapsedThreads
      const ids = [...new Set(rows.flatMap((id) => threads.get(id) ?? [id]))]
      return moveEmails(ids, {
        ...opts,
        anchor: rows.length === 1 ? rows[0] : undefined,
        title: (n) =>
          ids.length === 1
            ? t('toolbarToast.archiveOk')
            : t('batchToast.ok', { op: t('batchbar.archive'), n }),
        failTitle: t('toolbarToast.archiveFail'),
        move: async (id) => {
          const result = (await mailApi.email.archive(id)) as { from_mailbox?: string } | null
          return result?.from_mailbox
        }
      })
    },
    [mailApi, moveEmails, t]
  )
}
