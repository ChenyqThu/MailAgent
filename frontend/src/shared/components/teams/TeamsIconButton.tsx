import { forwardRef, type ReactNode } from 'react'

import { Button, type ButtonProps } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

export interface TeamsIconButtonProps extends Omit<
  ButtonProps,
  'aria-label' | 'children' | 'size' | 'variant'
> {
  /** 读屏名字，也是悬停提示。 */
  label: string
  /** 悬停提示和名字不同时传。 */
  tip?: string
  /** 开着的面板或格式。只管底色，读屏用的 aria-pressed、aria-expanded 由调用方给。 */
  active?: boolean
  /** 只放一个图标。 */
  children: ReactNode
}

/** 会话页里只有图标的按钮：会话头、消息工具条、输入区、成员浮层。 */
export const TeamsIconButton = forwardRef<HTMLButtonElement, TeamsIconButtonProps>(
  function TeamsIconButton(
    { label, tip = label, active = false, className, children, ...props },
    ref
  ) {
    return (
      <HoverTip asChild text={tip}>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="sm"
          aria-label={label}
          className={cn(
            'w-7 shrink-0 px-0 text-ink-fg-2',
            active && 'bg-ink-fg/[0.08] text-ink-fg',
            className
          )}
          {...props}
        >
          {children}
        </Button>
      </HoverTip>
    )
  }
)
