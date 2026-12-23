// Top-right toast stack. The zustand store remains the single source of truth;
// this file owns rendering, progress visuals, actions and motion only.

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Info as InfoIcon, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { cn } from '@shared/lib/cn'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { EASE_OUT, SPRING_LAYOUT, SPRING_SWAP } from '@shared/lib/motion-tokens'
import { undoLatestToast, useToastStore, type Toast as ToastModel } from '@shared/state/toast'
import { toastRight, useToastInsetStore } from '@shared/state/toast-inset'

const FOCUS_RING =
  'rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'

// 带 ⌘ 的组合键不经过 useShortcut 的输入框过滤，这里自己判断：焦点在输入框里时把 ⌘Z 留给
// 文字撤销。只有真的撤销了一条才 preventDefault —— 渲染进程先拿到按键，拦下来才不会同时
// 触发应用菜单的「撤销」。
function handleUndoLast(evt: KeyboardEvent): boolean {
  if (isEditableTarget(evt.target)) return false
  if (!undoLatestToast()) return false
  evt.preventDefault()
  return true
}

/** 元素属于哪条提示（`li` 上的 data-toast-id）；不在提示里时返回 null。 */
function toastIdAt(target: EventTarget | null): number | null {
  const item =
    target instanceof Element ? target.closest<HTMLElement>('[data-toast-id]') : undefined
  return item ? Number(item.dataset.toastId) : null
}

function VariantIcon({ variant }: { variant: ToastModel['variant'] }): React.ReactElement {
  switch (variant) {
    case 'success':
      return <Check size={14} strokeWidth={2} className="text-ok" />
    case 'error':
      return <X size={14} strokeWidth={2} className="text-fail" />
    default:
      return <InfoIcon size={14} strokeWidth={2} className="text-info" />
  }
}

function ToastCard({
  toast,
  undoKey,
  onDismiss,
  onAction,
  onSecondaryAction
}: {
  toast: ToastModel
  /** 这条是 ⌘Z 会撤销的那一条时传键位，显示在「撤销」旁边。 */
  undoKey?: string
  onDismiss(): void
  onAction(): void
  onSecondaryAction(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const reduceMotion = useReducedMotion()
  const [autoProgress, setAutoProgress] = useState(1)
  const ttl = toast.ttlMs ?? 3000
  const { expiresAt } = toast

  useEffect(() => {
    if (expiresAt === null) return
    let frame = 0
    const tick = (): void => {
      const remaining = expiresAt - Date.now()
      setAutoProgress(Math.max(0, remaining / ttl))
      if (remaining > 0) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [expiresAt, ttl])

  const isCallerProgress = toast.progress !== undefined
  // 暂停时进度条停在剩余时间对应的位置。
  const progressFraction = isCallerProgress
    ? Math.max(0, Math.min(1, toast.progress ?? 0))
    : toast.remainingMs !== null
      ? Math.min(1, toast.remainingMs / ttl)
      : autoProgress
  const isUndo = toast.action?.kind === 'undo'
  const undoHint =
    isUndo && ttl > 0 ? t('undo.windowHint', { seconds: Math.round(ttl / 1000) }) : null
  const actionButton = toast.action ? (
    <button
      type="button"
      onClick={onAction}
      className={cn(
        'mt-1.5 inline-flex items-center gap-1.5 text-meta font-medium text-coral transition-colors duration-fast hover:text-coral/80',
        FOCUS_RING
      )}
    >
      {toast.action.label}
      {undoKey && <kbd className="font-mono text-micro text-ink-fg-3">{undoKey}</kbd>}
    </button>
  ) : null
  // 第二行多是 describeError 的中文原因句；12px 等宽字不放中文（D5），中文界面换无衬线。
  const detailClass = useCjkMonoSwap('font-mono text-meta', 'text-meta')

  return (
    <div
      role="status"
      aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
      className={cn(
        'relative w-[320px] overflow-hidden rounded-[var(--r-pop)] border border-[var(--hairline)] bg-ink-2',
        '[box-shadow:var(--pop-shadow)]'
      )}
    >
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center overflow-hidden">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={toast.variant}
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.8 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.8 }}
              transition={reduceMotion ? { duration: 0 } : SPRING_SWAP}
              className="inline-flex"
            >
              <VariantIcon variant={toast.variant} />
            </motion.span>
          </AnimatePresence>
        </span>
        <div className="min-w-0 flex-1">
          <div className="break-words text-aux font-medium text-ink-fg">{toast.title}</div>
          {toast.detail && (
            <div className={cn('mt-0.5 break-words text-ink-fg-2', detailClass)}>
              {toast.detail}
            </div>
          )}
          {actionButton !== null && undoHint !== null ? (
            <HoverTip asChild text={undoHint}>
              {actionButton}
            </HoverTip>
          ) : (
            actionButton
          )}
          {toast.action && toast.secondaryAction && (
            <button
              type="button"
              onClick={onSecondaryAction}
              className={cn(
                'ml-3 mt-1.5 inline-flex text-meta font-medium text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg',
                FOCUS_RING
              )}
            >
              {toast.secondaryAction.label}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className={cn(
            '-m-1 shrink-0 p-1 text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-1',
            FOCUS_RING
          )}
          aria-label={t('toast.dismiss')}
        >
          <X size={12} strokeWidth={2} />
        </button>
      </div>
      <div className="h-0.5 bg-ink-border-soft">
        <div
          className={cn(
            'h-full',
            toast.variant === 'success'
              ? 'bg-ok'
              : toast.variant === 'error'
                ? 'bg-fail'
                : 'bg-coral/80',
            isCallerProgress && 'transition-[width] duration-base'
          )}
          style={{ width: `${progressFraction * 100}%` }}
        />
      </div>
    </div>
  )
}

export function ToastContainer(): React.ReactElement | null {
  const items = useToastStore((state) => state.items)
  const dismiss = useToastStore((state) => state.dismiss)
  const runAction = useToastStore((state) => state.runAction)
  const setPaused = useToastStore((state) => state.setPaused)
  // 指针悬停或键盘焦点在提示上时暂停计时，同时把叠放的提示展开。
  const expanded = useToastStore((state) => state.paused)
  const insets = useToastInsetStore((state) => state.insets)
  const reduceMotion = useReducedMotion()
  const listRef = useRef<HTMLOListElement>(null)
  const hoveredIdRef = useRef<number | null>(null)
  const ordered = [...items].reverse()
  const latestUndoId = ordered.find((toast) => toast.action?.kind === 'undo')?.id
  const undoKey = shortcutDisplay('undoLast')

  useKeymapShortcut('undoLast', handleUndoLast, { enabled: latestUndoId !== undefined })

  // 悬停和焦点只认还在队列里的提示。被移除的提示要播完退场动画才离开 DOM，期间焦点仍在它
  // 上面、指针也可能还压着它，而节点删掉时 React 收不到 blur / mouseleave；把它算进来，
  // 剩下的提示就会一直停着不到期。
  const syncPaused = useCallback(
    (focusTarget: EventTarget | null = document.activeElement): void => {
      const { items: live } = useToastStore.getState()
      const focusedId = toastIdAt(focusTarget)
      setPaused(live.some((t) => t.id === hoveredIdRef.current || t.id === focusedId))
    },
    [setPaused]
  )

  useEffect(() => syncPaused(), [items, syncPaused])
  useEffect(() => () => setPaused(false), [setPaused])

  if (items.length === 0) return null

  return (
    <ol
      ref={listRef}
      aria-live="polite"
      aria-atomic="false"
      onMouseMove={(event) => {
        hoveredIdRef.current = toastIdAt(event.target)
        syncPaused()
      }}
      // 提示出现在不动的指针下面时，浏览器也发 mouseover，那不算悬停，否则它一直不消失。
      // 只有一种情况要认：正悬停的那条关掉了，下面更早的一条补到指针底下。
      onMouseOver={(event) => {
        const id = toastIdAt(event.target)
        if (id === null || hoveredIdRef.current === null || id > hoveredIdRef.current) return
        hoveredIdRef.current = id
        syncPaused()
      }}
      onMouseLeave={() => {
        hoveredIdRef.current = null
        syncPaused()
      }}
      // 弹窗靠 document 上的 pointerdown 判断「点了外面就关」。提示浮在弹窗之上，点提示上的
      // 按钮不该顺带把弹窗关掉。
      onPointerDown={(event) => event.stopPropagation()}
      onFocus={(event) => syncPaused(event.target)}
      onBlur={(event) => syncPaused(event.relatedTarget)}
      // 层级要高于抽屉（z-60）、弹窗和浮层（最高 z-100），否则撤销窗口内再打开一个抽屉，
      // 「撤销」就被盖住了。
      className="pointer-events-none fixed top-titlebar z-[120] flex flex-col pt-2"
      style={{ right: toastRight(insets) }}
    >
      <AnimatePresence initial={false} mode="popLayout">
        {ordered.map((toast, index) => {
          const depth = Math.min(index, 3)
          const stackCollapsed = !expanded && !reduceMotion
          return (
            <motion.li
              key={toast.id}
              data-toast-id={toast.id}
              layout={!reduceMotion}
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 24, scale: 0.96 }}
              animate={{
                opacity: 1,
                x: 0,
                y: stackCollapsed ? depth * 6 : 0,
                scale: stackCollapsed ? 1 - depth * 0.035 : 1,
                marginTop: index === 0 ? 0 : stackCollapsed ? -44 : 8
              }}
              exit={
                reduceMotion
                  ? { opacity: 0, transition: { duration: 0 } }
                  : { opacity: 0, x: 24, scale: 0.96, transition: { duration: 0.16, ease: EASE_OUT } }
              }
              transition={reduceMotion ? { duration: 0 } : SPRING_LAYOUT}
              className="pointer-events-auto relative origin-top-right will-change-transform"
              style={{ zIndex: ordered.length - index }}
            >
              <ToastCard
                toast={toast}
                undoKey={toast.id === latestUndoId ? undoKey : undefined}
                onDismiss={() => dismiss(toast.id)}
                onAction={() => runAction(toast.id)}
                onSecondaryAction={() => runAction(toast.id, 'secondaryAction')}
              />
            </motion.li>
          )
        })}
      </AnimatePresence>
    </ol>
  )
}
