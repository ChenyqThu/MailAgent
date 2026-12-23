// 设置页的一个小节：灰色小标题，可选一句说明，下面是一组设置行，行与行之间一根细线。
// 不画外框。里面的行左右不留白，和标题左边对齐。

import * as React from 'react'

import { cn } from '@shared/lib/cn'

interface SectionProps {
  /** 整页只有这一节、名字和页标题相同时不传。 */
  title?: React.ReactNode
  /** 标题右侧的数量、快捷键或小节操作。 */
  meta?: React.ReactNode
  /** 标题下面的一句说明。针对某一项的说明写在那一行的 helper 里。 */
  helper?: React.ReactNode
  /** 设置搜索的落点（SETTINGS_ANCHORS）。 */
  id?: string
  className?: string
  children: React.ReactNode
}

export function Section({
  title,
  meta,
  helper,
  id,
  className,
  children
}: SectionProps): React.ReactElement {
  return (
    <div id={id} className={cn('mb-[var(--settings-block-gap)]', className)}>
      {title || meta ? (
        <div className="mb-1 flex items-end justify-between gap-3">
          <div className="min-w-0 text-aux font-semibold text-ink-fg-2">{title}</div>
          {meta ? <div className="shrink-0 text-aux text-ink-fg-2">{meta}</div> : null}
        </div>
      ) : null}
      {helper ? <div className="mb-1 text-aux text-ink-fg-2">{helper}</div> : null}
      <div className="divide-y divide-[var(--hairline)]">{children}</div>
    </div>
  )
}
