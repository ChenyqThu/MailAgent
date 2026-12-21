// 撤销发送。点「发送」后邮件在后台排队 10 秒，到点由后台发出；这里管前端这一侧：
//   · 提示「10 秒后发出」和「撤销」，撤销 = 撤回排队，再把内容放回撰写窗口；
//   · 到点就收掉这条提示。悬停会让提示暂停计时，后台不会跟着等；
//   · 结果从 email.send.completed / failed 事件得知，事件没到时自己去查；
//   · 发送失败时可以重新打开。
// 按规则或「本任务内」授权放行的信排队更久（放行窗口）：提示上的秒数和「撤销」按那一行实际
// 到点的时刻算。
// 排上队的信连同内容按排队 id 记在 localStorage 里，发出、撤回后放回撰写窗口、或失败后被重新
// 打开时才清掉。发出它的窗口关了、应用退出过都不丢：主窗口收到失败事件、或启动和事件流重新
// 连上时向后台核对出失败，照样提示并能重新打开；核对出已经发出的只清掉记录。

import type { ComposeDraftOpts, ScheduledSend, SseEvent } from '@shared/api/types'
import type { DraftSnapshot } from '@shared/state/tab-workspace'
import { offerUndo, setDeferredHidden } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { SEND_UNDO_SECONDS } from '@shared/lib/outbound'
import { toastFailure } from '@shared/lib/toastFailure'
import {
  composePlaceKey,
  createNewSlotKey,
  writeRecoverySlot,
  type ComposePlace
} from '@shared/state/compose-recovery'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import { tabsInert } from '@shared/state/tab-workspace-bridge'
import { toastInfo, toastSuccess, useToastStore } from '@shared/state/toast'

import { composeSubmitErrorDetail } from './composeErrorText'
import { outboundTitle } from './outboundTitle'
import { readComposeTabDraft, type ComposeTabDraft } from './composeTabDraft'
import { EMAIL_DRAFT_HIDE_SCOPE, putBackCompose, refreshDraftLists } from './draftActions'
import { tr, type ComposeContext } from './reopenCompose'
import { noteUnsentSend } from './unsentSends'

export { SEND_UNDO_SECONDS }

const POLL_MS = 5_000
const MAX_POLLS = 24
/** 后台先报告发出、再删源草稿：等这么久再放开，草稿行才不会闪回列表。 */
const DRAFT_CLEANUP_MS = 10_000

export interface SentCompose {
  place: ComposePlace
  /** 发出时的完整内容，撤销或失败后原样放回。 */
  snapshot: ComposeTabDraft
  /** 发出的请求体；放不回撰写窗口时用它存成草稿。本机存不下时为 null。 */
  payload: ComposeDraftOpts | null
  /** 这封信来自哪封草稿：排队期间不显示、不能编辑，发出后由后台删除。 */
  draftRowId: number | null
  ctx: ComposeContext
}

interface PendingSend extends SentCompose {
  scheduleId: string
  dueAt: number
  toastId: number | null
  /** 等撤销窗口结束或下一次查询。null = 不再查了，只等结果事件。 */
  timer: ReturnType<typeof setTimeout> | null
  /** 内容记进了 localStorage。没记进去（配额满）时只有这里这一份。 */
  stored: boolean
  /** 不是本窗口这次发出的，是从记录里接过来的：发出后不再报告一遍。 */
  adopted: boolean
}

const pendingSends = new Map<string, PendingSend>()

// ── 本机记录 ─────────────────────────────────────────────────────────────

const STORAGE_PREFIX = 'mailagent.pendingSend.v1:'

type StoredSend = Omit<SentCompose, 'ctx'>

function storeSend(
  scheduleId: string,
  { place, snapshot, payload, draftRowId }: SentCompose
): boolean {
  // 请求体里还有一份正文和引用，存不下时先舍掉它：只是放不回撰写窗口时没法另存成草稿。
  for (const record of [
    { place, snapshot, payload, draftRowId },
    { place, snapshot, payload: null, draftRowId }
  ]) {
    try {
      localStorage.setItem(STORAGE_PREFIX + scheduleId, JSON.stringify(record))
      return true
    } catch {
      // 配额满或存储不可用。
    }
  }
  console.warn('[pending-sends] 排队的信没能记进本机存储', scheduleId)
  return false
}

function readStoredSend(scheduleId: string): StoredSend | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + scheduleId)
    if (raw === null) return null
    const record = JSON.parse(raw) as Partial<Record<keyof StoredSend, unknown>>
    const snapshot = readComposeTabDraft(record.snapshot as DraftSnapshot | undefined)
    const place = record.place as Partial<ComposePlace> | undefined
    if (
      snapshot === null ||
      typeof place?.internalId !== 'number' ||
      place.mode !== snapshot.mode
    ) {
      return null
    }
    return {
      place: { mode: snapshot.mode, internalId: place.internalId },
      snapshot,
      payload:
        typeof record.payload === 'object' ? (record.payload as ComposeDraftOpts | null) : null,
      draftRowId: typeof record.draftRowId === 'number' ? record.draftRowId : null
    }
  } catch {
    return null
  }
}

function storedSendIds(): string[] {
  const ids: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(STORAGE_PREFIX)) ids.push(key.slice(STORAGE_PREFIX.length))
    }
  } catch {
    // 存储不可用时本来就没写进去。
  }
  return ids
}

function dropStoredSend(scheduleId: string): void {
  try {
    localStorage.removeItem(STORAGE_PREFIX + scheduleId)
  } catch {
    // 存储不可用时本来就没写进去。
  }
}

/**
 * 要把内容放回去之前先取走记录。返回 false = 记录已经被别的窗口取走（那边已经放回或重新
 * 打开了），这里不能再放一份。
 */
function claimStoredSend(send: PendingSend): boolean {
  if (!send.stored) return true
  if (readStoredSend(send.scheduleId) === null) return false
  dropStoredSend(send.scheduleId)
  return true
}

// 失败提示：排队 id → 提示 id。别的窗口取走了记录，这里的提示跟着收掉。
const failureToasts = new Map<string, number>()

function onStorage(event: StorageEvent): void {
  if (event.newValue !== null || !event.key?.startsWith(STORAGE_PREFIX)) return
  const scheduleId = event.key.slice(STORAGE_PREFIX.length)
  const toastId = failureToasts.get(scheduleId)
  if (toastId === undefined) return
  failureToasts.delete(scheduleId)
  useToastStore.getState().dismiss(toastId)
}

let listeningForClaims = false

function watchClaim(scheduleId: string, toastId: number): void {
  failureToasts.set(scheduleId, toastId)
  if (listeningForClaims) return
  listeningForClaims = true
  window.addEventListener('storage', onStorage)
}

// ── 结果 ─────────────────────────────────────────────────────────────────

function closeToast(send: PendingSend): void {
  if (send.toastId !== null) useToastStore.getState().dismiss(send.toastId)
  send.toastId = null
}

/** 本窗口已经有了结果的信。查询和事件都会报告结果，后到的那个不再处理。 */
const settledIds = new Set<string>()

function settle(send: PendingSend): void {
  settledIds.add(send.scheduleId)
  pendingSends.delete(send.scheduleId)
  if (send.timer !== null) clearTimeout(send.timer)
  closeToast(send)
}

function showDraftAgain(send: PendingSend): void {
  if (send.draftRowId !== null) setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [send.draftRowId], false)
}

function settleSent(send: PendingSend): void {
  settle(send)
  dropStoredSend(send.scheduleId)
  if (!send.adopted) toastSuccess(outboundTitle(send.snapshot, 'sent', tr))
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

/** `snapshot`：本机记着这封的内容时传进来，标题写明主题和收件人。 */
function describeSendFailure(
  { code, message }: SendError,
  snapshot?: ComposeTabDraft
): Parameters<typeof toastFailure>[0] {
  const unknown = code === RESULT_UNKNOWN
  const error = { code: code ?? undefined, message: message ?? '' }
  return {
    title: snapshot
      ? outboundTitle(snapshot, unknown ? 'unknown' : 'failed', tr)
      : tr(unknown ? 'compose.toast.sendResultUnknown' : 'compose.toast.sendNotSent'),
    error,
    t: tr,
    detail: unknown ? null : composeSubmitErrorDetail(error, tr)
  }
}

function settleFailed(send: PendingSend, error: SendError): void {
  settle(send)
  showDraftAgain(send)
  const snapshot: ComposeTabDraft = {
    ...send.snapshot,
    dirty: true,
    ...(error.code === RESULT_UNKNOWN ? { sendUnknown: true } : {})
  }
  // 提示可能没人看到就关了应用。内容在本机记录里，下次启动还会提示；只有记录没写进去时
  // 才放进恢复槽。两处都放的话，从恢复槽接着写发出去之后，提示还能再打开一份。
  let slotKey: string | undefined
  if (!send.stored) {
    slotKey = send.place.mode === 'new' ? createNewSlotKey() : composePlaceKey(send.place)
    writeRecoverySlot(slotKey, snapshot)
  }
  const failure = describeSendFailure(error, send.snapshot)
  const reason =
    failure.detail === null ? null : (failure.detail ?? describeError(failure.error, tr).message)
  const toastId = toastFailure({
    ...failure,
    detail: reason
      ? tr('compose.toast.sendFailedKeptWith', { reason })
      : tr('compose.toast.sendFailedKept'),
    action: {
      label: tr('compose.toast.reopen'),
      onClick: () => {
        failureToasts.delete(send.scheduleId)
        if (claimStoredSend(send)) putBackCompose({ ...send, snapshot, slotKey })
      }
    },
    // 关闭在点「重新打开」的处理之前通知，等它跑完再看这封是不是已经放回去了。
    onClose: () => queueMicrotask(() => keepAfterClose(send, snapshot))
  })
  if (send.stored) watchClaim(send.scheduleId, toastId)
}

/**
 * 失败提示关掉了（点 ×、被别的提示挤掉、点了「复制详情」），内容却没重新打开：放进本地恢复槽，
 * 在同一处再写信时接着写（写新邮件就是下一次「写邮件」），写邮件入口旁也留个标记。本机记录随之取走，
 * 免得下次启动再提示一份。
 */
function keepAfterClose(send: PendingSend, snapshot: ComposeTabDraft): void {
  // 已经重新打开，或别的窗口取走了记录。
  if (!failureToasts.has(send.scheduleId)) return
  failureToasts.delete(send.scheduleId)
  if (!claimStoredSend(send)) return
  const slotKey = send.place.mode === 'new' ? createNewSlotKey() : composePlaceKey(send.place)
  writeRecoverySlot(slotKey, snapshot)
  // 提示没了，用户可能以为信已经发出：写邮件入口旁留个标记。
  noteUnsentSend({ slotKey, place: send.place, snapshot, ctx: send.ctx })
}

function settleUndone(send: PendingSend): void {
  // 撤回的答复来得晚时，可能已经由查询结果处理过一次。
  if (!pendingSends.has(send.scheduleId)) return
  settle(send)
  showDraftAgain(send)
  if (claimStoredSend(send)) putBackCompose(send, tr('compose.toast.sendUndone'))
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
    title: outboundTitle(send.snapshot, 'queued', tr, Math.ceil(windowMs / 1000)),
    windowMs,
    undo: () => send.ctx.api.email.cancelScheduledSend(send.scheduleId),
    onUndone: () => settleUndone(send),
    onUndoError: (error) => onUndoFailed(send, error),
    undoneTitle: false
  })
}

async function pollResult(send: PendingSend, left: number): Promise<void> {
  let row: ScheduledSend | null = null
  let gone = false
  try {
    row = await send.ctx.api.email.getScheduledSend(send.scheduleId)
  } catch (error) {
    gone = (error as { code?: string } | null)?.code === 'E_NOT_FOUND'
  }
  if (!pendingSends.has(send.scheduleId)) return
  if (gone) {
    // 后台没有这一行（例如结束超过 30 天被清掉了）：结果无从得知，不能再提示重新打开。
    settle(send)
    showDraftAgain(send)
    dropStoredSend(send.scheduleId)
  } else if (row?.status === 'sent') settleSent(send)
  else if (row?.status === 'failed') {
    settleFailed(send, { code: row.error_code, message: row.error_message })
  } else if (row?.status === 'cancelled') {
    // 撤回成功了，只是当时没收到答复。
    settleUndone(send)
  } else if (left > 1) {
    send.timer = setTimeout(() => void pollResult(send, left - 1), POLL_MS)
  } else {
    // 一直查不到：不再让草稿消失着。结果事件晚到时仍按它处理，事件流重新连上时再查。
    send.timer = null
    showDraftAgain(send)
  }
}

/**
 * `releasedDueAt`：这封是按规则或「本任务内」授权放行的，传它实际到点的时刻。放行窗口由后台
 * 定（30 到 300 秒），提示和撤销入口跟着它走；不传就是人批准的发送，固定 10 秒。
 */
export function trackScheduledSend(
  scheduled: ScheduledSend,
  sent: SentCompose,
  releasedDueAt?: number
): void {
  // AI 代发的卡片重新挂载时会再报一次同一封。
  if (pendingSends.has(scheduled.schedule_id) || settledIds.has(scheduled.schedule_id)) return
  const windowMs =
    releasedDueAt === undefined ? SEND_UNDO_SECONDS * 1000 : releasedDueAt - Date.now()
  const send: PendingSend = {
    ...sent,
    scheduleId: scheduled.schedule_id,
    dueAt: Date.now() + windowMs,
    toastId: null,
    timer: null,
    stored: storeSend(scheduled.schedule_id, sent),
    adopted: false
  }
  pendingSends.set(send.scheduleId, send)
  if (send.draftRowId !== null) setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [send.draftRowId], true)
  send.timer = setTimeout(() => {
    closeToast(send)
    send.timer = setTimeout(() => void pollResult(send, MAX_POLLS), POLL_MS)
  }, windowMs)
  // 被放行的信登记时可能已经到点：不再给撤销，上面的计时照常去查结果。
  if (windowMs > 0) offerSendUndo(send)
}

/** 撤回一封还在撤销窗口里的信，和点提示里的「撤销」相同。窗口已过、或不是本窗口排的，返回 false。 */
export function undoScheduledSend(scheduleId: string): boolean {
  const send = pendingSends.get(scheduleId)
  if (send === undefined || send.dueAt <= Date.now()) return false
  // 提示可能已经被手动关掉了。
  const { items, runAction } = useToastStore.getState()
  if (send.toastId === null || !items.some((item) => item.id === send.toastId)) offerSendUndo(send)
  if (send.toastId !== null) runAction(send.toastId)
  return true
}

// ── 主窗口接手别处排的信 ─────────────────────────────────────────────────

/** 主窗口的上下文。只有主窗口登记，别的窗口为 null。 */
let host: ComposeContext | null = null
let checkedAtStartup = false

function adopt(scheduleId: string, stored: StoredSend, ctx: ComposeContext): PendingSend {
  const send: PendingSend = {
    ...stored,
    ctx,
    scheduleId,
    dueAt: 0,
    toastId: null,
    timer: null,
    stored: true,
    adopted: true
  }
  pendingSends.set(scheduleId, send)
  return send
}

/** 向后台核对本机记着、本窗口却没在查的信：上次运行留下的、别的窗口排的、查询次数用完的。 */
function checkStoredSends(ctx: ComposeContext): void {
  // 经 timer 排进去：查询在途时 timer 不为 null，再次核对不会多出一路查询。
  const check = (send: PendingSend): void => {
    send.timer = setTimeout(() => void pollResult(send, MAX_POLLS), 0)
  }
  for (const scheduleId of storedSendIds()) {
    if (settledIds.has(scheduleId)) continue
    const tracked = pendingSends.get(scheduleId)
    if (tracked !== undefined) {
      if (tracked.timer === null) check(tracked)
      continue
    }
    const stored = readStoredSend(scheduleId)
    // 形状不对（旧版本或被改坏）：放不回去，留着只会每次都核对一遍。
    if (stored === null) dropStoredSend(scheduleId)
    else check(adopt(scheduleId, stored, ctx))
  }
}

/**
 * 主窗口挂载时调用（写新邮件浮窗只挂在主窗口）。之后别的窗口排的信失败了由这里提示；第一次
 * 调用时还逐封向后台核对上次运行留下、还没有结果的信。返回撤销登记的函数。
 */
export function hostPendingSends(ctx: ComposeContext): () => void {
  host = ctx
  if (!checkedAtStartup) {
    checkedAtStartup = true
    checkStoredSends(ctx)
  }
  // 事件流断开期间的结果后台不会补发，重新连上后再核对一遍。
  const unsubscribe = useEventsStatusStore.subscribe(({ status }, prev) => {
    if (status.state === 'connected' && prev.status.state !== 'connected') checkStoredSends(ctx)
  })
  return () => {
    unsubscribe()
    if (host === ctx) host = null
  }
}

/** 后台撤回了一封按规则或授权放行、还在排队的信（人点撤销不发这个事件）：收掉待发提示，说明原因。 */
function settleSystemCancelled(scheduleId: string | undefined, reason: unknown): void {
  const send = scheduleId === undefined ? undefined : pendingSends.get(scheduleId)
  if (send) {
    settle(send)
    showDraftAgain(send)
    dropStoredSend(send.scheduleId)
  } else if (scheduleId !== undefined) {
    settledIds.add(scheduleId)
    dropStoredSend(scheduleId)
  }
  if (tabsInert()) return
  const known = ['rule_revoked', 'grant_revoked', 'restart', 'app_quit', 'stale']
  toastInfo(
    tr('chat.standingRules.cancelledToast', {
      reason: known.includes(reason as string)
        ? tr(`chat.standingRules.cancelReason.${reason as string}`)
        : tr('chat.standingRules.cancelReason.unknown')
    })
  )
}

/** useEventBridge 收到发送结果事件时调用。 */
export function handleScheduledSendEvent(ev: SseEvent): void {
  const { schedule_id, error_code, error_message } = ev.data as {
    schedule_id?: string
    error_code?: string | null
    error_message?: string | null
  }
  // 结果已经由查询得知、处理过了。
  if (schedule_id !== undefined && settledIds.has(schedule_id)) return
  if (ev.event_type === 'email.send.cancelled') {
    settleSystemCancelled(schedule_id, (ev.data as { cancel_reason?: unknown }).cancel_reason)
    return
  }
  let send = schedule_id === undefined ? undefined : pendingSends.get(schedule_id)
  if (send === undefined && schedule_id !== undefined && host !== null) {
    // 发出它的窗口已经关了：内容在本机记录里，由主窗口接手。
    const stored = readStoredSend(schedule_id)
    if (stored !== null) send = adopt(schedule_id, stored, host)
  }
  if (ev.event_type === 'email.send.completed') {
    if (send) settleSent(send)
    else if (schedule_id !== undefined) dropStoredSend(schedule_id)
    return
  }
  const error = { code: error_code ?? null, message: error_message ?? null }
  if (send) settleFailed(send, error)
  else if (!tabsInert()) {
    // 本机没有这封的记录（没存下来，或不是在这台电脑上排的）：没法重新打开，只报告一次。
    toastFailure(describeSendFailure(error))
  }
}

/** Test escape：发出它的窗口关了。本窗口跟踪的信全部丢掉，本机记录和主窗口登记不动。 */
export function __forgetOwnSends(): void {
  for (const send of pendingSends.values()) {
    if (send.timer !== null) clearTimeout(send.timer)
    showDraftAgain(send)
  }
  pendingSends.clear()
  settledIds.clear()
  failureToasts.clear()
}

/** Test escape。`keepStored`：本机记录留着，相当于退出后重新打开应用。 */
export function __resetPendingSends({ keepStored = false }: { keepStored?: boolean } = {}): void {
  __forgetOwnSends()
  host = null
  checkedAtStartup = false
  if (!keepStored) for (const scheduleId of storedSendIds()) dropStoredSend(scheduleId)
}
