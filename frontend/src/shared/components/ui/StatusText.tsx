// 只读的状态：图标加文字，没有底色和边框。能点、能移除的用 Chip。
//
// 颜色只给邮件优先级、需要留意和出错。已完成、进行中、待处理这些平常的状态用 neutral，靠图标
// 和文字区分。字号跟着 `text-aux`，放进更小的行里时用 className 改。

import type { HTMLAttributes, ReactNode } from 'react'

import { CircleAlert, TriangleAlert } from '@shared/components/icons'
import { cn } from '@shared/lib/cn'

export type StatusTextTone = 'neutral' | 'crit' | 'urg' | 'impt' | 'norm' | 'low' | 'warn' | 'fail'

const TONE_CLASS: Record<StatusTextTone, string> = {
  neutral: 'text-ink-fg-2',
  crit: 'text-crit',
  urg: 'text-urg',
  impt: 'text-impt',
  norm: 'text-norm',
  low: 'text-low',
  warn: 'text-warn',
  fail: 'text-fail'
}

const PRIORITY_DOT = <span className="size-1.5 rounded-full bg-current" />

const DEFAULT_ICON: Record<StatusTextTone, ReactNode> = {
  neutral: null,
  crit: PRIORITY_DOT,
  urg: PRIORITY_DOT,
  impt: PRIORITY_DOT,
  norm: PRIORITY_DOT,
  low: PRIORITY_DOT,
  warn: <TriangleAlert />,
  fail: <CircleAlert />
}

export interface StatusTextProps extends HTMLAttributes<HTMLSpanElement> {
  /** 五档优先级自带同色圆点，warn 和 fail 自带图标，neutral 默认只有文字。 */
  tone?: StatusTextTone
  /** 换掉默认图标，传 null 不要图标。 */
  icon?: ReactNode
}

export function StatusText({
  tone = 'neutral',
  icon = DEFAULT_ICON[tone],
  className,
  children,
  ...props
}: StatusTextProps): React.ReactElement {
  return (
    <span
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-1.5 align-top text-aux',
        TONE_CLASS[tone],
        className
      )}
      {...props}
    >
      {icon != null && (
        <span aria-hidden className="inline-flex shrink-0 [&_svg]:size-3.5">
          {icon}
        </span>
      )}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  )
}
