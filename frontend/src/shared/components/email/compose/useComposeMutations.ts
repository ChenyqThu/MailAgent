// Compose write mutations: save as draft (single-flight, replace semantics) and
// queue-to-send with a 10 s undo window.

import { useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useMutation } from '@tanstack/react-query'

import { useMailApi } from '@shared/hooks/useMailApi'
import { toastFailure } from '@shared/lib/toastFailure'
import { useActiveEmail } from '@shared/state/active-email'
import { moveSavedReplyRow, stashComposeHandoff } from '@shared/state/compose-recovery'
import { retargetObjectTab, saveObjectTabDraft } from '@shared/state/tab-workspace-bridge'
import type {
  ComposeAttachmentRef,
  ComposeDraftOpts,
  ComposeImportance,
  ComposeMode,
  ComposeWireMode,
  ScheduledSend
} from '@shared/api/types'

import { composeSubmitErrorDetail } from './composeErrorText'
import { toDraftSnapshot, type ComposeTabDraft } from './composeTabDraft'
import { SEND_UNDO_SECONDS } from './pendingSends'
import { attachmentRefOf, type ComposeAttachmentChip } from './useComposeAttachments'
import type { ComposeFocusHint } from './useComposeFocus'
import type { ComposeSavedRow } from './useComposeTabSnapshot'

export type ComposeMutationPanelMode = ComposeMode | 'draft-edit' | 'new'

interface UseComposeMutationsOpts {
  internalId: number
  mode: ComposeMutationPanelMode
  wireMode: ComposeWireMode
  isDraftEdit: boolean
  /** 草稿编辑当前对应的草稿行；保存后服务端删旧行建新行，随之换新。 */
  rowIdRef: React.RefObject<number>
  /** 回复 / 转发 / 新邮件已经存成的草稿行。 */
  savedDraftIdRef: React.RefObject<number | null>
  /** 每次改动加一，用来判断请求期间有没有新的输入。 */
  revisionRef: React.RefObject<number>
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  importance: ComposeImportance
  getSanitizedHtml: () => string
  attachList: readonly ComposeAttachmentChip[]
  inlineRefs: ReadonlyArray<{ id: number; filename: string }>
  fwdAttachState: 'pending' | 'done' | 'error'
  /** 面板随标签换行重新挂载后，焦点放回哪里。 */
  readFocus: () => ComposeFocusHint
  getSnapshot: () => ComposeTabDraft | null
  markClean: () => void
  setLastSavedAt: (d: Date) => void
  remapMirrorAttachments: (idMap: Record<string, number>) => void
  moveToSavedRow: (saved: ComposeSavedRow) => ComposeTabDraft | null
  onQueued: (queued: QueuedSend) => void
  onSendFailed: () => void
}

export interface SavedDraft {
  /** 存成的草稿行；邮件服务器上存好了、本机没能建出这一行时为 null。 */
  rowId: number | null
  /** 保存期间没有新的改动：此刻的内容就是存下来的内容。 */
  clean: boolean
  /** 文件名 → 草稿行上的附件 id。上传的暂存文件一天后过期，以后接着写要引用这些。 */
  attachmentIds: Record<string, number>
  /**
   * 让草稿标签指向新的一行。旧行已经删掉，存完必须调用，并且要在刷新列表之前，否则标签会
   * 有一段时间指着不存在的草稿。`keepEditing`：面板会随标签换行重新挂载，把现场交接过去。
   */
  retarget: (keepEditing: boolean) => void
}

export interface QueuedSend {
  scheduled: ScheduledSend
  payload: ComposeDraftOpts
  snapshot: ComposeTabDraft | null
}

export interface ComposeMutationsController {
  savePending: boolean
  sendPending: boolean
  send: () => void
  /** `quiet`：失败不在这里提示，由调用方自己说（关闭后的后台保存要带「重新打开」）。 */
  saveDraftAsync: (opts?: { quiet?: boolean }) => Promise<SavedDraft>
  buildPayload: () => ComposeDraftOpts
}

interface SaveVars {
  payload: ComposeDraftOpts
  revision: number
  quiet: boolean
}

/** Builds compose payloads and owns the saveDraft / send mutations. */
export function useComposeMutations({
  internalId,
  mode,
  wireMode,
  isDraftEdit,
  rowIdRef,
  savedDraftIdRef,
  revisionRef,
  to,
  cc,
  bcc,
  subject,
  importance,
  getSanitizedHtml,
  attachList,
  inlineRefs,
  fwdAttachState,
  readFocus,
  getSnapshot,
  markClean,
  setLastSavedAt,
  remapMirrorAttachments,
  moveToSavedRow,
  onQueued,
  onSendFailed
}: UseComposeMutationsOpts): ComposeMutationsController {
  const { t } = useTranslation()
  const mailApi = useMailApi()

  const buildPayload = useCallback((): ComposeDraftOpts => {
    // codex F1 — forward 附件权威列表契约: 原邮件非 inline 附件在打开时已 hydrate 进
    // attachList (可移除 chips), 此处恒发显式 attachments (含空数组 []) —— 服务端收到
    // 显式列表即跳过 auto-collect, 用户移除任一/全部原附件的意图得以表达 (旧实现列表
    // 为空省略键 → 服务端 auto-collect 静默恢复全部原附件)。不发键 = 服务端缺省
    // auto-collect, 那是 CLI/ping-island 的语义; 其他模式 (reply/new/draft-edit)
    // 空列表仍省略键, 语义不变。未 hydrate 成功 → 硬阻断 (绝不静默丢原附件)。
    if (mode === 'forward' && fwdAttachState !== 'done') {
      throw Object.assign(new Error(t('compose.toast.forwardAttachLoadFail')), {
        code: 'E_FORWARD_ATTACH'
      })
    }
    // D1 refs: 三条腿见 attachmentRefOf。
    // draft-edit 追加 D2 隐藏保真集 (inline 部件, 不显示为 chip 但必须过线)。
    const refs: ComposeAttachmentRef[] = [
      ...attachList.filter((a) => a.status === 'done').map(attachmentRefOf),
      ...inlineRefs.map((a) => ({ attachment_id: a.id }))
    ]
    // 已经有一封服务器草稿 (草稿编辑, 或回复 / 新邮件在这次撰写里存过) 时带上它自己的 id:
    // 保存 = 替换那一封, 发送 = 发出后由后台删掉它, 回复线程也从它恢复 (契约 sourceDraftId,
    // 只在 mode='new' 且 internalId 就是它自己时生效)。附件保存后会换到新行, 已替换时
    // 恒发显式 attachments 键, 否则服务端无从区分「没有附件」与「漏传」。
    const draftRowId = isDraftEdit ? rowIdRef.current : savedDraftIdRef.current
    return {
      internalId: draftRowId ?? internalId,
      mode: draftRowId !== null ? 'new' : wireMode,
      to,
      cc,
      bcc,
      subject,
      // UI 里改主题是用户明确意图 — 跳过服务层 reply 改主题断线程守卫 (守卫防 agent/CLI 误用)
      forceSubject: true,
      bodyHtml: getSanitizedHtml(),
      importance,
      ...(mode === 'forward' || draftRowId !== null || refs.length > 0
        ? { attachments: refs }
        : {}),
      ...(draftRowId !== null ? { sourceDraftId: draftRowId } : {})
    }
  }, [
    internalId,
    rowIdRef,
    savedDraftIdRef,
    wireMode,
    mode,
    isDraftEdit,
    to,
    cc,
    bcc,
    subject,
    getSanitizedHtml,
    importance,
    attachList,
    inlineRefs,
    fwdAttachState,
    t
  ])

  const reportFailure = (title: string, error: unknown): void => {
    toastFailure({ title, error, t, detail: composeSubmitErrorDetail(error, t) })
  }

  const saveMut = useMutation({
    mutationFn: async ({ payload, revision }: SaveVars) => {
      const data = await mailApi.email.draft(payload)
      return { data, revision }
    },
    onError: (error: unknown, { quiet }: SaveVars) => {
      if (!quiet) reportFailure(t('compose.toast.draftFailGeneric'), error)
    }
  })

  // 草稿标签此刻指着的行。连着存两次时只换一次标签，所以不能用「这次保存之前的行」。
  const tabRowIdRef = useRef(internalId)
  const save = async (quiet: boolean): Promise<SavedDraft> => {
    // 当场取内容：关闭时面板随后就卸载，编辑器跟着销毁，请求真正发出时已经读不到了。
    const { data, revision } = await saveMut.mutateAsync({
      payload: buildPayload(),
      revision: revisionRef.current,
      quiet
    })
    // 保存期间又输入了内容：那部分不在草稿里，不能标成已保存。
    const clean = revisionRef.current === revision
    if (clean) markClean()
    const { mirror_internal_id, mirror_attachment_ids } = (data ?? {}) as {
      mirror_internal_id?: number | null
      mirror_attachment_ids?: Record<string, number> | null
    }
    // 邮件服务器上存好了、本机没建出新行：留在原来的行上，下次保存会新建一封。
    const rowId = typeof mirror_internal_id === 'number' ? mirror_internal_id : null
    const attachmentIds = mirror_attachment_ids ?? {}
    setLastSavedAt(new Date())
    if (!isDraftEdit) {
      if (rowId !== null) savedDraftIdRef.current = rowId
      return { rowId, clean, attachmentIds, retarget: () => {} }
    }
    const row = rowId ?? rowIdRef.current
    // 这封草稿是某封邮件的回复：回到那封邮件再按回复时，要打开换过的这一行。
    if (row !== rowIdRef.current) moveSavedReplyRow(rowIdRef.current, row)
    const moved = moveToSavedRow({ rowId: row, attachmentIds })
    // 关闭时可能紧接着再存一次，那一次要引用新行上的附件，不能等下一轮渲染。
    if (rowId !== null) flushSync(() => remapMirrorAttachments(attachmentIds))
    return {
      rowId: row,
      clean,
      attachmentIds,
      retarget: (keepEditing) => {
        const previousRowId = tabRowIdRef.current
        tabRowIdRef.current = row
        const { activeInternalId } = useActiveEmail.getState()
        if (keepEditing && row !== previousRowId && activeInternalId === previousRowId && moved) {
          stashComposeHandoff(
            { mode: 'draft-edit', internalId: row },
            { draft: moved, ...readFocus() }
          )
        }
        if (row !== previousRowId) retargetObjectTab('email', previousRowId, row)
        if (keepEditing && moved) saveObjectTabDraft('email', row, toDraftSnapshot(moved))
      }
    }
  }

  // 单飞：顶部「保存草稿」和关闭时的保存共用。替换语义下并发存两次会多出一封草稿。
  const saveInflightRef = useRef<Promise<SavedDraft> | null>(null)
  const saveDraftAsync = (opts?: { quiet?: boolean }): Promise<SavedDraft> => {
    saveInflightRef.current ??= save(opts?.quiet === true).finally(() => {
      saveInflightRef.current = null
    })
    return saveInflightRef.current
  }

  const sendMut = useMutation({
    mutationFn: async (): Promise<QueuedSend> => {
      const payload = buildPayload()
      const snapshot = getSnapshot()
      const scheduled = (await mailApi.email.send({
        ...payload,
        delaySeconds: SEND_UNDO_SECONDS
      })) as ScheduledSend
      return { scheduled, payload, snapshot }
    },
    onSuccess: onQueued,
    onError: (error: unknown) => {
      onSendFailed()
      reportFailure(t('compose.toast.sendFailGeneric'), error)
    }
  })

  return {
    savePending: saveMut.isPending,
    sendPending: sendMut.isPending,
    send: () => sendMut.mutate(),
    saveDraftAsync,
    buildPayload
  }
}
