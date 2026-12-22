// 陈列页自己的几样排版件。

import { useLayoutEffect, useRef, type ReactNode } from 'react'

import { cn } from '@shared/lib/cn'

/** 陈列页里的一块内容板。 */
export function Board({
  className,
  children
}: {
  className?: string
  children: ReactNode
}): React.ReactElement {
  return <div className={cn('g-board', className)}>{children}</div>
}

export function Chapter({
  id,
  title,
  children
}: {
  id: string
  title: string
  children: ReactNode
}): React.ReactElement {
  return (
    <section id={id} className="scroll-mt-16 pt-12">
      <h2 className="mb-5 text-xl font-semibold text-ink-fg">{title}</h2>
      {children}
    </section>
  )
}

/** 一个组件一行：左边名字，右边各种状态。 */
export function Specimen({
  name,
  tall,
  children
}: {
  name: string
  /** 里面有比 32px 高的，说明文字才对得齐。 */
  tall?: boolean
  children: ReactNode
}): React.ReactElement {
  return (
    <div className={cn('g-specimen', tall && '[--cell-h:40px]')}>
      <h4 className="pt-1.5 font-mono text-meta text-ink-fg-1">{name}</h4>
      <div className="flex min-w-0 flex-wrap items-start gap-x-8 gap-y-5">{children}</div>
    </div>
  )
}

export function Cell({
  label,
  wide,
  children
}: {
  label: string
  /** 列表行这类要占满宽度的。 */
  wide?: boolean
  children: ReactNode
}): React.ReactElement {
  return (
    <div className={cn('min-w-0', wide && 'max-w-[440px] grow basis-[340px]')}>
      <div className="flex min-h-[var(--cell-h,32px)] items-center">{children}</div>
      <div className="mt-1 text-aux text-ink-fg-3">{label}</div>
    </div>
  )
}

/** 把悬停、聚焦、按下固定显示出来。`on` 指定作用在里面的哪个元素上。 */
export function Forced({
  state,
  on,
  children
}: {
  state: 'hover' | 'focus' | 'press'
  on?: string
  children: ReactNode
}): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const host = ref.current!
    const target = on ? host.querySelector(on) : host.firstElementChild
    target?.setAttribute('data-force', state === 'press' ? 'hover press' : state)
  })
  return (
    <span ref={ref} className="contents">
      {children}
    </span>
  )
}
