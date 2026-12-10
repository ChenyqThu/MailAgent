// Email detail write action handlers (archive / mark done / resync / llm / read / flag),
// prev/next navigation, and auto-mark-read.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import {
  flagStateOf,
  nextFlagOpts,
  readEmailFlags,
  selectNeighbor,
  useEmailFlagMutation,
  useMarkEmailDone
} from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { decodeImapUtf7 } from '@shared/lib/imapUtf7'
import { asWriteError } from '@shared/lib/ipcErrors'
import { isInboxMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail, pickNext, pickPrev } from '@shared/state/active-email'
import { toastError, toastSuccess } from '@shared/state/toast'
import type { EmailDetail, MailApi } from '@shared/api/types'

// Sprint 5 §2.2 — single pending bit per write op so toolbar buttons disable independently.
export type PendingMap = {
  resync: boolean
  llmRun: boolean
  archive: boolean
}

const NO_PENDING: PendingMap = {
  resync: false,
  llmRun: false,
  archive: false
}

/** 邮箱名对应的 IMAP 文件夹名。只认得收件箱和同步列表里的自定义文件夹，其余返回 null。 */
async function imapNameOf(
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

interface UseEmailDetailActionsOpts {
  internalId: number | null
  detailData: EmailDetail | null | undefined
}

export interface EmailDetailActionsController {
  pending: PendingMap
  setActive: ReturnType<typeof useActiveEmail.getState>['setActive']
  onPrev: (() => void) | undefined
  onNext: (() => void) | undefined
  handleArchive: () => Promise<void>
  handleMarkDone: () => void
  handleResync: (opts: { dryRun: boolean }) => Promise<void>
  handleLlmRun: () => Promise<void>
  handleToggleRead: () => void
  handleToggleFlag: () => void
}

/** Owns detail toolbar mutations, prev/next email stepping, and auto-mark-read. */
export function useEmailDetailActions({
  internalId,
  detailData
}: UseEmailDetailActionsOpts): EmailDetailActionsController {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()

  const [pending, setPending] = useState<PendingMap>(NO_PENDING)
  const [lastInternalId, setLastInternalId] = useState<number | null>(internalId)

  if (lastInternalId !== internalId) {
    setLastInternalId(internalId)
    setPending(NO_PENDING)
  }

  // Toolbar prev/next — shares list order with J/K; replaces active tab target in-place.
  const orderedIds = useActiveEmail((s) => s.orderedIds)
  const setActive = useActiveEmail((s) => s.setActive)
  const prevId = pickPrev(orderedIds, internalId)
  const nextId = pickNext(orderedIds, internalId)
  const onPrev =
    prevId !== null && prevId !== internalId
      ? () => setActive(prevId, { mode: 'replace' })
      : undefined
  const onNext =
    nextId !== null && nextId !== internalId
      ? () => setActive(nextId, { mode: 'replace' })
      : undefined

  const { write } = useEmailFlagMutation()

  const handleArchive = useCallback(async (): Promise<void> => {
    if (internalId === null) return
    const archivingId = internalId
    const invalidate = (): void => {
      void queryClient.invalidateQueries({ queryKey: qk.emails.all() })
      void queryClient.invalidateQueries({ queryKey: qk.email.detail(archivingId) })
    }
    setPending((p) => ({ ...p, archive: true }))
    try {
      const result = (await mailApi.email.archive(archivingId)) as { from_mailbox?: string } | null
      const restoreSelection = selectNeighbor(archivingId)
      invalidate()
      const title = t('toolbarToast.archiveOk')
      const origin = await imapNameOf(result?.from_mailbox, queryClient, mailApi)
      if (origin === null) {
        toastSuccess(title)
        return
      }
      offerUndo({
        title,
        undo: () => mailApi.email.move(archivingId, origin),
        onUndone: () => {
          invalidate()
          restoreSelection()
        }
      })
    } catch (err) {
      toastError(t('toolbarToast.archiveFail'), describeError(err, t).message)
    } finally {
      setPending((p) => ({ ...p, archive: false }))
    }
  }, [internalId, mailApi, queryClient, t])

  const markDone = useMarkEmailDone()
  const handleMarkDone = useCallback((): void => {
    if (internalId !== null) markDone(internalId)
  }, [internalId, markDone])

  const handleResync = useCallback(
    async ({ dryRun }: { dryRun: boolean }): Promise<void> => {
      if (internalId === null) return
      setPending((p) => ({ ...p, resync: true }))
      try {
        await mailApi.email.resync(internalId, { dryRun, replaceExisting: !dryRun })
        toastSuccess(t(dryRun ? 'toolbarToast.resyncOkDry' : 'toolbarToast.resyncOk'))
        if (!dryRun) {
          await queryClient.invalidateQueries({ queryKey: qk.email.detail(internalId) })
          await queryClient.invalidateQueries({ queryKey: qk.email.ai(internalId) })
        }
      } catch (err) {
        const e = asWriteError(err)
        const key =
          e.code === 'E_AUTH_FAILED'
            ? 'toolbarToast.resyncFailAuth'
            : e.code === 'E_PM2_RUNNING' || e.code === 'E_PM2_CONFLICT'
              ? 'toolbarToast.resyncFailPm2'
              : 'toolbarToast.resyncFailGeneric'
        toastError(t(key), e.code ? `${e.code} · ${e.message}` : e.message)
      } finally {
        setPending((p) => ({ ...p, resync: false }))
      }
    },
    [internalId, mailApi, queryClient, t]
  )

  const handleLlmRun = useCallback(async (): Promise<void> => {
    if (internalId === null) return
    setPending((p) => ({ ...p, llmRun: true }))
    try {
      await mailApi.llm.run(internalId, { force: true })
      toastSuccess(t('toolbarToast.llmOk'))
      await queryClient.invalidateQueries({ queryKey: qk.email.ai(internalId) })
    } catch (err) {
      const e = asWriteError(err)
      toastError(t('toolbarToast.llmFailGeneric'), e.code ? `${e.code} · ${e.message}` : e.message)
    } finally {
      setPending((p) => ({ ...p, llmRun: false }))
    }
  }, [internalId, mailApi, queryClient, t])

  // 切换的方向按缓存里此刻的状态算，与 S / U 键一致。
  const handleToggleRead = useCallback((): void => {
    if (internalId === null) return
    const flags = readEmailFlags(queryClient, [internalId]).get(internalId)
    if (flags) write({ ids: [internalId], opts: { isRead: !flags.is_read } })
  }, [internalId, queryClient, write])

  const handleToggleFlag = useCallback((): void => {
    if (internalId === null) return
    const flags = readEmailFlags(queryClient, [internalId]).get(internalId)
    if (flags) write({ ids: [internalId], opts: nextFlagOpts(flagStateOf(flags)) })
  }, [internalId, queryClient, write])

  // Sprint 17 — 打开未读邮件自动标已读。每次打开只在数据到达时判断一次，之后用户手动
  // 标回未读，不会又被改成已读。
  const autoReadCheckedRef = useRef<number | null>(null)
  useEffect(() => {
    if (internalId === null) autoReadCheckedRef.current = null
    // 切换邮件期间 detailData 还是上一封的。
    if (internalId === null || detailData?.internal_id !== internalId) return
    if (autoReadCheckedRef.current === internalId) return
    autoReadCheckedRef.current = internalId
    if (!detailData.is_read) write({ ids: [internalId], opts: { isRead: true } })
  }, [internalId, detailData, write])

  return {
    pending,
    setActive,
    onPrev,
    onNext,
    handleArchive,
    handleMarkDone,
    handleResync,
    handleLlmRun,
    handleToggleRead,
    handleToggleFlag
  }
}
