// 对照表的一行：标题和触发按钮，左右两块各是同一个真实组件在不同的 LabMotionScope 里渲染的一份
// （左：减少动效关；右：减少动效开），下面一句话写明去掉了什么、保留了什么。
// 两边都不受顶栏「减少动效」开关影响，只跟随顶栏的播放速度。

import { useMemo } from 'react'

import { cn } from '@shared/lib/cn'

import { LabMotionScope, useFocusStage } from '../../lab'
import { SharedMotionBridge } from '../../parts/SharedMotionBridge'
import { type Bus, createBus } from './bus'

export interface RowProps {
  /** 第几行（1 到 6） */
  n: number
  title: string
  /** 这一行在 spec §8.10 里的原文 */
  spec: { normal: string; reduced: string }
  /** 触发按钮上的字 */
  trigger: string
  triggerIcon?: React.ReactNode
  /** 去掉了什么 / 保留了什么：各一句，合起来读成一句话 */
  dropped: string
  kept: string
  /** 渲染一份被比较的组件。每一边调用一次，各自拿到同一条信号线 */
  render: (bus: Bus, side: 'normal' | 'reduced') => React.ReactNode
  /** 两边内容区的最小高度，避免触发后整行跳动 */
  minHeight?: number
}

export function Row({
  n,
  title,
  spec,
  trigger,
  triggerIcon,
  dropped,
  kept,
  render,
  minHeight = 0
}: RowProps): React.JSX.Element {
  const bus = useMemo(() => createBus(), [])
  const focusStage = useFocusStage()
  return (
    <section className="py-5 first:pt-0" data-row={n} aria-label={title}>
      <header className="mb-2.5 flex items-center gap-3">
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-ink-fg/[0.08] text-micro font-medium tabular-nums text-ink-fg-1">
          {n}
        </span>
        <h2 className="min-w-0 flex-1 truncate text-aux font-semibold text-ink-fg">{title}</h2>
        <button
          type="button"
          className="lab-btn lab-btn-primary shrink-0"
          data-trigger={n}
          onClick={() => {
            bus.fire()
            focusStage()
          }}
        >
          {triggerIcon}
          {trigger}
        </button>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <Side side="normal" label="正常" spec={spec.normal} minHeight={minHeight}>
          <LabMotionScope reduced={false}>
            <SharedMotionBridge>{render(bus, 'normal')}</SharedMotionBridge>
          </LabMotionScope>
        </Side>
        <Side side="reduced" label="减少动效" spec={spec.reduced} minHeight={minHeight}>
          <LabMotionScope reduced>
            <SharedMotionBridge>{render(bus, 'reduced')}</SharedMotionBridge>
          </LabMotionScope>
        </Side>
      </div>

      <p className="mt-2.5 text-meta leading-5 text-ink-fg-2" data-row-caption={n}>
        <span className="font-medium text-ink-fg-1">去掉了</span>
        {dropped}
        ；
        <span className="font-medium text-ink-fg-1">保留了</span>
        {kept}。
      </p>
    </section>
  )
}

function Side({
  side,
  label,
  spec,
  minHeight,
  children
}: {
  side: 'normal' | 'reduced'
  label: string
  spec: string
  minHeight: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-side={side}
      className={cn(
        'min-w-0 overflow-hidden rounded-[var(--r-card)] border bg-ink-1',
        side === 'reduced' ? 'border-[rgb(var(--c-accent)/0.35)]' : 'border-ink-border/60'
      )}
    >
      <div className="flex items-baseline gap-2 border-b border-ink-border/40 px-3 py-1.5">
        <span
          className={cn(
            'text-micro font-medium',
            side === 'reduced' ? 'text-[rgb(var(--c-accent))]' : 'text-ink-fg-2'
          )}
        >
          {label}
        </span>
        <span className="min-w-0 truncate text-micro text-ink-fg-3">{spec}</span>
      </div>
      <div className="p-3" style={{ minHeight }}>
        {children}
      </div>
    </div>
  )
}
