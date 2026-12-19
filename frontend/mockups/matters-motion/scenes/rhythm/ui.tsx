// 本场景内部用的小控件：按下有 press 弹簧的按钮、分段选择、小标签。不对外导出。

import { motion, type HTMLMotionProps } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'

export interface PressButtonProps extends Omit<HTMLMotionProps<'button'>, 'ref'> {
  /** cta：主按钮；ghost：描边；quiet：无边框 */
  tone?: 'cta' | 'ghost' | 'quiet'
  /** sm 24 px 高，md 28 px 高 */
  size?: 'sm' | 'md'
  /** 点击时不夺走输入框的焦点（工具条上的按钮用） */
  keepFocus?: boolean
}

export function PressButton({
  tone = 'ghost',
  size = 'md',
  keepFocus = false,
  className,
  onMouseDown,
  type = 'button',
  ...rest
}: PressButtonProps): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.button
      type={type}
      whileTap={m.reduced || rest.disabled ? undefined : { scale: m.tokens.press.scale }}
      transition={m.reduced ? m.instant : m.spring('press')}
      onMouseDown={(e) => {
        if (keepFocus) e.preventDefault()
        onMouseDown?.(e)
      }}
      className={cn(
        'rh-btn inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[var(--r-ctl)] font-medium disabled:opacity-40',
        size === 'sm' ? 'h-6 px-2 text-meta' : 'h-7 px-3 text-meta',
        tone === 'cta' && 'rh-cta',
        tone === 'ghost' &&
          'border border-ink-border/80 bg-ink-3 text-ink-fg hover:bg-ink-4 dark:border-ink-border/50 dark:bg-ink-2',
        tone === 'quiet' && 'text-ink-fg-1 hover:bg-ink-3 hover:text-ink-fg',
        className
      )}
      {...rest}
    />
  )
}

export interface SegmentedProps<T extends string> {
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (v: T) => void
  label: string
  keepFocus?: boolean
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  keepFocus
}: SegmentedProps<T>): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-[var(--r-ctl)] bg-ink-1 p-0.5 dark:bg-ink-0/70"
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onMouseDown={(e) => {
              if (keepFocus) e.preventDefault()
            }}
            onClick={() => onChange(o.value)}
            className={cn(
              'h-6 rounded-[6px] px-2.5 text-meta transition-colors duration-fast',
              on
                ? 'bg-ink-3 font-medium text-ink-fg shadow-[0_1px_2px_rgb(0_0_0/0.18)] dark:bg-ink-3'
                : 'text-ink-fg-2 hover:text-ink-fg'
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function Chip({
  tone = 'neutral',
  children,
  className
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'fail' | 'accent'
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-full px-1.5 text-micro font-medium',
        tone === 'neutral' && 'bg-ink-3 text-ink-fg-2 dark:bg-ink-3',
        tone === 'ok' && 'bg-ok/15 text-ok',
        tone === 'warn' && 'bg-warn/15 text-warn',
        tone === 'fail' && 'bg-fail/15 text-fail',
        tone === 'accent' && 'bg-coral/15 text-coral',
        className
      )}
    >
      {children}
    </span>
  )
}
