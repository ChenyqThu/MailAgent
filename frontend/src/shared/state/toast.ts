// Sprint 5 §2.2 — Toast store.
//
// Top-right slide-in notifications for write-op outcomes (createDraft /
// resync / llm:run / notion:updateFlag). DESIGN.md §5 component catalog
// asks for shadcn `<Toast>` (3s auto-dismiss + progress bar); we own the
// queue + dismissal in zustand so any component (EmailToolbar /
// BatchActionBar / AIChatPanel) can fire one without prop drilling.
//
// Invariants:
//   - At most `MAX_VISIBLE` toasts on screen at once. Beyond that, the
//     oldest gets demoted (dropped) to keep the corner from filling the
//     viewport.
//   - Auto-dismiss is timer-driven. `setPaused(true)` (pointer or keyboard
//     focus on the stack) freezes every timer and remembers what is left.
//   - `id` is monotonic int. Renderer keys on it.
//   - 撤销提示不直接用本 store 拼：延迟提交用 `deferCommit`、可逆写回用 `offerUndo`
//     （都在 `@shared/lib/deferredCommit`），它们负责「提示离开屏幕时该不该提交」。

import { create } from 'zustand'

export type ToastVariant = 'success' | 'error' | 'info'

/** 提示离开屏幕的原因：点了动作按钮 / 到期 / 被关掉（× 或代码调 dismiss）/
 *  超过上限被挤掉 / 整个队列被清空。 */
export type ToastCloseReason = 'action' | 'timeout' | 'dismiss' | 'evicted' | 'clear'

export interface ToastAction {
  label: string
  onClick: () => void
  /** 'undo' = 这是撤销按钮：⌘Z 触发最新的一条，按钮旁显示键位。「打开」这类
   *  普通动作不要标。 */
  kind?: 'undo'
}

export interface ToastInput {
  variant?: ToastVariant
  /** Headline string — usually `t('toolbar.draft.ok')` etc. */
  title: string
  /** Optional secondary line. Error codes / hints go here. */
  detail?: string
  /** Auto-dismiss in ms. Default 3000. 0 = sticky (user must dismiss). */
  ttlMs?: number
  /** Sprint 5 §2.2 long-task progress: 0..1 fraction. When supplied, the
   *  toast renders a progress bar; TTL is implicitly 0 (sticky) until the
   *  caller pushes a terminal `success` / `error` toast or removes this
   *  one via `dismiss(id)`. */
  progress?: number
  /** M1d — optional inline action button (e.g. mem0 auto-capture's 「撤销」).
   *  When present, the toast card renders a small text button under the
   *  title/detail; clicking it runs `onClick` then dismisses the toast.
   *  Absent (undefined) for every existing caller → no button, zero visual
   *  change. */
  action?: ToastAction
  /** 第二个动作，排在 `action` 后面、样式较弱。只在有 `action` 时显示，不要标 'undo'。 */
  secondaryAction?: ToastAction
  /** 提示离开屏幕时调用一次，并说明原因。 */
  onClose?: (reason: ToastCloseReason) => void
}

export interface Toast extends ToastInput {
  id: number
  pushedAt: number
  /** 自动消失的时刻（`Date.now()` 刻度）。不自动消失、或计时暂停时为 null。 */
  expiresAt: number | null
  /** 计时暂停时还剩多少毫秒。没暂停、或不自动消失时为 null。 */
  remainingMs: number | null
}

interface ToastStore {
  items: Toast[]
  /** 计时是否暂停（指针悬停或键盘焦点在提示上）。 */
  paused: boolean
  push(input: ToastInput): number
  /** Update progress on an in-flight long-task toast (BatchActionBar). */
  setProgress(id: number, progress: number): void
  dismiss(id: number): void
  /** 执行提示上的动作并移除提示。同一条提示只会执行一次。 */
  runAction(id: number, which?: 'action' | 'secondaryAction'): void
  /** 暂停 / 恢复全部提示的自动消失计时。暂停期间推入的提示也不计时。 */
  setPaused(paused: boolean): void
  clear(): void
}

/** Cap on simultaneously-visible toasts — beyond this the oldest gets
 *  dropped to keep the corner from filling the viewport. */
export const MAX_VISIBLE = 4
const DEFAULT_TTL_MS = 3000

let _nextId = 1
let _errorToastCount = 0
// Sprint 6 Day 1 (opus LOW carry-forward): track auto-dismiss timer ids so
// `dismiss()` can cancel a still-pending timer instead of letting the
// closure live + no-op. Stored module-side rather than on the Toast model
// so the zustand state stays a plain serializable shape — and so a Toast
// pushed by demote (over-cap drop) can have its lingering timer cleared.
const _timers = new Map<number, ReturnType<typeof setTimeout>>()

function clearTimerFor(id: number): void {
  const tid = _timers.get(id)
  if (tid !== undefined) {
    clearTimeout(tid)
    _timers.delete(id)
  }
}

function notifyClosed(toast: Toast, reason: ToastCloseReason): void {
  try {
    toast.onClose?.(reason)
  } catch (err) {
    console.error('[toast] onClose error', err)
  }
}

/** 超过上限时挤掉谁。优先级从先到后：已有的普通提示、已有的撤销提示、刚推入的这条、
 *  带动作且不会自己消失的失败提示、进度提示；同级挤最旧的。撤销提示排在普通提示后面，是为了
 *  不让一串无关提示把撤销窗口提前挤没；失败提示（如「没能发出 · 重新打开」）挤掉了用户就
 *  可能一直不知道事情没办成；进度提示代表还在跑的长任务，最后才动。 */
function pickEvictIndex(items: Toast[], newId: number): number {
  let best = 0
  let bestRank = Number.POSITIVE_INFINITY
  items.forEach((t, i) => {
    const stickyFailure = t.variant === 'error' && t.ttlMs === 0 && t.action !== undefined
    const rank =
      t.progress !== undefined
        ? 4
        : stickyFailure
          ? 3
          : t.id === newId
            ? 2
            : t.action?.kind === 'undo'
              ? 1
              : 0
    if (rank < bestRank) {
      best = i
      bestRank = rank
    }
  })
  return best
}

export const useToastStore = create<ToastStore>((set, get) => {
  function remove(id: number, reason: ToastCloseReason): Toast | undefined {
    const toast = get().items.find((t) => t.id === id)
    if (!toast) return undefined
    clearTimerFor(id)
    set((s) => ({ items: s.items.filter((t) => t.id !== id) }))
    notifyClosed(toast, reason)
    return toast
  }

  function arm(id: number, ms: number): void {
    const tid = setTimeout(() => {
      _timers.delete(id)
      // Re-check that the toast still exists — it may have been dismissed
      // or replaced by an update with progress (which makes it sticky).
      const cur = get().items.find((t) => t.id === id)
      if (cur && cur.progress === undefined) remove(id, 'timeout')
    }, ms)
    _timers.set(id, tid)
  }

  return {
    items: [],
    paused: false,
    push(input) {
      const id = _nextId++
      if (input.variant === 'error') _errorToastCount++
      const ttl = input.ttlMs ?? DEFAULT_TTL_MS
      const autoDismiss = ttl > 0 && input.progress === undefined
      const paused = get().paused
      const toast: Toast = {
        id,
        pushedAt: Date.now(),
        variant: input.variant ?? 'info',
        title: input.title,
        detail: input.detail,
        ttlMs: ttl,
        progress: input.progress,
        action: input.action,
        secondaryAction: input.secondaryAction,
        onClose: input.onClose,
        expiresAt: autoDismiss && !paused ? Date.now() + ttl : null,
        remainingMs: autoDismiss && paused ? ttl : null
      }
      const evicted: Toast[] = []
      set((s) => {
        const next = [...s.items, toast]
        while (next.length > MAX_VISIBLE) {
          const [dropped] = next.splice(pickEvictIndex(next, id), 1)
          if (dropped) evicted.push(dropped)
        }
        return { items: next }
      })
      for (const dropped of evicted) {
        clearTimerFor(dropped.id)
        notifyClosed(dropped, 'evicted')
      }
      // Arm the timer only if this toast survived the over-cap demotion above
      // (it can be dropped on push when every visible slot holds a progress
      // toast — don't arm a timer for a toast that's already gone).
      if (toast.expiresAt !== null && get().items.some((t) => t.id === id)) arm(id, ttl)
      return id
    },
    setProgress(id, progress) {
      set((s) => ({
        items: s.items.map((t) => (t.id === id ? { ...t, progress: clamp01(progress) } : t))
      }))
    },
    dismiss(id) {
      remove(id, 'dismiss')
    },
    runAction(id, which = 'action') {
      const toast = remove(id, 'action')
      const action = toast?.[which]
      if (!action) return
      try {
        action.onClick()
      } catch (err) {
        console.error('[toast] action error', err)
      }
    },
    setPaused(paused) {
      if (get().paused === paused) return
      const now = Date.now()
      set((s) => ({
        paused,
        items: s.items.map((t) => {
          if (paused) {
            if (t.expiresAt === null) return t
            clearTimerFor(t.id)
            return { ...t, expiresAt: null, remainingMs: Math.max(0, t.expiresAt - now) }
          }
          if (t.remainingMs === null) return t
          return { ...t, expiresAt: now + t.remainingMs, remainingMs: null }
        })
      }))
      if (paused) return
      for (const t of get().items) {
        if (t.expiresAt !== null && !_timers.has(t.id)) arm(t.id, t.expiresAt - now)
      }
    },
    clear() {
      const dropped = get().items
      for (const tid of _timers.values()) clearTimeout(tid)
      _timers.clear()
      set({ items: [] })
      for (const toast of dropped) notifyClosed(toast, 'clear')
    }
  }
})

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0
  if (n < 0) return 0
  if (n > 1) return 1
  return n
}

// Convenience helpers — direct store calls leak the imperative shape into
// components; these read better at the call site.
export function toastSuccess(title: string, detail?: string): number {
  return useToastStore.getState().push({ variant: 'success', title, detail })
}
export function toastError(title: string, detail?: string): number {
  return useToastStore.getState().push({ variant: 'error', title, detail, ttlMs: 5000 })
}
export function toastInfo(title: string, detail?: string): number {
  return useToastStore.getState().push({ variant: 'info', title, detail })
}

/** ⌘Z：执行最新一条撤销提示（`action.kind === 'undo'`）的撤销动作。
 *  屏幕上没有撤销提示时返回 false，调用方据此决定要不要吃掉按键。 */
export function undoLatestToast(): boolean {
  const { items, runAction } = useToastStore.getState()
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].action?.kind === 'undo') {
      runAction(items[i].id)
      return true
    }
  }
  return false
}

/** 到目前为止推过多少条失败提示（只增不减）。全局写入失败兜底用它判断
 *  「这次失败有没有人已经提示过」。 */
export function errorToastCount(): number {
  return _errorToastCount
}

/** Test escape — reset the monotonic id + clear queue between cases. */
export function __resetToastStore(): void {
  for (const tid of _timers.values()) clearTimeout(tid)
  _timers.clear()
  _nextId = 1
  useToastStore.setState({ items: [], paused: false })
}
