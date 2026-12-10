// 撤销原语。全应用的「撤销」只有这两种模式，按后端有没有反向接口来选：
//
//   · deferCommit —— 延迟提交。后端没有反向接口时用（删除对话、草稿、服务商、Agent、标签、
//     资料，回复会议邀请）。界面先生效，撤销窗口结束才真正写入；撤销 = 请求从未发出。
//   · offerUndo —— 可逆写回。后端有反向接口时用（事项的 undo descriptor、信号「重新打开」、
//     联系人「拆分合并」、把邮件移回原文件夹、撤回排队中的邮件）。写入已经发生，撤销 =
//     调反向接口。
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

import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'

import { describeError } from './describeError'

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

export interface DeferredCommitHandle {
  /** 不等窗口结束，立即提交；返回的 Promise 在写入结束（成功或失败）后 resolve。已经提交过
   *  则不会重复提交，撤销过则无操作。 */
  commitNow(): Promise<void>
  /** 撤销，等同用户点「撤销」。已经提交或撤销过则无操作。 */
  undo(): void
}

/** 还在撤销窗口里、或请求还没结束的延迟提交，以及各自隐藏着的条目。 */
const pending = new Map<DeferredCommitHandle, DeferCommitOptions['hide']>()

/**
 * 延迟提交：界面先生效，撤销窗口结束才真正写入。
 *
 *   deferCommit({
 *     title: t('agentView.deleted', { title }),
 *     hide: { scope: 'chat-session', ids: [id] },
 *     commit: async () => {
 *       await api.chat.deleteSession(id)
 *       await queryClient.invalidateQueries({ queryKey })
 *     },
 *     undo: () => openChatTab(id, title),
 *     onError: (err) => toastError(t('agentView.deleteFailed'), describeError(err, t).message)
 *   })
 */
export function deferCommit(opts: DeferCommitOptions): DeferredCommitHandle {
  const { hide } = opts
  const unhide = (): void => {
    if (hide) setDeferredHidden(hide.scope, hide.ids, false)
  }
  const fail = (err: unknown): void => {
    unhide()
    if (opts.onError) opts.onError(err)
    else toastError(describeError(err, tr).message)
  }

  let settled = false
  let finished = Promise.resolve()
  let toastId: number | null = null
  const dismissToast = (): void => {
    if (toastId !== null) useToastStore.getState().dismiss(toastId)
  }
  const handle: DeferredCommitHandle = {
    commitNow() {
      if (!settled) {
        settled = true
        dismissToast()
        finished = new Promise((resolve) => resolve(opts.commit()))
          // 推到下一个宏任务再放开：react-query 也是到那时才把重拉的结果通知给组件，早一步
          // 放开，行会用旧数据闪回一帧。
          .then(() => void setTimeout(unhide, 0), fail)
          .finally(() => void pending.delete(handle))
      }
      return finished
    },
    undo() {
      if (settled) return
      settled = true
      pending.delete(handle)
      dismissToast()
      unhide()
      opts.undo?.()
      if (opts.undoneTitle !== false) toastSuccess(opts.undoneTitle ?? tr('undo.done'))
    }
  }

  if (hide) setDeferredHidden(hide.scope, hide.ids, true)
  pending.set(handle, hide)
  toastId = useToastStore.getState().push({
    variant: 'success',
    title: opts.title,
    detail: opts.detail,
    ttlMs: opts.windowMs ?? UNDO_WINDOW_MS,
    action: { kind: 'undo', label: tr('common.undo'), onClick: handle.undo },
    // 「撤销」之外的任何离场方式都算用户接受了这次操作。
    onClose: (reason) => {
      if (reason !== 'action') void handle.commitNow()
    }
  })
  return handle
}

/** 立即提交所有还在撤销窗口里的延迟提交，按发起的先后顺序。关窗、刷新时由
 *  `useFlushOnUnload` 调用。 */
export function flushDeferredCommits(): void {
  for (const handle of [...pending.keys()]) void handle.commitNow()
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
 * 可逆写回：写入已经成功，给一个「撤销」按钮，撤销 = 调反向接口。在写入成功之后调用。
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
  const runUndo = (): void => {
    new Promise((resolve) => resolve(opts.undo())).then(
      () => {
        opts.onUndone?.()
        if (opts.undoneTitle !== false) toastSuccess(opts.undoneTitle ?? tr('undo.done'))
      },
      (err: unknown) => {
        if (opts.onUndoError) opts.onUndoError(err)
        else toastError(tr('undo.failed'), describeError(err, tr).message)
      }
    )
  }
  return useToastStore.getState().push({
    variant: 'success',
    title: opts.title,
    detail: opts.detail,
    ttlMs: opts.windowMs ?? UNDO_WINDOW_MS,
    action: { kind: 'undo', label: tr('common.undo'), onClick: runUndo }
  })
}

/** Test escape — 丢掉所有待提交项（不执行）并清空隐藏表。 */
export function __resetDeferredCommits(): void {
  pending.clear()
  useHiddenStore.setState({ byScope: {} })
}
