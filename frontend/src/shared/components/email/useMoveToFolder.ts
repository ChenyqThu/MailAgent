// 「移到…」的执行部分：批量栏、行右键菜单、详情工具栏和 ⌘K 共用。菜单本身见 MoveToMenu。

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'

import { useMoveEmails, type MoveEmailsOptions } from '@shared/hooks/useArchiveEmail'
import { useMailApi } from '@shared/hooks/useMailApi'
import { isInboxMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'

/** 列表缓存里这些邮件现在所在的文件夹（库里存的名字：收件箱、自定义文件夹的解码路径）。 */
export function readMailboxes(
  client: QueryClient,
  ids: ReadonlyArray<number>
): Map<number, string> {
  const wanted = new Set(ids)
  const found = new Map<number, string>()
  for (const [, data] of client.getQueriesData<unknown>({ queryKey: qk.emails.all() })) {
    if (!Array.isArray(data)) continue
    for (const row of data as Array<{ internal_id?: unknown; mailbox?: unknown }>) {
      const id = row?.internal_id
      if (typeof id !== 'number' || !wanted.has(id) || found.has(id)) continue
      if (typeof row.mailbox === 'string') found.set(id, row.mailbox)
    }
  }
  return found
}

export function isInFolder(mailbox: string | undefined, imapName: string, label: string): boolean {
  if (mailbox === undefined) return false
  return imapName === 'INBOX' ? isInboxMailbox(mailbox) : mailbox === label || mailbox === imapName
}

/**
 * 把邮件移到一个文件夹。传一封（列表上的一行）时，折叠的线程按整条线程移，与归档一致；
 * 传数组（批量勾选）时按勾选的移。已经在目标文件夹里的不发请求：服务端会当成失败。
 */
export function useMoveToFolder(): (
  rows: number | ReadonlyArray<number>,
  imapName: string,
  label: string,
  opts?: Pick<MoveEmailsOptions, 'onFailed'>
) => Promise<void> {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const moveEmails = useMoveEmails()
  return useCallback(
    (rows, imapName, label, opts) => {
      const single = typeof rows === 'number' ? rows : null
      const ids =
        single === null
          ? [...(rows as ReadonlyArray<number>)]
          : [...(useActiveEmail.getState().collapsedThreads.get(single) ?? [single])]
      const mailboxes = readMailboxes(queryClient, ids)
      return moveEmails(
        ids.filter((id) => !isInFolder(mailboxes.get(id), imapName, label)),
        {
          ...opts,
          anchor: single ?? undefined,
          title: (n) => t('toolbarToast.movedTo', { n, folder: label }),
          failTitle: t('toolbarToast.moveFail'),
          move: async (id) => {
            const result = (await mailApi.email.move(id, imapName)) as {
              from_mailbox?: string
            } | null
            return result?.from_mailbox
          }
        }
      )
    },
    [mailApi, moveEmails, queryClient, t]
  )
}
