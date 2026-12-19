// 字段高亮（留痕，spec §8.5）：被助手改动的字段，背景高亮一次后淡出（wash 令牌，GSAP 补间，曲线 standard），
// 旁边标注「助手更新 · 刚刚」，淡出后标注保留。
// 减少动效：静态高亮，到 wash 时长后直接去掉，不做淡出；标注保留。
//
// 受控：updated 表示「这个字段已被助手改过」。updated 变成 true，或 updated 期间 value 又变，各高亮一次；
// updated 回到 false（例如重置）不高亮，标注消失。

import { useEffect, useRef, useState } from 'react'

import { cn } from '@shared/lib/cn'
import { gsap, useGSAP } from '@shared/lib/gsap'

import { useLabMotion } from '../../lab'

export interface WashFieldProps {
  label: string
  value: string
  /** 助手改过这个字段 */
  updated: boolean
  /** 标注文字，缺省「助手更新 · 刚刚」 */
  note?: string
  className?: string
}

export function WashField({
  label,
  value,
  updated,
  note = '助手更新 · 刚刚',
  className
}: WashFieldProps): React.JSX.Element {
  const m = useLabMotion()
  const scope = useRef<HTMLDivElement | null>(null)
  const [flash, setFlash] = useState(0)
  const prev = useRef({ value, updated })
  const duration = m.tokens.wash.duration

  useEffect(() => {
    const p = prev.current
    prev.current = { value, updated }
    if (updated && (!p.updated || p.value !== value)) setFlash((n) => n + 1)
  }, [value, updated])

  useGSAP(
    () => {
      if (flash === 0) return
      const wash = scope.current?.querySelector<HTMLElement>('[data-wash]')
      if (!wash) return
      if (m.reduced) {
        gsap.set(wash, { opacity: 1 })
        gsap.delayedCall(m.gsapSec(duration), () => gsap.set(wash, { opacity: 0 }))
        return
      }
      gsap.fromTo(
        wash,
        { opacity: 1 },
        { opacity: 0, duration: m.gsapSec(duration), ease: m.gsapEase.standard }
      )
    },
    { scope, dependencies: [flash, m.reduced, duration, m.gsapSec], revertOnUpdate: true }
  )

  return (
    <div
      ref={scope}
      data-field={label}
      data-updated={updated ? 'true' : 'false'}
      className={cn('relative rounded-[var(--r-ctl)] px-2 py-1.5', className)}
    >
      <span
        data-wash=""
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-[var(--r-ctl)] bg-coral/20 opacity-0"
      />
      <div className="relative flex items-baseline gap-2">
        <span className="shrink-0 text-micro text-ink-fg-3">{label}</span>
        {updated ? (
          <span data-field-note="" className="text-micro text-coral">
            {note}
          </span>
        ) : null}
      </div>
      <p className="relative mt-0.5 text-meta text-ink-fg" data-field-value="">
        {value}
      </p>
    </div>
  )
}
