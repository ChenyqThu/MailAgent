// 可以点或可以移除的小标签：筛选条件、对话里带的上下文、标签、收件人。只读的状态用 StatusText。
// 点主体和点 × 是两个独立的按钮，各自能用键盘聚焦。

import { forwardRef, type HTMLAttributes, type MouseEventHandler, type ReactNode } from 'react'

import { X } from '@shared/components/icons'
import { cn } from '@shared/lib/cn'

import { HoverTip } from './HoverTip'

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'

interface ChipBaseProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'onClick'> {
  /** 文字前面的图标、色点或头像。 */
  leading?: ReactNode
  /** 是一个开关时传，读屏报「已按下」。不是开关就不传。 */
  pressed?: boolean
  disabled?: boolean
}

type ChipAction = { onClick: MouseEventHandler<HTMLButtonElement> }
/** 名称要带上对象，例如「移除条件：未读」：一排里才分得清哪个 ×。 */
type ChipRemove = { onRemove: () => void; removeLabel: string }

/** `onClick` 和 `onRemove` 至少给一个。 */
export type ChipProps = ChipBaseProps &
  ((ChipAction & Partial<ChipRemove>) | (ChipRemove & Partial<ChipAction>))

export const Chip = forwardRef<HTMLSpanElement, ChipProps>(function Chip(
  {
    leading,
    pressed,
    disabled = false,
    onClick,
    onRemove,
    removeLabel,
    className,
    children,
    ...props
  },
  ref
) {
  const body = (
    <>
      {leading != null && (
        <span aria-hidden className="inline-flex shrink-0 [&_svg]:size-3.5">
          {leading}
        </span>
      )}
      <span className="min-w-0 truncate">{children}</span>
    </>
  )
  const bodyClass = cn(
    'inline-flex h-full min-w-0 items-center gap-1.5 rounded-[inherit] pl-2',
    onRemove ? 'pr-0.5' : 'pr-2'
  )

  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex h-6 min-w-0 max-w-full items-center rounded-[var(--r-tag)] text-aux',
        'transition-colors duration-fast ease-standard',
        pressed ? 'bg-coral/10 text-coral' : 'bg-ink-fg/[0.06] text-ink-fg-1',
        onClick && !disabled && (pressed ? 'hover:bg-coral/15' : 'hover:bg-ink-fg/10'),
        disabled && 'opacity-50',
        className
      )}
      {...props}
    >
      {onClick ? (
        <button
          type="button"
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
          className={cn(bodyClass, FOCUS)}
        >
          {body}
        </button>
      ) : (
        <span className={bodyClass}>{body}</span>
      )}
      {onRemove && (
        <HoverTip asChild text={removeLabel ?? ''}>
          <button
            type="button"
            aria-label={removeLabel}
            disabled={disabled}
            onClick={onRemove}
            className={cn(
              'grid size-6 shrink-0 place-items-center rounded-[inherit] text-ink-fg-2 hover:text-ink-fg',
              FOCUS
            )}
          >
            <X size={12} strokeWidth={2} aria-hidden />
          </button>
        </HoverTip>
      )}
    </span>
  )
})
