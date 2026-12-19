// wash：被助手改动的字段高亮一次后淡出（GSAP 补间，时长 wash.duration，曲线 standard）。
// 旁边标注「助手更新 · 刚刚」，淡出后标注保留。
// 减少动效：静态高亮，到时直接去掉，不做淡出；标注保留。

import { useEffect, useRef, useState } from 'react'

import { gsap, useGSAP } from '@shared/lib/gsap'

import { decisionById } from '../../../fixtures'
import { useLabMotion, useLabSequence } from '../../../lab'

const CHANGES = decisionById('dc-review-contract')!.changes!

export function WashDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const scope = useRef<HTMLDivElement | null>(null)
  const [updated, setUpdated] = useState(false)
  const duration = m.tokens.wash.duration

  // 先显示旧值，停一下再「被助手改动」
  useEffect(() => {
    seq.run(async ({ wait }) => {
      setUpdated(false)
      await wait(500)
      setUpdated(true)
    })
  }, [playKey, seq])

  useGSAP(
    () => {
      if (!updated) return
      const wash = scope.current?.querySelectorAll<HTMLElement>('[data-wash]')
      if (!wash?.length) return
      if (m.reduced) {
        gsap.set(wash, { opacity: 1 })
        // 到时直接去掉；delayedCall 属于这个 GSAP context，重播时随 revert 一起清掉
        gsap.delayedCall(m.gsapSec(duration), () => gsap.set(wash, { opacity: 0 }))
        return
      }
      gsap.fromTo(
        wash,
        { opacity: 1 },
        { opacity: 0, duration: m.gsapSec(duration), ease: m.gsapEase.standard }
      )
    },
    { scope, dependencies: [updated, m.reduced, duration, m.gsapSec], revertOnUpdate: true }
  )

  return (
    <div ref={scope} className="w-full max-w-[300px] space-y-1">
      {CHANGES.slice(0, 2).map((c) => (
        <div
          key={c.field}
          className="relative flex min-h-7 items-start gap-3 rounded-[var(--r-ctl)] px-2 py-1"
        >
          <span
            data-wash
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[var(--r-ctl)] bg-coral/15 opacity-0"
          />
          <span className="relative w-8 shrink-0 text-meta text-ink-fg-3">{c.field}</span>
          <span className="relative min-w-0 flex-1 text-meta text-ink-fg">
            {updated ? c.to : c.from}
          </span>
        </div>
      ))}
      <p className="h-4 px-2 text-micro text-ink-fg-3">{updated ? '助手更新 · 刚刚' : ''}</p>
    </div>
  )
}
