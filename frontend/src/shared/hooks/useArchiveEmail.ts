// 归档一封邮件：详情工具栏、⌘K 和行右键菜单共用。成功后换到相邻的一封，能对上原文件夹时
// 提示带「撤销」，失败自己提示。只有支持移动邮件的邮件源能用，见 useMailBackendKind。

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import type { MailApi } from '@shared/api/types'
import { selectNeighbor } from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { decodeImapUtf7 } from '@shared/lib/imapUtf7'
import { isInboxMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { toastError, toastSuccess } from '@shared/state/toast'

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

export function useArchiveEmail(): (internalId: number) => Promise<void> {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()

  return useCallback(
    async (internalId: number): Promise<void> => {
      const invalidate = (): void => {
        void queryClient.invalidateQueries({ queryKey: qk.emails.all() })
        void queryClient.invalidateQueries({ queryKey: qk.email.detail(internalId) })
      }
      try {
        const result = (await mailApi.email.archive(internalId)) as { from_mailbox?: string } | null
        const restoreSelection = selectNeighbor(internalId)
        invalidate()
        const title = t('toolbarToast.archiveOk')
        const origin = await imapNameOf(result?.from_mailbox, queryClient, mailApi)
        if (origin === null) {
          toastSuccess(title)
          return
        }
        offerUndo({
          title,
          undo: () => mailApi.email.move(internalId, origin),
          onUndone: () => {
            invalidate()
            restoreSelection()
          }
        })
      } catch (err) {
        toastError(t('toolbarToast.archiveFail'), describeError(err, t).message)
      }
    },
    [mailApi, queryClient, t]
  )
}
