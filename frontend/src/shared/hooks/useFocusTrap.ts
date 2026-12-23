// Sprint 9 D4.1 (Sprint 7 review LOW carry-forward) — shared focus-trap
// hook. Three modals were duplicating the same `querySelectorAll(FOCUSABLE)`
// + Tab/Shift-Tab boundary handling: KeyboardHelpModal, CommandPalette,
// ResyncConfirmDialog. The duplicated code was ~40 lines per modal with
// subtle drift (KeyboardHelpModal lacked the `!root.contains(active)` wrap
// guard that CommandPalette has, so a focus that escaped the dialog mid-
// session would not snap back on Tab). Centralising here normalises the
// behaviour and fixes the drift.
//
// Usage:
//   const { dialogRef, handleTab } = useFocusTrap({ open, fallbackRef })
//   <div ref={dialogRef} onKeyDown={(e) => {
//     if (e.key === 'Escape') { ...; return }
//     handleTab(e)  // returns true if it consumed a Tab event
//   }}>
//
// Notes:
//   - The hook does NOT install a global keydown listener. The dialog's
//     own onKeyDown handler routes events; this keeps SSR + multiple
//     modals nested-safe.
//   - `fallbackRef` is the backdrop or outer dialog div. When the dialog
//     has zero focusable descendants (e.g. a modal with only static text),
//     mount-time focus lands there so subsequent onKeyDown still fires.
//     The fallback element must carry `tabIndex={-1}` on the JSX.
//   - Mark the element that should get focus on open with `data-autofocus`
//     (compose-new's To field); otherwise the first enabled focusable wins.
//   - Closing gives focus back to whatever had it before the dialog opened. If
//     that element is gone by then (row deleted, list re-rendered), point
//     `returnFocusRef` at the element that should get it instead.

import { useCallback, useEffect, useRef, useState } from 'react'

import { focusTextInput } from '@shared/lib/focusTextInput'

/** W3C-aligned focusable selector. Mirrors the EmailToolbar /
 *  KeyboardHelpModal / CommandPalette duplicated constants pre-Sprint 9. */
export const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** 首次聚焦没落进弹窗时逐帧重试的上限（约 0.5 秒，长于任何入场动画）。 */
const FOCUS_RETRY_FRAMES = 30

function focusedElement(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

export interface UseFocusTrapOpts {
  /** Activate the trap when true; the hook is a no-op when false. */
  open: boolean
  /** Element to focus when the dialog has no focusable descendants. Must
   *  carry `tabIndex={-1}` on the JSX so it's programmatically focusable
   *  but not part of the Tab order. Usually the backdrop ref. */
  fallbackRef?: React.RefObject<HTMLElement | null>
  /** External container ref when the caller already owns the container element ref (e.g. `useExitAnimation`). */
  containerRef?: React.RefObject<HTMLDivElement | null>
  /** Give focus back to the opener on close/unmount. Default true. Skipped when
   *  focus has already moved somewhere else on purpose. */
  restoreFocus?: boolean
  /** Element to give focus to on close/unmount instead of the opener. Read at
   *  close time and applied unconditionally. */
  returnFocusRef?: React.RefObject<HTMLElement | null>
  /** 忽略 target 不在 dialog 容器内的 Tab 事件 (codex F3)。React portal 场景:
   *  容器内组件把子弹窗 (如 Radix Dialog) portal 到 body — DOM 上不在容器内,
   *  但 React 合成事件仍沿组件树冒泡回容器 onKeyDown, 默认的 snap-back
   *  (`!root.contains(active)`) 会把子弹窗里的焦点拖回背景容器 (双焦点陷阱互抢)。
   *  开启后这类事件直接放行 (返回 false, 子弹窗自管焦点)。可选参数, 缺省 false =
   *  既有调用方 (KeyboardHelpModal / CommandPalette / ResyncConfirmDialog)
   *  行为逐字节不变。 */
  ignoreOutsideTargets?: boolean
}

export interface UseFocusTrapReturn {
  /** Attach to the inner dialog `<div>`. */
  dialogRef: React.RefObject<HTMLDivElement | null>
  /** Tab/Shift-Tab cycle handler. Call from the dialog's onKeyDown.
   *  Returns true when it consumed the event (so callers can early-return). */
  handleTab(e: React.KeyboardEvent<HTMLElement>): boolean
}

export function useFocusTrap({
  open,
  fallbackRef,
  containerRef,
  restoreFocus = true,
  returnFocusRef,
  ignoreOutsideTargets
}: UseFocusTrapOpts): UseFocusTrapReturn {
  const internalRef = useRef<HTMLDivElement>(null)
  const dialogRef = containerRef ?? internalRef
  // 打开者要在 render 期记下：子组件的 autoFocus 在 commit 时就抢走焦点，等 effect 再看
  // activeElement，看到的已经是弹窗里的输入框了。
  const [session, setSession] = useState(() => ({ open, opener: open ? focusedElement() : null }))
  if (session.open !== open) {
    setSession({ open, opener: open ? focusedElement() : session.opener })
  }
  const renderOpener = session.opener
  const latestRestoreOpts = useRef({ restoreFocus, returnFocusRef })
  useEffect(() => {
    latestRestoreOpts.current = { restoreFocus, returnFocusRef }
  }, [restoreFocus, returnFocusRef])

  // Initial focus on open (plus optional focus restoration when closing/unmounting).
  useEffect(() => {
    if (!open) return
    const root = dialogRef.current
    const fallback = fallbackRef?.current ?? null
    // 同一次提交里另一个弹窗刚关掉并还了焦点时，此刻的焦点比 render 期记下的更准。
    const current = focusedElement()
    const opener =
      current && !root?.contains(current) && current !== fallback ? current : renderOpener
    let retryFrame = 0
    // 对话框内已有焦点 (子组件 autoFocus, 如 compose-new 的 To 字段) → 不抢。
    // 子组件 effect 先于父级 effect 执行, 此守卫判定是确定性的。
    if (!root || !root.contains(document.activeElement)) {
      // 跳过 disabled / tabindex=-1 (与下方 handleTab 的过滤一致): 首个 selector 命中
      // 可能是 disabled 控件 (如 compose-new 打开时收件人为空→发送按钮 disabled),
      // 对它 .focus() 无效会让焦点留在 dialog 外、onKeyDown 收不到 Tab。取首个真正
      // 可聚焦元素, 无则落 fallback。
      const findTarget = (): HTMLElement | null =>
        root?.querySelector<HTMLElement>('[data-autofocus]') ??
        Array.from(root?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []).find(
          (el) => !(el as HTMLButtonElement).disabled && el.tabIndex !== -1
        ) ??
        fallback
      // 入场动画 (useExitAnimation 的 autoAlpha) 在打开那一刻把弹窗设成 visibility:
      // hidden, 这时 .focus() 静默失败, 焦点留在弹窗外, onKeyDown 收不到 Esc / Tab。
      // 没落进去就逐帧重试, 直到动画让弹窗可见; 焦点已经进了弹窗就停。目标每次现找:
      // 隐藏期间列表可能刚加载完, 打开那一刻找到的元素已经不是该聚焦的那个。
      let frames = 0
      const attempt = (): void => {
        const target = findTarget()
        if (!target) return
        if (frames > 0) {
          const active = document.activeElement
          if (active === fallback || (root && root.contains(active))) return
        }
        target.focus({ preventScroll: true })
        if (document.activeElement === target || ++frames > FOCUS_RETRY_FRAMES) return
        retryFrame = requestAnimationFrame(attempt)
      }
      attempt()
    }
    return (): void => {
      cancelAnimationFrame(retryFrame)
      const { restoreFocus: shouldRestoreFlag, returnFocusRef: targetRef } =
        latestRestoreOpts.current
      if (!targetRef) {
        if (!shouldRestoreFlag) return
        const active = focusedElement()
        if (active && active !== fallback && !root?.contains(active)) return
      }
      const target = targetRef?.current ?? opener
      if (target && target.isConnected) {
        focusTextInput(target, { preventScroll: true })
      }
    }
  }, [open, fallbackRef, dialogRef, renderOpener])

  const handleTab = useCallback(
    (e: React.KeyboardEvent<HTMLElement>): boolean => {
      if (e.key !== 'Tab') return false
      const root = dialogRef.current
      if (!root) return false
      // codex F3 — portal 到 body 的子弹窗 (Radix Dialog 等) 的 Tab 经 React 树
      // 冒泡到这里, target 不在容器 DOM 内 → 不接管, 焦点留给子弹窗自己的 trap。
      if (ignoreOutsideTargets && e.target instanceof Node && !root.contains(e.target)) {
        return false
      }
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !(el as HTMLButtonElement).disabled && el.tabIndex !== -1
      )
      if (focusables.length === 0) return false
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement as HTMLElement | null
      // `!root.contains(active)` snaps focus back into the dialog when it
      // escaped the trap (e.g. user clicked outside then tabbed). Both ends
      // wrap to keep Tab and Shift-Tab symmetric — previously
      // KeyboardHelpModal lacked the shift-side guard and a stranded focus
      // would not return.
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) {
          e.preventDefault()
          last.focus()
          return true
        }
      } else {
        if (active === last || !root.contains(active)) {
          e.preventDefault()
          first.focus()
          return true
        }
      }
      return false
    },
    [ignoreOutsideTargets, dialogRef]
  )

  return { dialogRef, handleTab }
}
