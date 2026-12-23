// 运维两页的一个数字：数字在上，名称和补充说明在下，不画框不铺底。

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { NumberTicker } from '@shared/components/ui/number-ticker'
import { cn } from '@shared/lib/cn'

import { TechTip } from '../admin/OpsSection'

export type StatTone = 'default' | 'warn' | 'fail'

const VALUE_TONE: Record<StatTone, string> = {
  default: 'text-ink-fg',
  warn: 'text-warn',
  fail: 'text-fail'
}

export function StatCard({
  label,
  value,
  format,
  hint,
  techName,
  tone = 'default'
}: {
  label: string
  value: ReactNode
  /** 数字怎么写，默认按当前语言加千分位。 */
  format?: (value: number) => string
  hint?: ReactNode
  /** 后端字段名，悬停或键盘聚焦名称时显示。 */
  techName?: string
  tone?: StatTone
}): React.ReactElement {
  const { i18n } = useTranslation()
  return (
    <div className="min-w-0">
      {/* 滚动数字、文字和图标的行高各不相同，固定高度才能让一排的名称对齐。 */}
      <div
        className={cn('flex h-7 items-center text-xl font-semibold tabular-nums', VALUE_TONE[tone])}
      >
        {typeof value === 'number' ? (
          <NumberTicker
            value={value}
            format={format ?? ((n) => n.toLocaleString(i18n.language || undefined))}
          />
        ) : (
          value
        )}
      </div>
      <div className="mt-0.5 text-aux text-ink-fg-2">
        {techName ? <TechTip tip={techName}>{label}</TechTip> : label}
      </div>
      {hint != null ? <div className="break-words text-aux text-ink-fg-2">{hint}</div> : null}
    </div>
  )
}
