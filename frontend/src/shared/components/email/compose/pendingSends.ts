// 撤销发送。点「发送」后邮件在后台排队 10 秒，到点由后台发出；这里管前端这一侧：
//   · 提示「10 秒后发出」和「撤销」，撤销 = 撤回排队，再把内容放回撰写窗口；
//   · 到点就收掉这条提示。悬停会让提示暂停计时，后台不会跟着等；
//   · 结果从 email.send.completed / failed 事件得知，事件没到时自己去查；
//   · 发送失败时内容还在这里，可以重新打开。
// 只记本窗口发出的信。窗口关掉之后后台照常发，失败由主窗口和通知中心提示。

import type { ComposeDraftOpts, ScheduledSend, SseEvent } from '@shared/api/types'
import { offerUndo, setDeferredHidden } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import {
  composePlaceKey,
  createNewSlotKey,
  writeRecoverySlot,
  type ComposePlace
} from '@shared/state/compose-recovery'
import { tabsInert } from '@shared/state/tab-workspace-bridge'
import { toastInfo, toastSuccess, useToastStore } from '@shared/state/toast'

import { composeSubmitErrorDetail } from './composeErrorText'
import type { ComposeTabDraft } from './composeTabDraft'
import { EMAIL_DRAFT_HIDE_SCOPE, putBackCompose, refreshDraftLists } from './draftActions'
import { tr, type ComposeContext } from './reopenCompose'

/** 撤销窗口。界面提示与后台排队用同一个数。 */
export const SEND_UNDO_SECONDS = 10

const POLL_MS = 5_000
const MAX_POLLS = 24
/** 后台先报告发出、再删源草稿：等这么久再放开，草稿行才不会闪回列表。 */
const DRAFT_CLEANUP_MS = 10_000

export interface SentCompose {
  place: ComposePlace
  /** 发出时的完整内容，撤销或失败后原样放回。 */
  snapshot: ComposeTabDraft
  /** 发出的请求体；放不回撰写窗口时用它存成草稿。 */
  payload: ComposeDraftOpts
  /** 这封信来自哪封草稿：排队期间不显示、不能编辑，发出后由后台删除。 */
  draftRowId: number | null
  ctx: ComposeContext
}

interface PendingSend extends SentCompose {
  scheduleId: string
  dueAt: number
  toastId: number | null
  timer: ReturnType<typeof setTimeout> | null
}

const pendingSends = new Map<string, PendingSend>()

function closeToast(send: PendingSend): void {
  if (send.toastId !== null) useToastStore.getState().dismiss(send.toastId)
  send.toastId = null
}

function settle(send: PendingSend): void {
  pendingSends.delete(send.scheduleId)
  if (send.timer !== null) clearTimeout(send.timer)
  closeToast(send)
}

function showDraftAgain(send: PendingSend): void {
  if (send.draftRowId !== null) setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [send.draftRowId], false)
}

function settleSent(send: PendingSend): void {
  settle(send)
  toastSuccess(tr('compose.toast.sendOk'))
  if (send.draftRowId === null) return
  setTimeout(
    () => void refreshDraftLists(send.ctx).finally(() => showDraftAgain(send)),
    DRAFT_CLEANUP_MS
  )
}

/** 后台在发出的当口退出过：不知道发没发出去，不能说成「没有发出」，否则会再发一遍。 */
const RESULT_UNKNOWN = 'E_SEND_RESULT_UNKNOWN'

interface SendError {
  code: string | null
  message: string | null
}

function describeSendFailure({ code, message }: SendError): Parameters<typeof toastFailure>[0] {
  const unknown = code === RESULT_UNKNOWN
  const error = { code: code ?? undefined, message: message ?? '' }
  return {
    title: tr(unknown ? 'compose.toast.sendResultUnknown' : 'compose.toast.sendNotSent'),
    error,
    t: tr,
    detail: unknown ? null : composeSubmitErrorDetail(error, tr)
  }
}

function settleFailed(send: PendingSend, error: SendError): void {
  settle(send)
  showDraftAgain(send)
  // 提示可能没人看到就关了应用，内容要留得住。
  const slotKey = send.place.mode === 'new' ? createNewSlotKey() : composePlaceKey(send.place)
  const snapshot: ComposeTabDraft = {
    ...send.snapshot,
    dirty: true,
    ...(error.code === RESULT_UNKNOWN ? { sendUnknown: true } : {})
  }
  writeRecoverySlot(slotKey, snapshot)
  toastFailure({
    ...describeSendFailure(error),
    action: {
      label: tr('compose.toast.reopen'),
      onClick: () => putBackCompose({ ...send, snapshot, slotKey })
    }
  })
}

function settleUndone(send: PendingSend): void {
  // 撤回的答复来得晚时，可能已经由查询结果处理过一次。
  if (!pendingSends.has(send.scheduleId)) return
  settle(send)
  showDraftAgain(send)
  putBackCompose(send, tr('compose.toast.sendUndone'))
}

function onUndoFailed(send: PendingSend, error: unknown): void {
  const { code, data, message } = error as { code?: string; data?: unknown; message?: string }
  if (code === 'E_INVALID_STATE') {
    const row = data as Partial<ScheduledSend> | undefined
    if (row?.status === 'sending') toastInfo(tr('compose.toast.undoTooLateSending'))
    else if (row?.status === 'sent') toastInfo(tr('compose.toast.undoTooLateSent'))
    else if (row?.status === 'failed') {
      if (pendingSends.has(send.scheduleId)) {
        settleFailed(send, { code: row.error_code ?? null, message: row.error_message ?? null })
      }
    } else toastInfo(message ?? tr('undo.failed'))
    return
  }
  toastFailure({ title: tr('undo.failed'), error, t: tr })
  // 请求没送到：只要还没到点，就再给一次机会。
  if (pendingSends.has(send.scheduleId) && send.dueAt > Date.now()) offerSendUndo(send)
}

function offerSendUndo(send: PendingSend): void {
  const windowMs = send.dueAt - Date.now()
  send.toastId = offerUndo({
    title: tr('compose.toast.sendScheduled', { n: Math.ceil(windowMs / 1000) }),
    windowMs,
    undo: () => send.ctx.api.email.cancelScheduledSend(send.scheduleId),
    onUndone: () => settleUndone(send),
    onUndoError: (error) => onUndoFailed(send, error),
    undoneTitle: false
  })
}

async function pollResult(send: PendingSend, left: number): Promise<void> {
  const row = await send.ctx.api.email.getScheduledSend(send.scheduleId).catch(() => null)
  if (!pendingSends.has(send.scheduleId)) return
  if (row?.status === 'sent') settleSent(send)
  else if (row?.status === 'failed') {
    settleFailed(send, { code: row.error_code, message: row.error_message })
  } else if (row?.status === 'cancelled') {
    // 撤回成功了，只是当时没收到答复。
    settleUndone(send)
  } else if (left > 1) {
    send.timer = setTimeout(() => void pollResult(send, left - 1), POLL_MS)
  } else {
    // 一直查不到：不再让草稿消失着。结果事件晚到时仍按它处理。
    showDraftAgain(send)
  }
}

export function trackScheduledSend(scheduled: ScheduledSend, sent: SentCompose): void {
  const windowMs = SEND_UNDO_SECONDS * 1000
  const send: PendingSend = {
    ...sent,
    scheduleId: scheduled.schedule_id,
    dueAt: Date.now() + windowMs,
    toastId: null,
    timer: null
  }
  pendingSends.set(send.scheduleId, send)
  if (send.draftRowId !== null) setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [send.draftRowId], true)
  send.timer = setTimeout(() => {
    closeToast(send)
    send.timer = setTimeout(() => void pollResult(send, MAX_POLLS), POLL_MS)
  }, windowMs)
  offerSendUndo(send)
}

/** useEventBridge 收到发送结果事件时调用。 */
export function handleScheduledSendEvent(ev: SseEvent): void {
  const { schedule_id, error_code, error_message } = ev.data as {
    schedule_id?: string
    error_code?: string | null
    error_message?: string | null
  }
  const send = schedule_id === undefined ? undefined : pendingSends.get(schedule_id)
  if (ev.event_type === 'email.send.completed') {
    if (send) settleSent(send)
    return
  }
  const error = { code: error_code ?? null, message: error_message ?? null }
  if (send) settleFailed(send, error)
  else if (!tabsInert()) {
    // 不是本窗口发的（发出它的窗口可能已经关了），由主窗口报告一次。
    toastFailure(describeSendFailure(error))
  }
}

/** Test escape. */
export function __resetPendingSends(): void {
  for (const send of pendingSends.values()) {
    if (send.timer !== null) clearTimeout(send.timer)
    showDraftAgain(send)
  }
  pendingSends.clear()
}
