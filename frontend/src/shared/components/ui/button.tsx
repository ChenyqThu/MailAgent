// Sprint 18 — shadcn Button primitive.
//
// Variants are tokenised — `default` rides on `bg-coral / text-accent-fg` so a
// single `--c-accent` swap (DESIGN.md §2.7) re-skins every CTA. `secondary`
// uses the ink ramp for non-destructive actions (e.g. "稍后" in RestartBanner
// confirm dialog). `destructive` reaches for `bg-destructive` only when a user click
// would erase irreversible state (Sprint 19 — not used in Sprint 18 yet).

import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'

import { AnimatedIconActiveProvider } from '@shared/components/icons'
import { cn } from '@shared/lib/cn'

const buttonVariants = cva(
  cn(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap',
    'rounded-[var(--r-ctl)] text-aux font-medium',
    // §9.3 press feedback needs `transform` in the transition list — a bare
    // `transition-colors` would hard-jump the active:scale (#14: name exact
    // properties, never transition-all).
    'transition-[color,background-color,border-color,transform] duration-fast ease-standard',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
    'disabled:pointer-events-none disabled:opacity-50',
    'aria-busy:cursor-progress',
    '[&_svg]:size-4 [&_svg]:shrink-0'
  ),
  {
    variants: {
      // §9.3 Active/pressed: coral CTAs get `active:scale-[0.98]`, ghost gets
      // `active:bg-ink-4` (one tier deeper than hover), never an opacity dip.
      // Disabled coral swaps to `coral-dim` (§9.4) so it reads as "the disabled
      // accent" rather than muddied gray.
      variant: {
        default:
          'bg-coral/100 text-accent-fg hover:bg-coral-hover active:scale-[0.98] disabled:bg-coral-dim',
        secondary:
          'bg-ink-3 text-ink-fg border border-ink-border-soft hover:bg-ink-4 active:scale-[0.98]',
        ghost: 'text-ink-fg-1 hover:bg-ink-3 hover:text-ink-fg active:bg-ink-4',
        outline:
          'border border-ink-border bg-transparent text-ink-fg hover:bg-ink-3 active:scale-[0.98]',
        destructive: 'bg-destructive text-accent-fg hover:opacity-90 active:scale-[0.98]',
        link: 'text-coral underline-offset-4 hover:underline'
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 gap-1.5 px-2.5',
        lg: 'h-9 px-4',
        icon: 'h-8 w-8'
      }
    },
    defaultVariants: { variant: 'default', size: 'default' }
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
  /**
   * 这个按钮触发的写入正在进行：转圈、读屏报「忙」、再点无效。用 aria-disabled 而不是原生
   * disabled，进行中的按钮仍能聚焦、仍能出悬停提示。开头的图标换成转圈；没有图标就把转圈叠在
   * 文字上（文字隐去但占位），按钮宽度不变。只禁用、不执行操作的兄弟按钮（取消等）仍用 `disabled`。`asChild` 时只拦点击和标 aria。
   */
  pending?: boolean
  /** 进行中显示的文字（「正在保存…」）。不传就保留原文字。 */
  pendingLabel?: React.ReactNode
}

function blockClick(event: React.MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
}

function pendingContent(children: React.ReactNode, pendingLabel: React.ReactNode): React.ReactNode {
  const spinner = <Loader2 key="pending" className="animate-spin" aria-hidden />
  if (pendingLabel === undefined) {
    const items = React.Children.toArray(children)
    const [first] = items
    // 约定图标写在最前面、是组件元素；文字是字符串或原生标签。
    const hasLeadingIcon = React.isValidElement(first) && typeof first.type !== 'string'
    if (hasLeadingIcon) return [spinner, ...items.slice(1)]
    // 没有图标可换：转圈叠在文字上，文字透明但仍占位、仍是读屏名字，按钮不会宽出一个图标。
    return (
      <span className="grid place-items-center">
        <span className="col-start-1 row-start-1 opacity-0">{children}</span>
        <span className="col-start-1 row-start-1 flex">{spinner}</span>
      </span>
    )
  }
  // 原内容留在同一格里占位：进行中的文字比原来短时，按钮不会缩一下。
  return (
    <span className="grid [gap:inherit]">
      <span
        aria-hidden
        className="invisible col-start-1 row-start-1 flex items-center justify-center [gap:inherit]"
      >
        {children}
      </span>
      <span className="col-start-1 row-start-1 flex items-center justify-center [gap:inherit]">
        {spinner}
        {pendingLabel}
      </span>
    </span>
  )
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      pending = false,
      pendingLabel,
      onClick,
      onPointerEnter,
      onPointerLeave,
      onFocus,
      onBlur,
      children,
      ...props
    },
    ref
  ) => {
    const Comp = asChild ? Slot : 'button'
    // 指针移入或键盘聚焦整个按钮时，里面的动态图标播一次；静态图标不读这个状态。
    const [iconActive, setIconActive] = React.useState(false)
    // 小号按钮里和文字并排的图标用 14px；只有图标的按钮仍是 16px。
    const smallIcon =
      size === 'sm' && React.Children.toArray(children).some((c) => typeof c === 'string')
    return (
      <AnimatedIconActiveProvider active={iconActive}>
        <Comp
          ref={ref}
          className={cn(
            buttonVariants({ variant, size }),
            smallIcon && '[&_svg]:size-3.5',
            className
          )}
          {...props}
          {...(pending && { 'aria-disabled': true, 'aria-busy': true })}
          onClick={pending ? blockClick : onClick}
          onPointerEnter={(e: React.PointerEvent<HTMLButtonElement>) => {
            setIconActive(true)
            onPointerEnter?.(e)
          }}
          onPointerLeave={(e: React.PointerEvent<HTMLButtonElement>) => {
            setIconActive(false)
            onPointerLeave?.(e)
          }}
          onFocus={(e: React.FocusEvent<HTMLButtonElement>) => {
            setIconActive(true)
            onFocus?.(e)
          }}
          onBlur={(e: React.FocusEvent<HTMLButtonElement>) => {
            setIconActive(false)
            onBlur?.(e)
          }}
        >
          {pending && !asChild ? pendingContent(children, pendingLabel) : children}
        </Comp>
      </AnimatedIconActiveProvider>
    )
  }
)
Button.displayName = 'Button'

// `buttonVariants` is intentionally NOT re-exported here — keeping a single
// component export per file is what react-refresh/only-export-components
// requires. Callers that need the cva config (e.g. to share a CTA style with
// a non-button `<a>`) should import `Button` with `asChild` + Slot pattern.
