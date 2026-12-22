// 列表的一行：邮件、会话、事项、任务、联系人都用它。一行一条，之间用细线分开，不给每条画框。
//
//   leading │ title                      meta │ trailing
//           │ description                     │
//           │ children                        │
//
// 整行可点，其中从 title 到 children 是真正的按钮：键盘焦点、读屏名字、`ref` 和 `buttonProps`
// 都落在它上面。leading、trailing、actions 在按钮外面，里面可以放按钮和勾选框，点它们不会打开
// 这一行。其余属性（拖动、`data-*`、`style`）落在最外层。
//
// 不给 `onOpen` 就是一行静态内容，title 里可以换成输入框（就地改名）。

import { forwardRef, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'

import { Checkbox } from './checkbox'

/** 右键的位置。键盘打开菜单时取这一行的左下角。 */
export interface ListRowMenuEvent {
  clientX: number
  clientY: number
  preventDefault(): void
}

export interface ListRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'onClick'> {
  /** 第一行，只显示一行，太长截断。 */
  title: ReactNode
  /** 第一行右端：时间、数量，或已标旗、有附件这类标记。 */
  meta?: ReactNode
  /** 第二行，只显示一行，太长截断。 */
  description?: ReactNode
  /** 第三行起，例如预览和状态。 */
  children?: ReactNode
  /** 左侧：头像、图标、完成圈、拖动手柄。 */
  leading?: ReactNode
  /** 右侧，始终显示。 */
  trailing?: ReactNode
  /** 指针移入或键盘走到这一行时，出现在 meta 的位置上。里面的菜单打开期间一直显示。 */
  actions?: ReactNode
  unread?: boolean
  /** 正打开着的那一条：浅底加左侧色条。 */
  selected?: boolean
  /** 多选时传，leading 换成勾选框，点行由 `onOpen` 切换。不在多选就不传。 */
  checked?: boolean
  /** 点这一行，或聚焦时按回车、空格。要区分 ⇧、⌘ 单击就看事件。 */
  onOpen?(event: React.MouseEvent<HTMLElement>): void
  /** 右键、菜单键或 ⇧F10。 */
  onMenu?(event: ListRowMenuEvent): void
  /** 加在行的按钮上，例如 `useListRowNav` 的 `rowProps`。 */
  buttonProps?: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick'>
}

const CONTROL = 'a[href],button,input,select,textarea,summary,[role="button"],[contenteditable]'

export const ListRow = forwardRef<HTMLButtonElement, ListRowProps>(function ListRow(
  {
    title,
    meta,
    description,
    children,
    leading,
    trailing,
    actions,
    unread = false,
    selected = false,
    checked,
    onOpen,
    onMenu,
    buttonProps,
    className,
    onMouseDown,
    ...props
  },
  forwardedRef
) {
  const { t } = useTranslation()
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const multiline = description != null || children != null

  /** 点在行里另外的按钮、链接、输入框上，或点在从这一行弹出的菜单里。 */
  function hitsControl(event: React.MouseEvent<HTMLElement>): boolean {
    const target = event.target as Element
    if (!event.currentTarget.contains(target)) return true
    const control = target.closest(CONTROL)
    return (
      control !== null && control !== buttonRef.current && event.currentTarget.contains(control)
    )
  }

  const text = (
    <>
      {/* 行高固定 20，左侧的圆点、完成圈和右侧的按钮都按它居中。 */}
      <span
        className={cn(
          'min-w-0 truncate text-body leading-5 text-ink-fg',
          unread ? 'font-semibold' : 'font-normal'
        )}
      >
        {unread && <span className="sr-only">{t('common.unread')} </span>}
        {title}
      </span>
      {meta != null && (
        <span
          className={cn(
            'flex h-5 items-center gap-1.5 justify-self-end pl-2 text-aux tabular-nums text-ink-fg-2',
            actions != null &&
              'transition-opacity duration-fast group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0 group-has-[[data-row-actions]_[aria-expanded=true]]/row:opacity-0'
          )}
        >
          {meta}
        </span>
      )}
      {description != null && (
        <span className="col-span-2 min-w-0 truncate text-aux text-ink-fg-2">{description}</span>
      )}
      {children != null && <span className="col-span-2 min-w-0 text-aux">{children}</span>}
    </>
  )
  // 子网格：meta 和外面的 actions 共用一列，只占第一行，下面几行能写满。
  const textClass = cn(
    'col-start-2 col-end-4 row-start-1 grid min-w-0 grid-cols-subgrid content-start text-left',
    'focus-visible:outline-none'
  )

  return (
    <div
      {...props}
      data-filled={selected || checked || undefined}
      onMouseDown={(event) => {
        onMouseDown?.(event)
        // ⇧ 单击延伸选择时，浏览器默认会选中一片文字。
        if (event.shiftKey && onOpen && !hitsControl(event)) event.preventDefault()
      }}
      onClick={
        onOpen &&
        ((event) => {
          if (hitsControl(event)) return
          // 点在头像、留白上时按钮拿不到焦点，方向键会不知道从哪一行开始。
          // 新版 Chrome 把脚本给的焦点当成键盘焦点，会画出焦点框。TS 的类型还没有 focusVisible。
          if (document.activeElement !== buttonRef.current) {
            buttonRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
          }
          onOpen(event)
        })
      }
      onContextMenu={
        onMenu &&
        ((event) => {
          if (!event.currentTarget.contains(event.target as Element)) return
          event.preventDefault()
          onMenu(event)
        })
      }
      className={cn(
        'group/row relative grid grid-cols-[auto_minmax(0,1fr)_auto_auto] px-4 py-2.5',
        multiline ? 'items-start' : 'items-center',
        'rounded-[var(--r-ctl)] transition-colors duration-fast ease-standard',
        onOpen && 'cursor-default hover:bg-ink-fg/[0.04]',
        // 焦点框画在整行上，不只框住文字。
        'has-[[data-row-main]:focus-visible]:ring-2 has-[[data-row-main]:focus-visible]:ring-inset has-[[data-row-main]:focus-visible]:ring-coral/70',
        (selected || checked) && '[background-image:var(--sel-wash)]',
        selected &&
          'before:absolute before:inset-y-2 before:left-0 before:w-[var(--sel-bar-w)] before:rounded-full before:bg-coral/100',
        // 最后一行不画线。虚拟列表里每一行都单独包着一层，不能只看「是不是最后一个」。
        '[&:last-child:not(:only-child)>[data-row-line]]:hidden',
        '[&:has(+[data-filled])>[data-row-line]]:opacity-0',
        className
      )}
    >
      {unread && !selected && (
        <span
          aria-hidden
          className={cn(
            'absolute left-[5px] size-1.5 rounded-full bg-coral/100',
            multiline ? 'top-[17px]' : 'top-1/2 -translate-y-1/2'
          )}
        />
      )}
      {(leading != null || checked !== undefined) && (
        <span className="col-start-1 row-start-1 mr-2.5 grid min-h-5 min-w-5 place-items-center">
          {leading != null && (
            <span
              className={cn(
                'col-start-1 row-start-1 inline-flex',
                checked !== undefined && 'invisible'
              )}
            >
              {leading}
            </span>
          )}
          {checked !== undefined && (
            // 只是画出来的：点它就是点这一行，读屏由行按钮的 aria-pressed 报。
            <span aria-hidden className="pointer-events-none col-start-1 row-start-1 inline-flex">
              <Checkbox checked={checked} onCheckedChange={() => {}} tabIndex={-1} />
            </span>
          )}
        </span>
      )}
      {onOpen ? (
        <button
          {...buttonProps}
          ref={(node) => {
            buttonRef.current = node
            if (typeof forwardedRef === 'function') forwardedRef(node)
            else if (forwardedRef) forwardedRef.current = node
          }}
          type="button"
          data-row-main=""
          aria-current={selected ? 'true' : undefined}
          aria-pressed={checked}
          onKeyDown={(event) => {
            buttonProps?.onKeyDown?.(event)
            if (!onMenu || event.defaultPrevented) return
            if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            onMenu({ clientX: rect.left, clientY: rect.bottom, preventDefault: () => {} })
          }}
          className={cn(textClass, 'cursor-default', buttonProps?.className)}
        >
          {text}
        </button>
      ) : (
        <div className={textClass}>{text}</div>
      )}
      {actions != null && (
        <span
          data-row-actions=""
          className={cn(
            'col-start-3 row-start-1 flex h-5 items-center justify-self-end pl-2',
            'opacity-0 transition-opacity duration-fast group-hover/row:opacity-100',
            'group-has-[:focus-visible]/row:opacity-100 has-[[aria-expanded=true]]:opacity-100'
          )}
        >
          {actions}
        </span>
      )}
      {trailing != null && (
        <span className="col-start-4 row-start-1 ml-3 flex min-h-5 items-center self-center">
          {trailing}
        </span>
      )}
      <span
        aria-hidden
        data-row-line=""
        className="pointer-events-none col-start-2 col-end-5 row-start-1 -mb-2.5 h-px self-end bg-[var(--hairline)] group-hover/row:opacity-0 group-data-[filled]/row:opacity-0"
      />
    </div>
  )
})
