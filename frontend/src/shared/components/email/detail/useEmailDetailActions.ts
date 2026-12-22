// Email detail write action handlers (archive / mark done / resync / llm / read / flag),
// prev/next navigation, and auto-mark-read.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { useArchiveEmail } from '@shared/hooks/useArchiveEmail'
import {
  MARK_DONE_OPTS,
  readEmailFlags,
  threadFlagToggle,
  useEmailFlagMutation,
  useMarkEmailDone
} from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useActiveEmail, pickRow } from '@shared/state/active-email'
import { toastSuccess } from '@shared/state/toast'
import type { EmailDetail } from '@shared/api/types'

import type { EmailDetailEmbed } from './embed'

// Sprint 5 §2.2 — single pending bit per write op so toolbar buttons disable independently.
export type PendingMap = {
  resync: boolean
  llmRun: boolean
}

const NO_PENDING: PendingMap = {
  resync: false,
  llmRun: false
}

/** 停留多久算读过。 */
const AUTO_READ_DWELL_MS = 1000

interface UseEmailDetailActionsOpts {
  internalId: number | null
  detailData: EmailDetail | null | undefined
  embed?: EmailDetailEmbed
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
  detailData,
  embed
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

  // Toolbar prev/next — 与 J/K 一样按列表的行走；replaces active tab target in-place.
  const orderedIds = useActiveEmail((s) => s.orderedIds)
  const visibleIds = useActiveEmail((s) => s.visibleIds)
  const collapsedThreads = useActiveEmail((s) => s.collapsedThreads)
  const setActive = useActiveEmail((s) => s.setActive)
  // 在折叠的线程里时，列表上代表它的是母行；在折叠的日期组里时没有哪一行代表它。
  const thread = internalId === null ? undefined : collapsedThreads.get(internalId)
  const cursorId = thread?.find((id) => visibleIds.includes(id)) ?? null
  const prevId = pickRow(visibleIds, orderedIds, internalId, -1, cursorId)
  const nextId = pickRow(visibleIds, orderedIds, internalId, 1, cursorId)
  const onPrev =
    embed === undefined && prevId !== null && prevId !== internalId
      ? () => setActive(prevId, { mode: 'replace' })
      : undefined
  const onNext =
    embed === undefined && nextId !== null && nextId !== internalId
      ? () => setActive(nextId, { mode: 'replace' })
      : undefined

  const { write } = useEmailFlagMutation()

  // 归档立即生效（useArchiveEmail），不等服务器、按钮不转圈。
  const archive = useArchiveEmail()
  const handleArchive = useCallback(async (): Promise<void> => {
    if (internalId === null) return
    if (embed !== undefined) embed.onArchive(internalId)
    else await archive(internalId)
  }, [internalId, archive, embed])

  const markDone = useMarkEmailDone()
  const handleMarkDone = useCallback((): void => {
    if (internalId === null) return
    if (embed !== undefined) embed.onMarkDone(internalId)
    else markDone(internalId)
  }, [internalId, markDone, embed])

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
        toastFailure({
          title: t(key),
          error: err,
          t,
          detail: key === 'toolbarToast.resyncFailGeneric' ? undefined : null
        })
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
      // 备好的回复内容是按旧建议生成的；正开着的回复面板不动。
      queryClient.removeQueries({ queryKey: qk.compose.plan(internalId), type: 'inactive' })
    } catch (err) {
      toastFailure({
        title: t('toolbarToast.llmFailGeneric'),
        error: err,
        t,
        // 邮件就在眼前，后端的「没找到」指的是它在 Notion 里还没有页面。
        detail:
          asWriteError(err).code === 'E_NOT_FOUND' ? t('toolbarToast.llmFailNotSynced') : undefined
      })
    } finally {
      // 失败也会改写分析状态。
      await queryClient.invalidateQueries({ queryKey: qk.email.ai(internalId) })
      setPending((p) => ({ ...p, llmRun: false }))
    }
  }, [internalId, mailApi, queryClient, t])

  // 切换的方向按缓存里此刻的状态算，与 S / U 键一致。
  const handleToggleRead = useCallback((): void => {
    if (internalId === null) return
    const flags = readEmailFlags(queryClient, [internalId]).get(internalId)
    if (flags) write({ ids: [internalId], opts: { isRead: !flags.is_read } })
  }, [internalId, queryClient, write])

  // 折叠线程按列表上那一行（整条线程）算，与行内旗标一致。
  const handleToggleFlag = useCallback((): void => {
    if (internalId === null) return
    const next = threadFlagToggle(queryClient, internalId, t('toolbarToast.markDoneOk'))
    if (!next) return
    // 旗标的下一步是「完成」时，和点「标记完成」一样。
    if (embed !== undefined && next.opts.processingStatus === MARK_DONE_OPTS.processingStatus) {
      embed.onMarkDone(internalId)
      return
    }
    write(next)
  }, [internalId, queryClient, t, write, embed])

  // 打开未读邮件后停留一会儿才自动标已读，中途离开就不标；列表替用户补选的，等用户在详情里
  // 动过（confirmActive）再开始计时。每次打开只标一次：用户手动标回未读，不会又被改成已读。
  const activeSource = useActiveEmail((s) =>
    s.activeInternalId === internalId ? s.activeSource : 'user'
  )
  const source = embed === undefined ? activeSource : 'user'
  // 切换邮件期间 detailData 还是上一封的。
  const isRead = detailData?.internal_id === internalId ? detailData?.is_read : undefined
  const autoReadRef = useRef<{ id: number | null; settled: boolean }>({ id: null, settled: false })
  useEffect(() => {
    if (autoReadRef.current.id !== internalId) {
      autoReadRef.current = { id: internalId, settled: false }
    }
    if (internalId === null || isRead === undefined || autoReadRef.current.settled) return
    if (isRead) {
      autoReadRef.current.settled = true
      return
    }
    if (source === 'auto') return
    const timer = setTimeout(() => {
      autoReadRef.current.settled = true
      write({ ids: [internalId], opts: { isRead: true } })
    }, AUTO_READ_DWELL_MS)
    return () => clearTimeout(timer)
  }, [internalId, isRead, source, write])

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
