// 页面顶部：20px 标题，可选一句说明，右侧放主操作。
//
// 宽度分三档，和下面的正文用同一档，标题和正文的左边才对得齐：
//   text  760，阅读、设置和表单
//   wide  1080，看板和两栏内容
//   full  占满，日历、表格、对话这类自己管布局的页面
// 正文容器写 `mx-auto max-w-[var(--page-w-text)] px-8`（或 `--page-w-wide`）。

import { cva, type VariantProps } from 'class-variance-authority'
import { forwardRef, type HTMLAttributes, type ReactNode } from 'react'

import { cn } from '@shared/lib/cn'

const pageHeaderVariants = cva('mx-auto flex w-full items-start gap-4 px-8 pb-4 pt-6', {
  variants: {
    width: {
      text: 'max-w-[var(--page-w-text)]',
      wide: 'max-w-[var(--page-w-wide)]',
      full: ''
    }
  },
  defaultVariants: { width: 'text' }
})

export interface PageHeaderProps
  extends
    Omit<HTMLAttributes<HTMLElement>, 'title' | 'children'>,
    VariantProps<typeof pageHeaderVariants> {
  title: ReactNode
  /** 标题下面一行：说明，或更新时间、状态这类补充信息。 */
  description?: ReactNode
  /** 右侧的操作，最多一个主按钮，放在最右。 */
  actions?: ReactNode
}

export const PageHeader = forwardRef<HTMLElement, PageHeaderProps>(function PageHeader(
  { title, description, actions, width, className, ...props },
  ref
) {
  return (
    <header ref={ref} className={cn(pageHeaderVariants({ width }), className)} {...props}>
      <div className="min-w-0 flex-1">
        {/* 行高 32，和右侧按钮等高：标题折行时按钮仍和第一行对齐。 */}
        <h1 className="break-words text-xl font-semibold leading-8 text-ink-fg">{title}</h1>
        {description != null && <div className="text-aux text-ink-fg-2">{description}</div>}
      </div>
      {actions != null && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  )
})
