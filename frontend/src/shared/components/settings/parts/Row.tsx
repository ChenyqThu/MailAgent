// 一行设置：左边标题和说明，右边控件。放在 Section 或 AdvancedDisclosure 里，
// 行与行之间的细线由外层画。

import * as React from 'react'

import { cn } from '@shared/lib/cn'

import { InfoTip } from './InfoTip'

interface RowProps {
  label: React.ReactNode
  /** 标题下面的说明，可以折行。 */
  helper?: React.ReactNode
  /** 标题旁小图标里的补充说明，label 要是字符串。 */
  tip?: string
  /** 控件左侧的补充信息，例如状态。 */
  trailing?: React.ReactNode
  /** 保存状态（<SavedIndicator>），放在标题那一行的右端：出现时不会让说明重新折行。 */
  status?: React.ReactNode
  /** 控件：<Switch> / <Input> / <Select> / 一组按钮。 */
  children: React.ReactNode
  /** 控件的 id，点标题时聚焦到控件。 */
  htmlFor?: string
  className?: string
  /** 上下留白更小，给一长串只读的行用。 */
  compact?: boolean
}

export function Row({
  label,
  helper,
  tip,
  trailing,
  status,
  children,
  htmlFor,
  className,
  compact = false
}: RowProps): React.ReactElement {
  return (
    <div
      data-settings-row=""
      className={cn('flex items-center gap-4', compact ? 'py-2' : 'py-2.5', className)}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-body text-ink-fg">
            {htmlFor ? (
              <label htmlFor={htmlFor} className="cursor-pointer">
                {label}
              </label>
            ) : (
              label
            )}
            {tip !== undefined && typeof label === 'string' ? (
              <InfoTip about={label} text={tip} />
            ) : null}
          </div>
          {status}
        </div>
        {helper ? <div className="text-aux text-ink-fg-2">{helper}</div> : null}
      </div>
      {trailing ? <div className="shrink-0 text-aux text-ink-fg-2">{trailing}</div> : null}
      <div className="shrink-0">{children}</div>
    </div>
  )
}
