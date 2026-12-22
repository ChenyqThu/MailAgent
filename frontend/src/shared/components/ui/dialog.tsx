// Sprint 18 — shadcn Dialog primitive (Radix Dialog).
//
// Sprint 18 surfaces three Dialog use-cases:
//   1. RestartBanner confirm — "重启 mail-sync 会中断同步批次"
//   2. EnvField destructive confirm (future: "清空 NOTION_TOKEN?")
//   3. Folder picker double-check (Sprint 18 keeps native dialog; not used)
//
// Animation uses `data-[state=open]:animate-in` from tailwindcss-animate.
// Overlay backdrop is `bg-ink-0/70 backdrop-blur-sm`, content rides
// `glass-pop`. DESIGN.md §14 #4 (no rounded-3xl) is honored — 主题 v3 C8/批 4
// 对齐内容浮层档 --r-pop(14)（原 rounded-lg 8px）。

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import {
  blocksOutsideDismiss,
  nudgeBlockedOverlay,
  type OverlayDismiss
} from '@shared/lib/overlayDismiss'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogPortal = DialogPrimitive.Portal
export const DialogClose = DialogPrimitive.Close

export const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bg-ink-0/70 backdrop-blur-sm',
      'data-[state=open]:animate-in data-[state=closed]:animate-out',
      'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

export interface DialogContentProps extends React.ComponentPropsWithoutRef<
  typeof DialogPrimitive.Content
> {
  /**
   * 点弹窗外面时怎么办，见 `OverlayDismiss`。带输入框的弹窗传 `{ dirty: 有没保存的改动 }`，
   * 纯展示的传 `'free'`。必填：每个弹窗都要显式决定。Esc、× 和取消按钮不受影响。
   */
  dismiss: OverlayDismiss
  overlayClassName?: string
}

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(
  (
    { className, overlayClassName, children, dismiss, onPointerDownOutside, onInteractOutside, ...props },
    ref
  ) => {
  const { t } = useTranslation()
  const contentRef = React.useRef<HTMLDivElement | null>(null)
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        ref={(node) => {
          contentRef.current = node
          if (typeof ref === 'function') ref(node)
          else if (ref) ref.current = node
        }}
        onPointerDownOutside={(event) => {
          onPointerDownOutside?.(event)
          if (!blocksOutsideDismiss(dismiss)) return
          nudgeBlockedOverlay(contentRef.current)
          if (typeof dismiss === 'object') dismiss.onBlocked?.()
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event)
          if (blocksOutsideDismiss(dismiss)) event.preventDefault()
        }}
        className={cn(
          'fixed left-1/2 top-1/2 z-50 grid w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4',
          // 投影走 `.glass-pop` 自带的 --pop-shadow（同 popover.tsx）：再挂 `shadow-[…]` 是死类。
          'glass-pop border border-ink-border-soft rounded-[var(--r-pop)] p-6',
          'data-[state=open]:animate-in data-[state=closed]:animate-out',
          'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
          'data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
          className
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close
          className={cn(
            'absolute right-4 top-4 rounded-[var(--r-control,6px)] p-1 text-ink-fg-2',
            // `transform` joins the list so the §9.3 press-scale animates (#14).
            'transition-[color,background-color,transform] duration-fast ease-standard',
            'hover:bg-ink-3 hover:text-ink-fg',
            'active:scale-[0.96]',
            // `focus-visible` + coral/70 no offset, unified with the primitives.
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
            'disabled:pointer-events-none'
          )}
        >
          <X className="size-4" />
          <span className="sr-only">{t('common.close')}</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
})
DialogContent.displayName = DialogPrimitive.Content.displayName

export function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return <div className={cn('flex flex-col gap-1.5 text-left', className)} {...props} />
}

export function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return <div className={cn('flex flex-row justify-end gap-2', className)} {...props} />
}

export const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('text-lead font-semibold leading-tight text-ink-fg', className)}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

export const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('text-aux text-ink-fg-1', className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName
