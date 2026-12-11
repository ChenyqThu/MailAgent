import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { cn } from '@shared/lib/cn'
import { EASE_OUT, SPRING_PANEL } from '@shared/lib/motion-tokens'
import { useToastInset } from '@shared/state/toast-inset'

export interface DrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  side?: 'left' | 'right'
  children: ReactNode
  className?: string
  backdropClassName?: string
  ariaLabel?: string
  dismissable?: boolean
  width?: number
  /** 关闭后焦点去哪；不给就还给打开抽屉之前的元素。 */
  returnFocusRef?: RefObject<HTMLElement | null>
}

/** 打开中的抽屉，后开的在末尾。焦点不在任何弹层里时，Esc 只关最上面那个。 */
const openDrawers: RefObject<HTMLElement | null>[] = []

export function Drawer({
  open,
  onOpenChange,
  side = 'right',
  children,
  className,
  backdropClassName,
  ariaLabel,
  dismissable = true,
  width = 480,
  returnFocusRef
}: DrawerProps): React.ReactElement {
  const { t } = useTranslation()
  const reduceMotion = useReducedMotion()
  const asideRef = useRef<HTMLDivElement>(null)
  useToastInset(open && side === 'right' ? width : null)
  const { handleTab } = useFocusTrap({
    open,
    containerRef: asideRef,
    fallbackRef: asideRef,
    returnFocusRef,
    // 抽屉里的 Select / 子弹窗 portal 到 body，它们的 Tab 归自己管。
    ignoreOutsideTargets: true
  })

  useEffect(() => {
    if (!open) return
    openDrawers.push(asideRef)
    return () => {
      openDrawers.splice(openDrawers.indexOf(asideRef), 1)
    }
  }, [open])

  useEffect(() => {
    if (!open) return

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      // 焦点在叠在上面的弹窗或菜单里时，这一下 Esc 归它们。
      const layer =
        event.target instanceof Element
          ? event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
          : null
      const mine = layer ? layer === asideRef.current : openDrawers.at(-1) === asideRef
      if (mine) onOpenChange(false)
    }
    const previousOverflow = document.body.style.overflow

    window.addEventListener('keydown', handleKeyDown)
    document.body.style.overflow = 'hidden'

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [open, onOpenChange])

  const offscreen = side === 'right' ? '100%' : '-100%'

  return (
    <AnimatePresence>
      {open ? (
        <div className="absolute inset-0" data-ui-drawer="">
          <motion.button
            type="button"
            aria-label={t('common.close')}
            tabIndex={-1}
            onClick={() => dismissable && onOpenChange(false)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE_OUT }}
            className={cn(
              'absolute inset-0 z-[60] h-full w-full cursor-default bg-black/40',
              backdropClassName
            )}
          />
          <motion.aside
            ref={asideRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            tabIndex={-1}
            onKeyDown={handleTab}
            onClick={(event) => event.stopPropagation()}
            initial={reduceMotion ? { opacity: 0 } : { x: offscreen }}
            animate={reduceMotion ? { opacity: 1 } : { x: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { x: offscreen }}
            transition={reduceMotion ? { duration: 0.2, ease: EASE_OUT } : SPRING_PANEL}
            className={cn(
              'absolute inset-y-0 z-[61] flex max-w-[92%] flex-col focus:outline-none',
              side === 'right' ? 'right-0' : 'left-0 border-r border-[var(--hairline-strong)]',
              className
            )}
            style={{
              width,
              background: 'color-mix(in srgb, var(--glass-base) 94%, transparent)',
              borderLeft: side === 'right' ? '1px solid var(--hairline-strong)' : undefined,
              boxShadow: 'var(--shadow-raised)'
            }}
          >
            {children}
          </motion.aside>
        </div>
      ) : null}
    </AnimatePresence>
  )
}
