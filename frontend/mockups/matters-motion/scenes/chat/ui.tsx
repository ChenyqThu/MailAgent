// 本场景内部用的版面件：分节、左右两栏、步骤条、切换。不对外导出。

import { useEffect, useRef } from 'react'

import { cn } from '@shared/lib/cn'

import type { Stepper } from './stepper'

export function Section({
  id,
  title,
  desc,
  onFirstView,
  children
}: {
  id: string
  title: string
  desc: string
  /** 这一节第一次进入视口时调用一次（自动走一遍） */
  onFirstView?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLElement>(null)
  const firstView = useRef(onFirstView)
  useEffect(() => {
    firstView.current = onFirstView
  })
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        io.disconnect()
        firstView.current?.()
      },
      { threshold: 0.3 }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return (
    <section
      ref={ref}
      data-section={id}
      aria-labelledby={`chat-${id}`}
      className="chat-section scroll-mt-3"
    >
      <header className="mb-2.5">
        <h2 id={`chat-${id}`} className="text-lead font-semibold text-ink-fg">
          {title}
        </h2>
        <p className="mt-0.5 text-meta text-ink-fg-2">{desc}</p>
      </header>
      {children}
    </section>
  )
}

/** 左右两栏。宽度够时并排，窄时上下排（容器查询，见 chat.css） */
export function Compare({
  left,
  right
}: {
  left: React.ReactNode
  right: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="chat-cmp">
      <div className="chat-cmp-grid">
        {left}
        {right}
      </div>
    </div>
  )
}

export function Pane({
  side,
  title,
  badge,
  minHeight,
  children
}: {
  side: 'now' | 'after'
  title: string
  /** 标题旁的小标：「真实组件」「照抄」 */
  badge?: string
  minHeight?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-side={side}
      className={cn(
        'chat-pane min-w-0 overflow-hidden rounded-[var(--r-card)] border bg-ink-2',
        side === 'after' ? 'border-[rgb(var(--c-accent)/0.35)]' : 'border-ink-border/60'
      )}
    >
      <div className="flex h-[30px] items-center gap-2 overflow-hidden border-b border-ink-border/40 px-3">
        <span
          className={cn(
            'text-micro font-medium',
            side === 'after' ? 'text-[rgb(var(--c-accent))]' : 'text-ink-fg-2'
          )}
        >
          {title}
        </span>
        {badge ? (
          <span className="min-w-0 truncate rounded-full bg-ink-3 px-1.5 text-micro text-ink-fg-3">
            {badge}
          </span>
        ) : null}
      </div>
      {/* data-chat-thread：审批卡批准后把焦点交给同一个对话里换上来的下一张，靠这个属性认出是同一个对话 */}
      <div
        data-chat-thread=""
        className="chat-pane-body p-3 [--am-cutout:rgb(var(--ink-2))]"
        style={{ minHeight }}
      >
        {children}
      </div>
    </div>
  )
}

/** 一句话说明和补充说明 */
export function Caption({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="mt-2 text-meta leading-5 text-ink-fg-2">{children}</p>
}

export function Toggle<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (v: T) => void
}): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-1" role="radiogroup" aria-label={label}>
      <span className="text-micro text-ink-fg-3">{label}</span>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn('lab-btn', o.value === value && 'lab-btn-primary')}
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}

/** 步骤条：每一步一个按钮（可选跳转），加「下一步」「自动走一遍」「重置」 */
export function StepBar({
  stepper,
  labels,
  jumpable = true,
  extra,
  className
}: {
  stepper: Stepper
  labels: readonly string[]
  jumpable?: boolean
  /** 只作用于右栏的切换控件；放在步骤条这一行，不占用两栏内的版面，两栏内容起点才对得齐 */
  extra?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const last = labels.length - 1
  return (
    <div className={cn('mb-2 flex flex-wrap items-center gap-1.5', className)}>
      {labels.map((label, i) => (
        <button
          key={`${i}-${label}`}
          type="button"
          disabled={!jumpable}
          aria-current={i === stepper.step ? 'step' : undefined}
          onClick={() => stepper.goto(i)}
          className={cn(
            'lab-btn disabled:cursor-default',
            i === stepper.step && 'lab-btn-primary',
            i > stepper.step && 'opacity-70'
          )}
        >
          <span className="tabular-nums text-ink-fg-3">{i + 1}</span>
          {label}
        </button>
      ))}
      <span className="mx-1 h-4 w-px bg-ink-border/50" aria-hidden />
      <button
        type="button"
        className="lab-btn"
        disabled={stepper.step >= last}
        onClick={stepper.next}
        data-act="next"
      >
        下一步
      </button>
      <button
        type="button"
        className="lab-btn lab-btn-primary"
        onClick={stepper.play}
        data-act="play"
      >
        {stepper.playing ? '重新走一遍' : '自动走一遍'}
      </button>
      <button type="button" className="lab-btn" onClick={stepper.reset} data-act="reset">
        重置
      </button>
      {extra ? (
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="text-micro text-ink-fg-3">改后栏选项</span>
          {extra}
        </div>
      ) : null}
    </div>
  )
}
