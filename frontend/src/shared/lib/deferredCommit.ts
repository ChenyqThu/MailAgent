// 撤销原语。入口是 `runUndoable`：界面先生效，撤销提示在同一刻推出，然后才轮到请求。全应用
// 的「撤销」只有两种模式，按后端有没有反向接口来选：
//
//   · defer —— 延迟提交。后端没有反向接口时用（删除对话、草稿、服务商、Agent、标签、资料，
//     回复会议邀请）。撤销窗口结束才真正写入；撤销 = 请求从未发出。
//   · reverse —— 可逆写回。后端有反向接口时用（事项的 undo descriptor、信号「重新打开」、
//     联系人「拆分合并」、把邮件移回原文件夹、撤回排队中的邮件）。请求立刻发出，撤销 =
//     调反向接口。
//
// `deferCommit`（defer）和 `offerUndo`（reverse，写入成功之后才调用）是它的两个旧入口，参数
// 形状不同，行为一致。
//
// 两种模式共用右上角的提示（ToastContainer）：默认窗口 8 秒，悬停或键盘聚焦时暂停计时，
// ⌘Z 撤销最新的一条（焦点在输入框里时让给文字撤销）。
//
// 提示离开屏幕的方式决定延迟提交的去向：
//   · 到期、点 ×、被后来的提示挤掉、关窗或刷新（App 根部 useFlushOnUnload） → 立即提交；
//   · 点「撤销」或按 ⌘Z → 不提交；
//   · 崩溃或强退 → 不提交，数据保住。
// 可逆写回的提示被挤掉或关掉，只是失去「撤销」按钮。

import i18next, { type TFunction } from 'i18next'
import { create } from 'zustand'

import { toastSuccess, useToastStore } from '@shared/state/toast'

import { describeError } from './describeError'
import { toastFailure } from './toastFailure'

/** 撤销窗口的默认时长。撤销发送按产品决定是 10 秒，由调用方传 `windowMs`。 */
export const UNDO_WINDOW_MS = 8_000

// 引 i18next 单例而不是 `@shared/i18n`：后者顶层拉 react-i18next，会把 mock 了它的测试带崩
// （同 tab-workspace-bridge）。没初始化的裸单元测试环境退回 key 原文。
const tr = ((key: string, opts?: Record<string, unknown>) =>
  i18next.isInitialized ? i18next.t(key, opts) : key) as TFunction

// ── 乐观隐藏 ─────────────────────────────────────────────────────────────

interface HiddenState {
  byScope: Readonly<Record<string, ReadonlySet<string>>>
}

const NONE: ReadonlySet<string> = new Set()
const useHiddenStore = create<HiddenState>(() => ({ byScope: {} }))

/**
 * 直接隐藏或放回条目，不经过延迟提交。给「写入由后台稍后完成」的场合用：排队发送的草稿
 * 要一直隐藏到后台发完。普通的延迟提交用 `deferCommit` 的 `hide`，不要调这个。
 */
export function setDeferredHidden(
  scope: string,
  ids: ReadonlyArray<string | number>,
  hidden: boolean
): void {
  useHiddenStore.setState((s) => {
    const next = new Set(s.byScope[scope])
    for (const id of ids) {
      if (hidden) next.add(String(id))
      else next.delete(String(id))
    }
    return { byScope: { ...s.byScope, [scope]: next } }
  })
}

/**
 * 某个范围里正被延迟提交隐藏着的条目 id（统一成字符串）。列表渲染前按它过滤：
 *
 *   const hidden = useDeferredHidden('chat-session')
 *   const rows = sessions.filter((s) => !hidden.has(String(s.id)))
 *
 * 不要只靠 setQueryData 把行摘掉：撤销窗口内任何一次重拉都会让它重新出现。
 */
export function useDeferredHidden(scope: string): ReadonlySet<string> {
  return useHiddenStore((s) => s.byScope[scope] ?? NONE)
}

/** `useDeferredHidden` 的非 hook 版本，给事件处理函数和测试用。 */
export function isDeferredHidden(scope: string, id: string | number): boolean {
  return useHiddenStore.getState().byScope[scope]?.has(String(id)) ?? false
}

// ── 统一入口 ─────────────────────────────────────────────────────────────

export interface DeferredCommitHandle {
  /** 不等窗口结束，立即提交；返回的 Promise 在写入结束（成功或失败）后 resolve。已经提交过
   *  则不会重复提交，撤销过则无操作。 */
  commitNow(): Promise<void>
  /** 撤销，等同用户点「撤销」。已经提交或撤销过则无操作。 */
  undo(): void
}

export interface UndoableHandle extends DeferredCommitHandle {
  /** 撤销提示的 id（需要提前收掉时用 `useToastStore.getState().dismiss(id)`）。 */
  toastId: number
  /** 写入结束（成功或失败）或撤销完成后 resolve，不会 reject。reverse 模式下，写入结束之后
   *  才点的撤销不在其内。 */
  settled: Promise<void>
}

export interface RevertContext<T> {
  /** 'undo'：用户点了「撤销」或按了 ⌘Z。'failed'：defer 模式下 commit 失败，这次操作等于
   *  没发生，界面要恢复原状。 */
  reason: 'undo' | 'failed'
  /** reverse 模式下 commit 的返回值（反向接口常要用的操作 id、本批 id）。 */
  result?: T
}

interface UndoableCommon {
  /** 提示标题，必须写明对象：「已{动作}「{对象}」」，例如「已删除对话「周报」」。批量操作写
   *  数量和单位（「已忽略 12 条建议」）。 */
  label: string
  /** 提示第二行（可选）。 */
  detail?: string
  /** 让界面立刻生效（改本地状态、乐观改缓存）。同步执行，先于提示。只是把行从列表里拿掉时
   *  用 `hide` 就够，不必写。 */
  apply?: () => void
  /** 写入结束前从列表里隐藏的条目，列表侧用 `useDeferredHidden(scope)` 过滤。撤销或写入失败
   *  时自动放回。 */
  hide?: { scope: string; ids: ReadonlyArray<string | number> }
  /** 撤销窗口，默认 `UNDO_WINDOW_MS`（8 秒）。 */
  windowMs?: number
  /** commit 失败时调用，`hide` 的条目已自动放回。不传则弹统一的失败提示（带「复制详情」）；
   *  自己写时用 `toastFailure`，标题写清哪个动作没成功。 */
  onError?: (err: unknown) => void
  /** 用户撤销时 revert 失败。不传则提示「没能撤销」加原因。 */
  onRevertError?: (err: unknown) => void
  /** 撤销成功后的提示，默认「已撤销」；传 false 不提示（调用方自己提示时用）。 */
  undoneTitle?: string | false
}

export type RunUndoableOptions<T = unknown> = UndoableCommon &
  (
    | {
        mode: 'defer'
        /**
         * 真正的写入。窗口结束、提示被关掉或挤掉、关窗时调用，只调用一次，且同步发起（关窗时
         * 浏览器不会等异步准备）。返回 Promise 时：结束前 `hide` 的条目保持隐藏，所以要等到
         * 列表数据里已经没有这一项再 resolve（`await api.delete(id)` 之后
         * `await queryClient.invalidateQueries(...)`）。
         */
        commit: () => T | Promise<T>
        /** 把界面恢复原状（撤掉 apply 的改动、重新打开标签、恢复选中）。用户撤销和 commit
         *  失败时都会调用，看 `reason` 区分。不要在这里调后端。 */
        revert?: (ctx: RevertContext<T>) => void | Promise<unknown>
      }
    | {
        mode: 'reverse'
        /** 写入，在提示推出之后立刻调用。只改本地草稿、或写入已经在别处完成时不传。带了
         *  `hide` 时同 defer：结束后条目就放回，所以要等列表数据里已经没有这一项再 resolve。
         *  失败走 `onError`，apply 改过的界面也要在那里恢复（这时不调 revert）。 */
        commit?: () => T | Promise<T>
        /** 调反向接口（`result` 是 commit 的返回值），并恢复界面。只在用户撤销时调用；写入
         *  还没结束就点了撤销的，等它结束再调。返回 Promise 时等它结束再报结果。 */
        revert: (ctx: RevertContext<T>) => void | Promise<unknown>
      }
  )

/** 还在撤销窗口里、或请求还没结束的写入，以及各自隐藏着的条目。 */
const pending = new Map<DeferredCommitHandle, UndoableCommon['hide']>()

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null | undefined)?.then === 'function'
}

/**
 * 可撤销操作的统一入口：apply 同步执行，撤销提示同步推出，然后才轮到请求。
 *
 *   // 后端没有反向接口：窗口结束才写入，撤销 = 请求从未发出
 *   runUndoable({
 *     mode: 'defer',
 *     label: t('agentView.deleted', { title }),
 *     hide: { scope: CHAT_SESSION_HIDE_SCOPE, ids: [id] },
 *     commit: async () => {
 *       await api.chat.deleteSession(id)
 *       await queryClient.invalidateQueries({ queryKey })
 *     },
 *     revert: ({ reason }) => reason === 'undo' && openChatTab(id, title),
 *     onError: (error) => toastFailure({ title: t('agentView.deleteFailed'), error, t })
 *   })
 *
 *   // 后端有反向接口：立刻写入，撤销 = 调反向接口
 *   runUndoable({
 *     mode: 'reverse',
 *     label: t('contacts.suggestions.ignored', { count: ids.length }),
 *     hide: { scope: SUGGESTION_HIDE_SCOPE, ids },
 *     commit: async () => {
 *       const result = await api.contacts.bulkIgnore(ids)
 *       await queryClient.invalidateQueries({ queryKey })
 *       return result
 *     },
 *     revert: async ({ result }) => {
 *       await api.contacts.bulkReopen(result?.ignored_ids ?? [])
 *       await queryClient.invalidateQueries({ queryKey })
 *     }
 *   })
 *
 *   // 只改本地草稿：没有请求，撤销 = 把草稿改回去
 *   runUndoable({
 *     mode: 'reverse',
 *     label: t('agents.trigger.removed', { name }),
 *     apply: () => onChange(removeTrigger(form, index)),
 *     revert: () => onChange(insertTrigger(form, index, trigger))
 *   })
 *
 * 提示离开屏幕的方式：点「撤销」或按 ⌘Z 走 revert；到期、点 ×、被挤掉、关窗在 defer 模式下
 * 立即提交，在 reverse 模式下只是失去「撤销」按钮。
 */
export function runUndoable<T = unknown>(opts: RunUndoableOptions<T>): UndoableHandle {
  const { hide, mode } = opts
  const unhide = (): void => {
    if (hide) setDeferredHidden(hide.scope, hide.ids, false)
  }
  let toastId: number | null = null
  const dismissToast = (): void => {
    if (toastId !== null) useToastStore.getState().dismiss(toastId)
  }

  /** 用户撤销：调 revert，结束后报结果。 */
  const revertForUndo = (result?: T): void | Promise<void> => {
    const done = (): void => {
      if (opts.undoneTitle !== false) toastSuccess(opts.undoneTitle ?? tr('undo.done'))
    }
    const failed = (err: unknown): void => {
      if (opts.onRevertError) opts.onRevertError(err)
      else toastFailure({ title: tr('undo.failed'), error: err, t: tr })
    }
    let out: unknown
    try {
      out = opts.revert?.(result === undefined ? { reason: 'undo' } : { reason: 'undo', result })
    } catch (err) {
      return failed(err)
    }
    if (isThenable(out)) return Promise.resolve(out).then(done, failed)
    done()
  }

  /** 写入的结局；null = 还没开始或还没结束。 */
  let outcome: { ok: true; result: T } | { ok: false } | null = null
  const committed = (result: T): void => {
    outcome = { ok: true, result }
    // 推到下一个宏任务再放开：react-query 也是到那时才把重拉的结果通知给组件，早一步
    // 放开，行会用旧数据闪回一帧。
    if (hide) setTimeout(unhide, 0)
  }
  const commitFailed = (err: unknown): void => {
    outcome = { ok: false }
    unhide()
    dismissToast()
    if (mode === 'defer') {
      new Promise((resolve) => resolve(opts.revert?.({ reason: 'failed' }))).catch(
        (revertErr: unknown) => console.error('[undo] revert after failed commit', revertErr)
      )
    }
    if (opts.onError) opts.onError(err)
    else toastFailure({ title: describeError(err, tr).message, error: err, t: tr, detail: null })
  }
  let finished = Promise.resolve()
  const startCommit = (): void => {
    finished = new Promise<T>((resolve) => resolve(opts.commit?.() as T))
      .then(committed, commitFailed)
      .finally(() => void pending.delete(handle))
  }

  let resolveSettled!: () => void
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve
  })
  /** 撤销窗口关了：用户接受了（到期、×、被挤掉、关窗），或者撤销了。 */
  let closed = false
  let undoing: void | Promise<void>
  const handle: UndoableHandle = {
    toastId: 0,
    settled,
    commitNow() {
      if (!closed) {
        closed = true
        dismissToast()
        if (mode === 'defer') {
          startCommit()
          void finished.then(resolveSettled)
        }
      }
      return finished
    },
    undo() {
      if (closed) return
      closed = true
      dismissToast()
      if (mode === 'defer') {
        pending.delete(handle)
        unhide()
        void Promise.resolve(revertForUndo()).then(resolveSettled)
        return
      }
      // 写入失败就没有东西可反向了，失败已经由 onError 报过。
      const reverse = (): void | Promise<void> =>
        outcome?.ok ? revertForUndo(outcome.result) : undefined
      undoing = outcome !== null ? reverse() : finished.then(reverse)
    }
  }

  opts.apply?.()
  if (hide) setDeferredHidden(hide.scope, hide.ids, true)
  if (mode === 'defer' || opts.commit) pending.set(handle, hide)
  toastId = useToastStore.getState().push({
    variant: 'success',
    title: opts.label,
    detail: opts.detail,
    ttlMs: opts.windowMs ?? UNDO_WINDOW_MS,
    action: { kind: 'undo', label: tr('common.undo'), onClick: handle.undo },
    // 「撤销」之外的任何离场方式都算用户接受了这次操作。
    onClose: (reason) => {
      if (reason !== 'action') void handle.commitNow()
    }
  })
  handle.toastId = toastId
  if (mode === 'reverse') {
    if (opts.commit) startCommit()
    else committed(undefined as T)
    void finished.then(() => undoing).then(resolveSettled)
  }
  return handle
}

// ── 延迟提交 ─────────────────────────────────────────────────────────────

export interface DeferCommitOptions {
  /** 提示标题：「已{动作}「{对象}」」，例如「已删除对话「周报」」。 */
  title: string
  /** 提示第二行（可选）。 */
  detail?: string
  /** 撤销窗口，默认 `UNDO_WINDOW_MS`（8 秒）。 */
  windowMs?: number
  /**
   * 真正的写入。窗口结束、提示被关掉或挤掉、关窗时调用，只调用一次，且同步发起
   * （关窗时浏览器不会等异步准备）。返回 Promise 时：结束前 `hide` 的条目保持隐藏，
   * 所以要等到列表数据里已经没有这一项再 resolve（例如 `await api.delete(id)` 之后
   * `await queryClient.invalidateQueries(...)`）；reject 走 `onError`。
   */
  commit: () => void | Promise<unknown>
  /** 用户撤销时把界面恢复原状（重新打开标签、恢复选中等）。`hide` 的条目会自动放回。 */
  undo?: () => void
  /** 提交失败时调用，`hide` 的条目已自动放回。不传则弹统一的失败提示。 */
  onError?: (err: unknown) => void
  /** 窗口内从列表里隐藏的条目，列表侧用 `useDeferredHidden(scope)` 过滤。 */
  hide?: { scope: string; ids: ReadonlyArray<string | number> }
  /** 撤销之后的提示，默认「已撤销」；传 false 不提示（调用方自己提示时用）。 */
  undoneTitle?: string | false
}

/**
 * 延迟提交：界面先生效，撤销窗口结束才真正写入。等同 `runUndoable({ mode: 'defer' })`，
 * 区别只在 `undo` 只在用户撤销时调用，提交失败时不调。
 *
 *   deferCommit({
 *     title: t('agentView.deleted', { title }),
 *     hide: { scope: 'chat-session', ids: [id] },
 *     commit: async () => {
 *       await api.chat.deleteSession(id)
 *       await queryClient.invalidateQueries({ queryKey })
 *     },
 *     undo: () => openChatTab(id, title),
 *     onError: (error) => toastFailure({ title: t('agentView.deleteFailed'), error, t })
 *   })
 */
export function deferCommit(opts: DeferCommitOptions): DeferredCommitHandle {
  return runUndoable({
    mode: 'defer',
    label: opts.title,
    detail: opts.detail,
    windowMs: opts.windowMs,
    hide: opts.hide,
    commit: opts.commit,
    revert: ({ reason }) => {
      if (reason === 'undo') opts.undo?.()
    },
    onError: opts.onError,
    undoneTitle: opts.undoneTitle
  })
}

let flushingAll = false

/** 立即提交所有还在撤销窗口里的延迟提交，按发起的先后顺序。关窗、刷新时由
 *  `useFlushOnUnload` 调用。 */
export function flushDeferredCommits(): void {
  flushingAll = true
  try {
    for (const handle of [...pending.keys()]) void handle.commitNow()
  } finally {
    flushingAll = false
  }
}

/**
 * 这次提交是不是 `flushDeferredCommits` 发起的。限流的批量提交此时要一次发出全部请求：
 * 页面随即卸载，排在后面的请求没有机会再发。只在 `commit` 的同步部分读才准。
 */
export function isFlushingAll(): boolean {
  return flushingAll
}

/**
 * 立即提交隐藏着这一条的延迟提交，并等它结束；没有这样的待提交项就立即返回。
 *
 * 条目按名字或路径识别（标签、资料库里的文件）时要用：删除之后、窗口结束之前，用户又建了
 * 一个同名的，或者把别的条目改成了这个名字。不先提交，到期的删除会把新的那个也删掉。
 *
 *   await commitDeferredFor(MATTER_TAG_HIDE_SCOPE, nextName)
 *   await api.renameTag(name, nextName)
 */
export async function commitDeferredFor(scope: string, id: string | number): Promise<void> {
  const matching = [...pending].filter(
    ([, hide]) => hide?.scope === scope && hide.ids.some((hidden) => String(hidden) === String(id))
  )
  await Promise.all(matching.map(([handle]) => handle.commitNow()))
}

// ── 可逆写回 ─────────────────────────────────────────────────────────────

export interface OfferUndoOptions {
  /** 提示标题：「已{动作}「{对象}」」。 */
  title: string
  /** 提示第二行（可选）。 */
  detail?: string
  /** 「撤销」按钮保留多久，默认 `UNDO_WINDOW_MS`（8 秒）。 */
  windowMs?: number
  /** 调反向接口。返回 Promise 时等它结束再报结果。 */
  undo: () => void | Promise<unknown>
  /** 反向接口成功后调用（刷新缓存、恢复选中等）。 */
  onUndone?: () => void
  /** 反向接口失败时调用。不传则弹统一的「没能撤销」提示。 */
  onUndoError?: (err: unknown) => void
  /** 撤销成功后的提示，默认「已撤销」；传 false 不提示。 */
  undoneTitle?: string | false
}

/**
 * 可逆写回：写入已经成功，给一个「撤销」按钮，撤销 = 调反向接口。在写入成功之后调用，等同
 * 不带 commit 的 `runUndoable({ mode: 'reverse' })`。
 *
 *   offerUndo({
 *     title: t('today.replyDismissed'),
 *     undo: () => api.today.undo(operationId),
 *     onUndone: () => queryClient.invalidateQueries({ queryKey: qk.today.all() })
 *   })
 *
 * 写入走 `useOptimisticMutation` 时，`undo` 用它的 onSuccess 给的 `undo(() => 反向接口)`：
 * 界面先恢复、结束后自动重拉，不用再写 `onUndone`。
 *
 * 返回提示的 id（需要提前收掉时用 `useToastStore.getState().dismiss(id)`）。
 */
export function offerUndo(opts: OfferUndoOptions): number {
  return runUndoable({
    mode: 'reverse',
    label: opts.title,
    detail: opts.detail,
    windowMs: opts.windowMs,
    revert: () => {
      const out = opts.undo()
      return isThenable(out) ? out.then(() => opts.onUndone?.()) : opts.onUndone?.()
    },
    onRevertError: opts.onUndoError,
    undoneTitle: opts.undoneTitle
  }).toastId
}

/** Test escape — 丢掉所有待提交项（不执行）并清空隐藏表。 */
export function __resetDeferredCommits(): void {
  pending.clear()
  useHiddenStore.setState({ byScope: {} })
}
