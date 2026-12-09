// 状态徽标：颜色、文字、图标三样一起表达状态，不让任何一种状态只靠一个颜色点。
// 文字由调用方给（各域自己的状态词），这里只管语气对应的颜色和默认图标。

import type { ReactNode } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, CircleDashed, Clock, Info } from 'lucide-react'

import { cn } from '@shared/lib/cn'

export type StatusTone = 'ok' | 'warn' | 'fail' | 'info' | 'pending' | 'neutral'

const TONE_CLASS: Record<StatusTone, string> = {
  ok: 'bg-ok/15 text-ok',
  warn: 'bg-warn/15 text-warn',
  fail: 'bg-fail/15 text-fail',
  info: 'bg-info/15 text-info',
  pending: 'bg-ink-4 text-ink-fg-2',
  neutral: 'bg-ink-4 text-ink-fg-3'
}

const TONE_ICON: Record<StatusTone, typeof CheckCircle2> = {
  ok: CheckCircle2,
  warn: AlertTriangle,
  fail: AlertCircle,
  info: Info,
  pending: Clock,
  neutral: CircleDashed
}

interface StatusChipProps {
  tone: StatusTone
  label: ReactNode
  /** 换掉语气的默认图标（例如「同步中」用转圈）。 */
  icon?: ReactNode
  className?: string
}

export function StatusChip({ tone, label, icon, className }: StatusChipProps): React.ReactElement {
  const Icon = TONE_ICON[tone]
  return (
    <span
      data-tone={tone}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-micro font-medium',
        TONE_CLASS[tone],
        className
      )}
    >
      {icon ?? <Icon size={11} strokeWidth={2} aria-hidden />}
      {label}
    </span>
  )
}
