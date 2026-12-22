// 撰写现场的保存与恢复。两份载体，同一个形状：
//   - 标签快照（回复 / 转发 / 草稿编辑）：首次改动、卸载和关页面时写，切标签再切回来靠它；
//   - 恢复槽（所有撰写，含写新邮件和独立窗口）：输入过程中持续写，崩溃、重载靠它。
// 面板真正结束（发出、丢弃、存成草稿后关闭）时调 endSession，两份一起清掉，之后不再写。

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'

import type { ComposeImportance } from '@shared/api/types'
import { useFlushOnUnload } from '@shared/hooks/useFlushOnUnload'
import {
  clearRecoverySlot,
  composePlaceKey,
  createNewSlotKey,
  dropComposeHandoff,
  latestNewSlotKey,
  peekComposeHandoff,
  resolveComposeRestore,
  writeRecoverySlot,
  type ComposePlace,
  type ComposeRestore
} from '@shared/state/compose-recovery'
import {
  clearObjectTabDraft,
  saveObjectTabDraft,
  setObjectTabTitle
} from '@shared/state/tab-workspace-bridge'

import {
  hasAttachmentSource,
  isOverlayMode,
  toDraftSnapshot,
  type ComposeTabDraft,
  type ComposeTabDraftAttachment
} from './composeTabDraft'
import type { ComposeAttachmentChip } from './useComposeAttachments'

/** 停止输入这么久写一次恢复槽；一直在输入时至少隔 MAX_WRITE_GAP_MS 写一次。 */
const IDLE_WRITE_MS = 800
const MAX_WRITE_GAP_MS = 5_000

interface UseComposeRestoreSourceOpts {
  place: ComposePlace
  /** 写新邮件时带了预填收件人：这是新的一封，不接着写上次没写完的。 */
  prefilled: boolean
  initialTabDraft?: ComposeTabDraft | null
}

export interface ComposeRestoreSource {
  slotKey: string
  restore: ComposeRestore | null
}

/** 面板打开时决定恢复哪一份内容、写哪个恢复槽。 */
export function useComposeRestoreSource({
  place,
  prefilled,
  initialTabDraft
}: UseComposeRestoreSourceOpts): ComposeRestoreSource {
  const [source] = useState((): ComposeRestoreSource => {
    const handoff = peekComposeHandoff(place)
    const slotKey =
      place.mode !== 'new'
        ? composePlaceKey(place)
        : // 交接过来的和带预填的都是另一封，不能占用没写完的那封的槽。
          (handoff?.slotKey ??
          (handoff !== null || prefilled ? null : latestNewSlotKey()) ??
          createNewSlotKey())
    return { slotKey, restore: resolveComposeRestore(place, slotKey, initialTabDraft ?? null) }
  })
  return source
}

interface UseComposeTabSnapshotOpts {
  place: ComposePlace
  source: ComposeRestoreSource
  editor: Editor | null
  planApplied: boolean
  /** 表单可以放回内容了：预填已经写入，或预填失败。 */
  formReady: boolean
  initialTabDraft?: ComposeTabDraft | null
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  importance: ComposeImportance
  ccVisible: boolean
  bccVisible: boolean
  lineHeightChoice: string
  attachList: readonly ComposeAttachmentChip[]
  fwdAttachState: 'pending' | 'done' | 'error'
  dirty: boolean
  /** 与 `dirty` 同步，但在改动发生的当下就更新，不等渲染。 */
  dirtyRef: React.RefObject<boolean>
  /** 草稿编辑当前对应的草稿行（保存会换行）；其余模式恒为 internalId。 */
  rowIdRef: React.RefObject<number>
  savedDraftIdRef: React.RefObject<number | null>
  lastSavedAt: Date | null
  /** 这封信发过一次，但不知道发没发出去。 */
  sendUnknown: boolean
  latestBodyHtmlRef: React.RefObject<string | null>
  /** 把内容放回表单和编辑器。 */
  onRestore: (restore: ComposeRestore) => void
  /** 每次写下现场之后调用；null = 撰写到此结束，现场作废。 */
  onSnapshot?: (snapshot: ComposeTabDraft | null) => void
}

export interface ComposeSavedRow {
  /** 保存后的草稿行。 */
  rowId: number
  /** 文件名 → 新草稿行上的附件 id。 */
  attachmentIds: Record<string, number>
}

export interface ComposeTabSnapshotController {
  /** 恢复已经做完（或没有可恢复的内容）。 */
  restored: boolean
  /** 有没保存的内容还等着放回表单。 */
  hasPendingRestore: () => boolean
  getSnapshot: () => ComposeTabDraft | null
  /** 每次改动调用：安排一次恢复槽写入。 */
  noteEdit: () => void
  /** 面板到此结束：清掉两份现场，之后不再写。 */
  endSession: () => void
  /** 草稿编辑存成了新的一行：现场和恢复槽都换到新行上，返回新行的现场。 */
  moveToSavedRow: (saved: ComposeSavedRow) => ComposeTabDraft | null
  /** 存完留在原处（⌘S），期间没有新改动：内容已在草稿里，标签不再算改过，恢复槽清掉。 */
  noteSaved: () => void
}

export function useComposeTabSnapshot({
  place,
  source,
  editor,
  planApplied,
  formReady,
  initialTabDraft,
  to,
  cc,
  bcc,
  subject,
  importance,
  ccVisible,
  bccVisible,
  lineHeightChoice,
  attachList,
  fwdAttachState,
  dirty,
  dirtyRef,
  rowIdRef,
  savedDraftIdRef,
  lastSavedAt,
  sendUnknown,
  latestBodyHtmlRef,
  onRestore,
  onSnapshot
}: UseComposeTabSnapshotOpts): ComposeTabSnapshotController {
  const { mode, internalId } = place
  const isDraftEdit = mode === 'draft-edit'
  const hasTab = isDraftEdit || isOverlayMode(mode)

  // 恢复。只做一次；写下时预填还没到的内容（planPending）不用等预填，其余等表单就绪。
  const [restored, setRestored] = useState(false)
  const restoredRef = useRef(false)
  const endedRef = useRef(false)
  const restorePlanPending = source.restore?.draft.planPending === true
  const hasPendingRestore = useCallback(
    (): boolean =>
      !restoredRef.current && !endedRef.current && source.restore?.draft.dirty === true,
    [source]
  )
  useEffect(() => {
    if (restoredRef.current || !editor) return
    if (!formReady && !restorePlanPending) return
    restoredRef.current = true
    // 草稿编辑换行重挂时，标签快照在面板挂载之后才写到新行上，这里要取最新的。
    const restore = isDraftEdit
      ? resolveComposeRestore(place, source.slotKey, initialTabDraft ?? null)
      : source.restore
    if (restore !== null) {
      onRestore(restore)
      if (restore.handoff) dropComposeHandoff(place, restore.handoff)
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 恢复是命令式副作用（编辑器 setContent），做完才能放开表单、合并预填。
    setRestored(true)
  }, [
    editor,
    formReady,
    restorePlanPending,
    isDraftEdit,
    place,
    source,
    initialTabDraft,
    onRestore
  ])

  // 正文以外的字段每次提交后记进 ref；正文在取现场时从 latestBodyHtmlRef 补上（编辑器打字
  // 不触发重渲）。
  const baseRef = useRef<Omit<ComposeTabDraft, 'bodyHtml'> | null>(null)
  // 放回的内容当时已经带着预填：这次预填没到，也不能让下次恢复再合并一遍。
  const planMerged = planApplied || (restored && source.restore !== null && !restorePlanPending)
  useEffect(() => {
    // 还有内容等着放回时表单是空的，此刻的现场会盖掉那份内容。
    if (source.restore !== null && !restored) return
    baseRef.current = {
      kind: 'compose',
      mode,
      to,
      cc,
      bcc,
      subject,
      importance,
      ccVisible,
      bccVisible,
      lineHeightChoice,
      attachments: attachList.map(
        (a): ComposeTabDraftAttachment => ({
          filename: a.filename,
          size: a.size,
          ...(a.status !== 'done'
            ? {}
            : {
                ...(a.stageId !== undefined ? { stageId: a.stageId } : {}),
                ...(a.stagedAtMs !== undefined ? { stagedAtMs: a.stagedAtMs } : {}),
                ...(a.attachmentId !== undefined ? { attachmentId: a.attachmentId } : {}),
                ...(a.libraryFileId !== undefined ? { libraryFileId: a.libraryFileId } : {})
              })
        })
      ),
      fwdHydrated: mode !== 'forward' || fwdAttachState === 'done',
      dirty,
      ...(lastSavedAt !== null ? { lastSavedAtMs: lastSavedAt.getTime() } : {}),
      ...(isOverlayMode(mode) && !planMerged ? { planPending: true } : {}),
      ...(sendUnknown ? { sendUnknown: true } : {})
    }
  })

  const getSnapshot = useCallback((): ComposeTabDraft | null => {
    const base = baseRef.current
    if (base === null) return null
    return {
      ...base,
      dirty: dirtyRef.current,
      bodyHtml: latestBodyHtmlRef.current,
      savedAtMs: Date.now(),
      ...(base.mode === 'draft-edit' ? { draftRowId: rowIdRef.current } : {}),
      ...(savedDraftIdRef.current !== null ? { savedDraftId: savedDraftIdRef.current } : {})
    }
  }, [dirtyRef, latestBodyHtmlRef, rowIdRef, savedDraftIdRef])

  // ── 写入 ──
  const onSnapshotRef = useRef(onSnapshot)
  useEffect(() => {
    onSnapshotRef.current = onSnapshot
  })
  const writeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastWriteRef = useRef(0)

  const currentSlotKey = useCallback(
    (): string =>
      isDraftEdit ? composePlaceKey({ mode, internalId: rowIdRef.current }) : source.slotKey,
    [isDraftEdit, mode, rowIdRef, source]
  )

  const cancelScheduledWrite = useCallback((): void => {
    if (writeTimerRef.current !== null) clearTimeout(writeTimerRef.current)
    writeTimerRef.current = null
  }, [])

  const writeSlot = useCallback(
    (snapshot: ComposeTabDraft | null): void => {
      cancelScheduledWrite()
      if (endedRef.current || !dirtyRef.current || snapshot === null) return
      lastWriteRef.current = Date.now()
      writeRecoverySlot(currentSlotKey(), snapshot)
    },
    [cancelScheduledWrite, dirtyRef, currentSlotKey]
  )

  const noteEdit = useCallback((): void => {
    if (endedRef.current) return
    cancelScheduledWrite()
    const untilGap = lastWriteRef.current + MAX_WRITE_GAP_MS - Date.now()
    writeTimerRef.current = setTimeout(
      () => writeSlot(getSnapshot()),
      Math.min(IDLE_WRITE_MS, Math.max(0, untilGap))
    )
  }, [cancelScheduledWrite, getSnapshot, writeSlot])

  const writeTab = useCallback(
    (snapshot: ComposeTabDraft | null): void => {
      if (endedRef.current || !hasTab || snapshot === null) return
      // 草稿只看没改就不写：带快照的标签会多占一份存储，还会显示成改过。
      if (isDraftEdit && !snapshot.dirty && snapshot.lastSavedAtMs === undefined) return
      saveObjectTabDraft('email', rowIdRef.current, toDraftSnapshot(snapshot))
    },
    [hasTab, isDraftEdit, rowIdRef]
  )

  // 两份必须出自同一次取值：时间一样，恢复时才会用标签快照，它没有去掉图片和格式。
  const writeBoth = useCallback((): void => {
    const snapshot = getSnapshot()
    writeTab(snapshot)
    writeSlot(snapshot)
    if (!endedRef.current && snapshot !== null) onSnapshotRef.current?.(snapshot)
  }, [getSnapshot, writeTab, writeSlot])

  const writeBothIfDirty = useCallback((): void => {
    if (dirtyRef.current) writeBoth()
  }, [dirtyRef, writeBoth])
  useFlushOnUnload(writeBothIfDirty)

  // 刚变脏就写：标签条立即出改动点并锁住标签，关闭守卫也才知道有未保存的内容。
  useEffect(() => {
    if (dirty) writeBoth()
  }, [dirty, writeBoth])

  // 附件传完、移除都不经过 markDirty。
  useEffect(() => {
    if (dirtyRef.current) noteEdit()
  }, [attachList, dirtyRef, noteEdit])

  // 卸载兜底。不看「撰写当前指向哪封邮件」：从别处直接打开另一封的回复时，指向在本面板
  // 卸载之前就已经换掉了。
  useEffect(() => writeBoth, [writeBoth])

  const endSession = useCallback((): void => {
    endedRef.current = true
    cancelScheduledWrite()
    clearRecoverySlot(currentSlotKey())
    if (hasTab) clearObjectTabDraft('email', rowIdRef.current)
    // 还没放回表单就结束：交接留着的话，下次打开同一处会再出现一次。
    if (source.restore?.handoff) dropComposeHandoff(place, source.restore.handoff)
    onSnapshotRef.current?.(null)
  }, [cancelScheduledWrite, currentSlotKey, hasTab, rowIdRef, place, source])

  const moveToSavedRow = useCallback(
    ({ rowId, attachmentIds }: ComposeSavedRow): ComposeTabDraft | null => {
      clearRecoverySlot(currentSlotKey())
      rowIdRef.current = rowId
      const base = baseRef.current
      if (base === null) return null
      // 面板可能来不及再渲染一次就随标签换行重挂，所以直接改现场，不等状态更新。
      baseRef.current = {
        ...base,
        lastSavedAtMs: Date.now(),
        // 旧行的附件随旧行一起删了，引用要换到新行上。
        attachments: base.attachments.map((a) =>
          attachmentIds[a.filename] === undefined || !hasAttachmentSource(a)
            ? a
            : { filename: a.filename, size: a.size, attachmentId: attachmentIds[a.filename] }
        )
      }
      const moved = getSnapshot()
      writeSlot(moved)
      return moved
    },
    [currentSlotKey, getSnapshot, rowIdRef, writeSlot]
  )

  const noteSaved = useCallback((): void => {
    if (endedRef.current || dirtyRef.current) return
    cancelScheduledWrite()
    clearRecoverySlot(currentSlotKey())
    const snapshot = getSnapshot()
    writeTab(snapshot)
    if (snapshot !== null) onSnapshotRef.current?.(snapshot)
  }, [cancelScheduledWrite, currentSlotKey, dirtyRef, getSnapshot, writeTab])

  // 草稿标签标题跟着主题走（同值不写）。
  useEffect(() => {
    if (isDraftEdit) setObjectTabTitle('email', rowIdRef.current, subject)
  }, [isDraftEdit, rowIdRef, subject, internalId])

  return {
    restored,
    hasPendingRestore,
    getSnapshot,
    noteEdit,
    endSession,
    moveToSavedRow,
    noteSaved
  }
}
