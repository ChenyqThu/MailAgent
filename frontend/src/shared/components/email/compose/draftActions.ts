// 草稿行的提示类动作：删除（8 秒内可撤销）、存好之后「打开草稿」。

import type { ComposeDraftOpts } from '@shared/api/types'
import { deferCommit } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import {
  clearRecoverySlot,
  composePlaceKey,
  createNewSlotKey,
  forgetSavedReplyRow,
  writeRecoverySlot,
  type ComposePlace
} from '@shared/state/compose-recovery'
import { openNewCompose } from '@shared/state/compose-new'
import { tabsInert } from '@shared/state/tab-workspace-bridge'
import { toastSuccess, useToastStore, type ToastAction } from '@shared/state/toast'

import { composeSubmitErrorDetail } from './composeErrorText'
import type { ComposeTabDraft } from './composeTabDraft'
import { reopenCompose, showEmail, tr, type ComposeContext } from './reopenCompose'

/** 正在等待删除、或正排队发送的草稿行。列表按它过滤，详情不让编辑。 */
export const EMAIL_DRAFT_HIDE_SCOPE = 'email-draft'

const SAVED_TOAST_MS = 8_000

export function refreshDraftLists({ queryClient }: ComposeContext): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: qk.emails.all() }),
    queryClient.invalidateQueries({ queryKey: qk.mailboxes() })
  ])
}

export function deleteDraftWithUndo(rowId: number, ctx: ComposeContext, undo?: () => void): void {
  deferCommit({
    title: tr('compose.toast.draftDeleted'),
    hide: { scope: EMAIL_DRAFT_HIDE_SCOPE, ids: [rowId] },
    commit: async () => {
      await ctx.api.email.deleteDraft(rowId)
      forgetSavedReplyRow(rowId)
      await refreshDraftLists(ctx)
    },
    undo,
    onError: (error) =>
      toastFailure({ title: tr('compose.toast.draftDeleteFail'), error, t: tr, detail: null })
  })
}

interface DraftSavedOptions {
  title: string
  detail?: string
  /** 存成的草稿行；本机没能建出这一行时为 null，此时没有可打开的东西。 */
  rowId: number | null
  subject: string
  /** 这封草稿是刚刚新建的，可以整封丢弃。 */
  discardable: boolean
}

export function toastDraftSaved(opts: DraftSavedOptions, ctx: ComposeContext): void {
  const { rowId } = opts
  const discard: ToastAction | undefined =
    rowId !== null && opts.discardable
      ? {
          label: tr('compose.discard'),
          onClick: () => deleteDraftWithUndo(rowId, ctx)
        }
      : undefined
  // 独立窗口整窗就是一封邮件，没有地方打开另一封草稿。
  const open: ToastAction | undefined =
    rowId !== null && !tabsInert()
      ? {
          label: tr('compose.toast.openDraft'),
          onClick: () => void showEmail(rowId, opts.subject, ctx)
        }
      : undefined
  useToastStore.getState().push({
    variant: 'success',
    title: opts.title,
    detail: opts.detail,
    ttlMs: SAVED_TOAST_MS,
    action: open ?? discard,
    secondaryAction: open && discard
  })
}

/** 撤销删除：重新打开这封草稿，没保存的改动一起放回。 */
export function restoreDeletedDraft(
  rowId: number,
  snapshot: ComposeTabDraft | null,
  ctx: ComposeContext
): void {
  if (snapshot === null) {
    showEmail(rowId, '', ctx)
    return
  }
  const place: ComposePlace = { mode: 'draft-edit', internalId: rowId }
  if (reopenCompose(place, { draft: snapshot }, ctx) || !snapshot.dirty) return
  writeRecoverySlot(composePlaceKey(place), snapshot)
}

export interface PutBackInput {
  place: ComposePlace
  snapshot: ComposeTabDraft
  /** 放不回撰写窗口时用它存成草稿；拼不出来时为 null。 */
  payload: ComposeDraftOpts | null
  /** 这份内容已经写进的恢复槽（写新邮件用）。 */
  slotKey?: string
  ctx: ComposeContext
}

/** 把关掉的撰写内容放回去；放不回撰写窗口就存成草稿，不能让内容没有去处。 */
export function putBackCompose(
  { place, snapshot, payload, slotKey, ctx }: PutBackInput,
  okTitle?: string
): void {
  if (reopenCompose(place, { draft: snapshot, slotKey, focusBody: true }, ctx)) {
    if (okTitle !== undefined) toastSuccess(okTitle)
    return
  }
  // 原来的位置正被另一份内容占着，按一封新邮件留住，下次写新邮件时恢复出来。
  // 回复、草稿自己的槽只认同一种内容，写进去就读不出来了，所以另用一个新邮件的槽。
  const keepForNextTime = (): void =>
    writeRecoverySlot((place.mode === 'new' ? slotKey : undefined) ?? createNewSlotKey(), {
      ...snapshot,
      mode: 'new',
      dirty: true
    })
  if (payload === null) {
    keepForNextTime()
    // 内容已经留着了，不是「没能撤销」：说清去处，并给一个直接接着写的入口。
    useToastStore.getState().push({
      variant: 'info',
      title: tr('compose.toast.keptForNextCompose'),
      action: tabsInert() ? undefined : { label: tr('nav.composeNew'), onClick: () => openNewCompose() }
    })
    return
  }
  ctx.api.email.draft(payload).then(
    (data) => {
      const rowId = (data as { mirror_internal_id?: number | null } | null)?.mirror_internal_id
      if (slotKey !== undefined) clearRecoverySlot(slotKey)
      toastDraftSaved(
        {
          title: tr('compose.toast.putInDrafts'),
          rowId: rowId ?? null,
          subject: snapshot.subject,
          discardable: false
        },
        ctx
      )
      void refreshDraftLists(ctx)
    },
    (error: unknown) => {
      keepForNextTime()
      toastFailure({
        title: tr('compose.toast.draftFailGeneric'),
        error,
        t: tr,
        detail: composeSubmitErrorDetail(error, tr)
      })
    }
  )
}
