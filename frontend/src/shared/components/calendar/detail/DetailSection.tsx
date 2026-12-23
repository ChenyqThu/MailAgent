// 侧栏里带小标题的一段：与会者、关联邮件、描述。「标签和值」一行的用 MetaRow。

import type { ReactNode } from 'react'

import { cn } from '@shared/lib/cn'

export function DetailSection({
  title,
  className,
  children
}: {
  title: ReactNode
  className?: string
  children: ReactNode
}): React.ReactElement {
  return (
    <section className={cn('mb-5 text-aux', className)}>
      <h3 className="mb-1 font-normal leading-6 text-ink-fg-2">{title}</h3>
      {children}
    </section>
  )
}
