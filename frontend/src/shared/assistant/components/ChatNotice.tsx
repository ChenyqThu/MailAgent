// 对话里的提示条：连不上、出错、只读、事项没关联上。浅灰底一行，轻重由图标表示，不整块铺红或黄。

import type { HTMLAttributes, ReactNode } from 'react'

import { CircleAlert, Info, TriangleAlert } from '@shared/components/icons'
import { cn } from '@shared/lib/cn'

const TONE = {
  info: { Icon: Info, className: 'text-ink-fg-3' },
  warn: { Icon: TriangleAlert, className: 'text-warn' },
  fail: { Icon: CircleAlert, className: 'text-fail' }
} as const

export function ChatNotice({
  tone = 'info',
  actions,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  tone?: keyof typeof TONE
  /** 右侧的按钮；放不下时换到下一行。 */
  actions?: ReactNode
}): React.JSX.Element {
  const { Icon, className: iconClass } = TONE[tone]
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-[var(--r-card)] bg-[var(--surface-card)] px-3 py-2 text-aux text-ink-fg-1',
        // 放进卡片里时只剩图标和文字。
        '[[data-ui=surface]_&]:rounded-none [[data-ui=surface]_&]:bg-transparent [[data-ui=surface]_&]:p-0',
        className
      )}
      {...props}
    >
      <Icon size={14} strokeWidth={2} aria-hidden className={cn('mt-0.5 shrink-0', iconClass)} />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="min-w-[8rem] flex-1">{children}</div>
        {actions}
      </div>
    </div>
  )
}
